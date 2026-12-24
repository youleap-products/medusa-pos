import type { PaymentProvider, PaymentResult } from './types';
import { needsReview } from './safety';

type Store = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
};
type Attempt = { id: string; amount: number; uid?: string; observedUid?: string; demoRef?: string };
const busy = new Set<string>();

// Device-local barrier. Never infer settlement from a status query alone.
// If any tender is missing after remount, keep this draft locked for reconciliation.
export function attemptGuard(
  store: Store,
  provider: Pick<PaymentProvider, 'charge' | 'getStatus'>,
  nextId: () => string,
) {
  async function read(key: string): Promise<Attempt[]> {
    const raw = await store.get(key);
    if (raw === null) return [];
    const entries = JSON.parse(raw);
    if (!Array.isArray(entries) || entries.some((a) => !a?.id || !Number.isSafeInteger(a.amount) || a.amount <= 0))
      throw Error('Invalid payment journal');
    return entries;
  }
  async function save(key: string, entries: Attempt[]) {
    if (!entries.length) return store.delete(key);
    const value = JSON.stringify(entries);
    await store.set(key, value);
    if ((await store.get(key)) !== value) throw Error('Payment journal unavailable');
  }
  async function exclusive<T>(draft: string, run: (key: string, entries: Attempt[]) => Promise<T>) {
    const key = 'pos.attempts.' + draft;
    if (busy.has(key)) throw Error('Payment in progress');
    busy.add(key);
    try {
      return await run(key, await read(key));
    } finally {
      busy.delete(key);
    }
  }
  async function probe(key: string, entries: Attempt[], entry: Attempt) {
    if (entry.uid || entry.observedUid) return;
    const status = await provider.getStatus(entry.id, entry.amount);
    // Evidence only. No automatic settlement without verified amount and source correlation.
    if (status?.success === true && typeof status.uid === 'string' && status.uid.trim()) {
      entry.observedUid = status.uid;
      await save(key, entries);
    }
  }
  type Tender = { method: 'card' | 'cash'; amount: number; caspit_uid?: string };

  // Compare the mounted checkout with the journal inside the draft lock. A
  // reopened checkout cannot substitute cash or delete a partially paid cart.
  async function matches(draft: string, tenders: readonly Tender[]) {
    return exclusive(draft, async (_key, entries) => {
      const cards = tenders.filter((t) => t.method === 'card');
      if (cards.length !== entries.length) return false;
      const amounts = new Map(cards.map((t) => [t.caspit_uid, t.amount] as const));
      if (amounts.size !== cards.length) return false;
      return entries.every(
        (entry) =>
          typeof entry.uid === 'string' &&
          !!entry.uid.trim() &&
          amounts.get(entry.uid) === entry.amount &&
          amounts.delete(entry.uid),
      );
    });
  }

  return {
    matches,
    guardMarker<M extends { isPending(): Promise<boolean> }>(
      draft: string,
      marker: M,
      tenders: readonly Tender[] = [],
    ) {
      return {
        ...marker,
        isPending: async () => (await marker.isPending()) || !(await matches(draft, tenders)),
      };
    },
    async tender(
      draft: string,
      known: string[],
      amount: number,
      method: 'cash' | 'card',
      isCurrent: () => boolean = () => true,
    ): Promise<PaymentResult> {
      return exclusive(draft, async (key, entries) => {
        const unresolved = entries.find((e) => !e.uid || !known.includes(e.uid));
        if (unresolved) {
          await probe(key, entries, unresolved);
          throw Error('Reconciliation required');
        }
        if (method === 'cash') return { success: true };
        if (!Number.isSafeInteger(amount) || amount <= 0) throw Error('Invalid amount');
        const id = nextId();
        const pending = { id, amount };
        await save(key, [...entries, pending]);
        // Storage awaits can outlive the checkout that initiated the request.
        if (!isCurrent()) {
          await save(key, entries);
          throw Error('Checkout closed before dispatch');
        }
        let result: PaymentResult;
        try {
          result = await provider.charge({ amount, orderId: id });
        } catch {
          result = { success: false };
        }
        // A repeated terminal reference cannot establish a second payment.
        // Keep the pending entry so reopening the cart cannot bypass review.
        const reference = typeof result?.uid === 'string' ? result.uid.trim() : '';
        const repeated = result?.success === true && entries.some((e) => e.uid?.trim() === reference);
        if (repeated || needsReview(result)) {
          // A timeout, missing UID or ambiguous response is never a decline.
          await probe(key, [...entries, pending], pending);
          return { success: false, errorCode: 'REVIEW' };
        }
        await save(key, result.success ? [...entries, { ...pending, uid: result.uid }] : entries);
        return result;
      });
    },
    async clearedVoid(draft: string, uid: string) {
      return exclusive(draft, async (key, entries) =>
        save(
          key,
          entries.filter((e) => e.uid !== uid),
        ),
      );
    },
    // Only the loopback simulator calls these two methods. Keep server
    // references alongside the corresponding local mock attempts, never
    // include provider references in the recovery request.
    async bindDemoParts(draft: string, tenders: readonly (Tender & { demoRef?: string })[]) {
      await exclusive(draft, async (key, entries) => {
        const cards = tenders.filter((t) => t.method === 'card');
        if (cards.length !== entries.length || new Set(cards.map((c) => c.demoRef)).size !== cards.length)
          throw Error('Demo tender journal changed');
        const seen = new Set<string>();
        for (const entry of entries) {
          const card = cards.find((c) => c.caspit_uid === entry.uid && c.amount === entry.amount);
          if (
            !card?.demoRef ||
            !entry.uid ||
            !/^mock-uid-[0-9]{1,24}$/.test(entry.uid) ||
            entry.observedUid ||
            seen.has(card.demoRef) ||
            (entry.demoRef && entry.demoRef !== card.demoRef)
          )
            throw Error('Verify demo attempts');
          entry.demoRef = card.demoRef;
          seen.add(card.demoRef);
        }
        if (entries.length) await save(key, entries);
      });
    },
    async releaseDemoParts(
      draft: string,
      parts: readonly { method: 'card' | 'cash'; amount: number; ref: string }[],
      current: () => Promise<boolean>,
    ) {
      await exclusive(draft, async (key, entries) => {
        const cards = parts.filter((p) => p.method === 'card');
        const expected = new Map(cards.map((c) => [c.ref, c.amount] as const));
        if (
          cards.length !== entries.length ||
          expected.size !== entries.length ||
          !entries.every(
            (e) =>
              e.uid &&
              /^mock-uid-[0-9]{1,24}$/.test(e.uid) &&
              !e.observedUid &&
              e.demoRef &&
              expected.get(e.demoRef) === e.amount &&
              expected.delete(e.demoRef),
          ) ||
          !(await current()) ||
          JSON.stringify(await read(key)) !== JSON.stringify(entries)
        )
          throw Error('Demo attempts require review');
        if (entries.length) await store.delete(key);
      });
    },
    async completed(draft: string) {
      return exclusive(draft, async (key) => store.delete(key));
    },
  };
}
