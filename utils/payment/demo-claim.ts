import type { PaymentResult } from './types';

type Part = { method: 'cash' | 'card'; amount: number; caspit_uid?: string; demoRef?: string };
type Operation = 'take' | 'remove';
type Send = (body: Record<string, unknown>) => Promise<unknown>;
type Context = { draft: string; session: string; location?: string };
type Outcome = 'approved' | 'declined' | 'unknown';

function summarize(t: Part) {
  return { method: t.method, amount: t.amount, ref: t.demoRef, ...(t.caspit_uid ? { uid: t.caspit_uid } : {}) };
}

function matches(reply: unknown, expected: Record<string, unknown>) {
  return (
    !!reply &&
    typeof reply === 'object' &&
    Object.entries(expected).every(([key, value]) => (reply as Record<string, unknown>)[key] === value)
  );
}

function valid(t: Part) {
  return (
    !!t.demoRef &&
    Number.isSafeInteger(t.amount) &&
    t.amount > 0 &&
    (t.method === 'card' ? /^mock-uid-[0-9]{1,24}$/.test(t.caspit_uid ?? '') : t.caspit_uid === undefined)
  );
}

// Strictly a loopback mock fixture. There is no provider verification in this protocol.
export async function requestDemoClaim(
  send: Send,
  context: Context,
  attempt: string,
  previous: readonly Part[],
  operation: Operation,
  tender: Part,
) {
  const { draft, session, location } = context;
  if (
    !draft ||
    !session ||
    !location ||
    !attempt ||
    !previous.every(valid) ||
    !Number.isSafeInteger(tender.amount) ||
    tender.amount <= 0
  )
    return null;
  if (operation === 'remove' && (!valid(tender) || !previous.some((p) => matches(summarize(p), summarize(tender)))))
    return null;
  const part =
    operation === 'take' ? { method: tender.method, amount: tender.amount, ref: attempt } : summarize(tender);
  const common = { session, location, attempt, operation };
  try {
    const reply = await send({ phase: 'reserve', ...common, previous: previous.map(summarize), part });
    if (!matches(reply, { ...common, draft, granted: true, count: previous.length, ...part })) return null;
  } catch {
    return null;
  }
  let reported = false;
  return {
    ref: attempt,
    async report(result: PaymentResult): Promise<boolean> {
      if (reported) return false;
      reported = true;
      const card = tender.method === 'card';
      const reference = result?.uid;
      const approved =
        result?.success === true &&
        (!card ||
          (typeof reference === 'string' &&
            /^mock-uid-[0-9]{1,24}$/.test(reference) &&
            (operation !== 'remove' || reference === tender.caspit_uid)));
      const outcome: Outcome = approved
        ? 'approved'
        : card && result?.success === false && result.errorCode === 'MOCK_DECLINE' && !reference
          ? 'declined'
          : 'unknown';
      const uid = approved && card ? reference : undefined;
      try {
        const reply = await send({
          phase: 'result',
          ...common,
          outcome,
          uid,
          ...(outcome === 'declined' ? { code: result.errorCode } : {}),
        });
        const count = previous.length + (approved ? (operation === 'take' ? 1 : -1) : 0);
        return outcome !== 'unknown' && matches(reply, { ...common, draft, recorded: true, outcome, count, uid });
      } catch {
        return false;
      }
    },
  };
}

export async function sealDemoSale(send: Send, context: Context, tenders: readonly Part[]) {
  const { session, draft, location } = context;
  if (!draft || !session || !location || !tenders.length || !tenders.every(valid)) return false;
  const amount = tenders.reduce((sum, t) => sum + t.amount, 0);
  try {
    const reply = await send({ phase: 'seal', session, location, previous: tenders.map(summarize) });
    return matches(reply, { ...context, amount, sealed: true, count: tenders.length });
  } catch {
    return false;
  }
}
