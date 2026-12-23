import { KEYS } from '../storage/keys';

type Store = {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
};

type Context = { origin: string; draft: string; clerk: string; location: string };
type Ticket = Context & {
  attempt: string;
  lookup: string;
  operation: 'take' | 'remove';
  method: 'cash' | 'card';
  amount: number;
};

const attempts = {
  reserved: 'No result received',
  unknown: 'Result uncertain',
  review: 'Conflicting result',
  approved: 'Approved in simulator',
  declined: 'Declined in simulator',
} as const;
const postings = {
  unposted: 'No entry in the demo ledger',
  pending: 'Posting pending in the demo ledger',
  review: 'Posting needs review in the demo ledger',
  paid: 'Payment recorded in the demo ledger',
} as const;
const orders = { draft: 'Draft open', pending: 'Order pending', completed: 'Order completed' } as const;
export type DemoStatus = { action: string; amount: number; result: string; posting: string; order: string };
type Request = (path: string, headers: Record<string, string>) => Promise<unknown>;

function label<T extends Record<string, string>>(labels: T, value: unknown) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(labels, value) ? labels[value] : null;
}
const uuid = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
function valid(t: Ticket, context: Context) {
  return (
    /^http:\/\/127\.0\.0\.1:\d+$/.test(context.origin) &&
    /^order_[a-zA-Z0-9]+$/.test(context.draft) &&
    !!context.clerk &&
    !!context.location &&
    t.draft === context.draft &&
    t.origin === context.origin &&
    t.location === context.location &&
    t.clerk === context.clerk &&
    uuid(t.attempt) &&
    uuid(t.lookup) &&
    t.attempt !== t.lookup &&
    (t.operation === 'take' || t.operation === 'remove') &&
    (t.method === 'card' || t.method === 'cash') &&
    Number.isSafeInteger(t.amount) &&
    t.amount > 0
  );
}

// A read capability is intentionally separate from the session that can change
// tenders. Never persist a terminal reference, PAN, token, or write session here.
export function demoReview(store: Store, context: Context) {
  const key = KEYS.POS_DEMO_REVIEW + '.' + context.draft;
  let owned: string | null = null;
  async function active() {
    const raw = await store.get(key);
    if (!raw) return null;
    const ticket: Ticket = JSON.parse(raw);
    if (!valid(ticket, context)) return null;
    return ticket;
  }
  return {
    async blocked() {
      try {
        return (await store.get(key)) !== null;
      } catch {
        return true;
      }
    },
    async remember(
      attempt: string,
      lookup: string,
      operation: Ticket['operation'],
      method: Ticket['method'],
      amount: number,
    ) {
      const { origin, draft, clerk, location } = context;
      const ticket = { origin, draft, clerk, location, attempt, lookup, operation, method, amount };
      if (!valid(ticket, context) || (await store.get(key)) !== owned)
        throw Error('Review the previous payment first.');
      const serialized = JSON.stringify(ticket);
      await store.set(key, serialized);
      if ((await store.get(key)) !== serialized) throw Error('Could not verify the review record.');
      owned = serialized;
    },
    async clear() {
      if (!owned || (await store.get(key)) !== owned) return;
      await store.delete(key);
      owned = null;
    },
    // After the full order and capture have independently been verified,
    // bind cleanup to the same final tender. Never remove a newer ticket.
    async matchedTicket(parts: readonly { ref: string; method: 'card' | 'cash'; amount: number }[], request: Request) {
      const raw = await store.get(key);
      if (!raw) throw Error('Missing checkout ticket');
      const t: Ticket = JSON.parse(raw);
      const last = parts[parts.length - 1];
      if (
        !valid(t, context) ||
        t.operation !== 'take' ||
        !last ||
        t.attempt !== last.ref ||
        t.amount !== last.amount ||
        t.method !== last.method
      )
        throw Error('Different checkout ticket');
      const verified = await this.read(request);
      if (
        verified?.result !== attempts.approved ||
        verified.order !== orders.completed ||
        verified.posting !== postings.paid ||
        (await store.get(key)) !== raw
      )
        throw Error('The final payment could not be verified');
      return {
        same: async () => (await store.get(key)) === raw,
        clear: async () => {
          if ((await store.get(key)) !== raw) throw Error('Ticket changed');
          await store.delete(key);
          if ((await store.get(key)) !== null) throw Error('Ticket cleanup failed');
        },
      };
    },
    async read(request: Request): Promise<DemoStatus | null> {
      try {
        const ticket = await active();
        if (!ticket) return null;
        const { draft, clerk, attempt, location, lookup, operation, method, amount } = ticket;
        const result = await request('/admin/orders/' + draft + '/pos-demo-claim', {
          'X-Pos-Review-Attempt': attempt,
          'X-Pos-Review-Key': lookup,
          'X-Pos-Review-Location': location,
        });
        if (!result || typeof result !== 'object') return null;
        const row = result as Record<string, unknown>;
        if (
          row.draft !== draft ||
          row.attempt !== attempt ||
          row.clerk !== clerk ||
          row.location !== location ||
          row.operation !== operation ||
          row.method !== method ||
          row.amount !== amount
        )
          return null;
        const state = label(attempts, row.state),
          posting = label(postings, row.ledger),
          order = label(orders, row.status);
        if (!state || !posting || !order || JSON.stringify(await active()) !== JSON.stringify(ticket)) return null;
        if (row.ledger === 'paid' && row.status === 'draft') return null;
        if (row.status === 'completed' && row.ledger !== 'paid') return null;
        const action = (method === 'card' ? 'Card' : 'Cash') + (operation === 'remove' ? ' removal' : ' payment');
        return { action, amount, result: state, posting, order };
      } catch {
        return null;
      }
    },
  };
}
export type DemoReview = ReturnType<typeof demoReview>;
