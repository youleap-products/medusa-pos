import { z } from 'zod/v4';
import { parseCount } from './demo-shift';

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
const amount = z.number().int().min(1).max(100000000);
const minor = z.number().int().nonnegative().max(100000000);
const method = z.enum(['card', 'cash']);
const identity = z.strictObject({ sale: key, clerk: key, location: key, customer: key, payment: key });
const tender = z.strictObject({ ref: uuid, method, amount, refunded: minor });
const attempt = z.strictObject({ id: uuid, part: uuid, method, amount, prior: minor });
const recorded = attempt.extend({ refund: key, reconciled: z.boolean() });
const pending = attempt.extend({ refund: key.nullable(), state: z.enum(['uncertain', 'credited', 'posted']) });
const schema = identity.extend({
  returned: key,
  shift: uuid,
  closed: z.boolean(),
  station: z.literal('demo-01'),
  currency: z.literal('ils'),
  parts: z.array(tender).min(1).max(8),
  amount,
  balance: minor,
  history: z.array(recorded),
  pending: pending.nullable(),
});
const intentSchema = identity.extend(attempt.shape).extend({
  returned: key,
  shift: uuid,
  action: z.enum(['refund', 'reconcile']),
  confirm: z.literal(true),
  receipt: key.nullable(),
  seen: minor,
});
export type RefundIdentity = z.infer<typeof identity>;
export type RefundBook = z.infer<typeof schema>;
export type RefundIntent = z.infer<typeof intentSchema>;
export function refundPath(sale: string) {
  return '/admin/orders/' + key.parse(sale) + '/pos-demo-refund';
}
function same(a: RefundIdentity, b: RefundIdentity) {
  return (
    a.sale === b.sale &&
    a.location === b.location &&
    a.payment === b.payment &&
    a.customer === b.customer &&
    a.clerk === b.clerk
  );
}
function matches(a: z.infer<typeof attempt>, b: z.infer<typeof attempt>) {
  return a.id === b.id && a.part === b.part && a.amount === b.amount && a.method === b.method && a.prior === b.prior;
}
function guard(value: unknown): asserts value {
  if (!value) throw Error('Unconfirmed demo refund');
}
// Do not rely on a balance or a last receipt alone. Rebuild the exact per-tender
// history, including partial credits and the interval before journal confirmation.
export function parseRefund(raw: unknown, context: RefundIdentity): RefundBook {
  const b = schema.parse(raw);
  guard(same(b, context));
  const parts = new Map(b.parts.map((t) => [t.ref, t]));
  guard(parts.size === b.parts.length && b.parts.reduce((v, t) => v + t.amount, 0) === b.amount);
  const ids = new Set<string>();
  const receipts = new Set<string>();
  const sums = new Map<string, number>();
  let posted = 0;
  for (const event of [...b.history, ...(b.pending ? [b.pending] : [])]) {
    const original = parts.get(event.part);
    guard(original && event.method === original.method && event.prior === (sums.get(event.part) ?? 0));
    guard(!ids.has(event.id) && event.prior + event.amount <= original.amount);
    ids.add(event.id);
    if (event.refund !== null) {
      guard(!receipts.has(event.refund));
      receipts.add(event.refund);
    }
    if ('state' in event) {
      guard((event.state === 'uncertain') === (event.refund === null));
      if (event.state === 'posted') posted += event.amount;
    } else {
      sums.set(event.part, event.prior + event.amount);
      posted += event.amount;
    }
  }
  guard(b.parts.every((t) => t.refunded === (sums.get(t.ref) ?? 0)));
  guard(b.balance === b.amount - posted && (!b.closed || (!b.pending && b.balance === 0)));
  return b;
}

function base(b: RefundBook) {
  return {
    sale: b.sale,
    location: b.location,
    clerk: b.clerk,
    customer: b.customer,
    payment: b.payment,
    returned: b.returned,
    shift: b.shift,
    confirm: true as const,
    seen: b.history.length,
  };
}
export function planRefund(b: RefundBook, ref: string, text: string, generate: () => string): RefundIntent | null {
  const part = b.parts.find((t) => t.ref === ref);
  const value = parseCount(text);
  if (!part || b.closed || b.pending || !value || value > b.balance || value > part.amount - part.refunded) return null;
  const id = uuid.parse(generate());
  if (b.history.some((e) => e.id === id)) return null;
  return {
    ...base(b),
    action: 'refund',
    id,
    part: ref,
    method: part.method,
    amount: value,
    prior: part.refunded,
    receipt: null,
  };
}
export function planReconciliation(b: RefundBook): RefundIntent | null {
  const p = b.pending;
  if (b.closed || !p?.refund || p.state === 'uncertain') return null;
  return {
    ...base(b),
    action: 'reconcile',
    id: p.id,
    part: p.part,
    method: p.method,
    amount: p.amount,
    prior: p.prior,
    receipt: p.refund,
  };
}

type Storage = {
  get(): Promise<string | null>;
  save(value: string): Promise<void>;
  clearIf(value: string): Promise<void>;
};
type IO = {
  storage: Storage;
  read(): Promise<unknown>;
  send(body: RefundIntent): Promise<unknown>;
  stillActive(): Promise<boolean>;
};
function forBook(i: RefundIntent, b: RefundBook) {
  return same(i, b) && i.returned === b.returned && i.shift === b.shift;
}
function authorize(b: RefundBook, i: RefundIntent) {
  guard(forBook(i, b) && !b.closed && b.history.length === i.seen);
  if (i.action === 'reconcile') {
    const current = planReconciliation(b);
    guard(current && matches(current, i) && i.receipt === current.receipt);
  } else {
    const t = b.parts.find((p) => p.ref === i.part);
    guard(
      !b.pending &&
        i.receipt === null &&
        t &&
        t.method === i.method &&
        t.refunded === i.prior &&
        i.amount <= t.amount - t.refunded &&
        i.amount <= b.balance &&
        !b.history.some((h) => h.id === i.id),
    );
  }
}
// No network retry or offline queue. Keep the marker if the GET cannot match
// the exact action. Another tab may recover the journal independently.
const writing = new Set<string>();
export async function syncRefund(context: RefundIdentity, io: IO, requested?: RefundIntent) {
  const sale = identity.parse(context).sale;
  guard(!writing.has(sale));
  if (requested) writing.add(sale);
  try {
    const saved = await io.storage.get();
    const previous = saved === null ? null : intentSchema.parse(JSON.parse(saved));
    if (previous) guard(same(previous, context));
    let marker = saved;
    let expected = previous;
    const read = async () => parseRefund(await io.read(), context);
    if (requested) {
      const i = intentSchema.parse(requested);
      guard(same(i, context));
      if (previous)
        guard(
          i.action === 'reconcile' &&
            matches(previous, i) &&
            previous.shift === i.shift &&
            previous.returned === i.returned &&
            (!previous.receipt || previous.receipt === i.receipt),
        );
      authorize(await read(), i);
      guard(await io.stillActive());
      guard((await io.storage.get()) === saved);
      expected = i;
      marker = JSON.stringify(i);
      await io.storage.save(marker);
      guard((await io.storage.get()) === marker && (await io.stillActive()));
      try {
        await io.send(i);
      } catch {
        /* read only below */
      }
    }
    const book = await read();
    guard(await io.stillActive());
    if (!expected || marker === null) return { book, verified: false };
    guard(forBook(expected, book));
    const done = book.history[expected.seen];
    if (done && matches(done, expected) && (!expected.receipt || done.refund === expected.receipt)) {
      await io.storage.clearIf(marker);
      return { book, verified: true };
    }
    guard(
      book.history.length === expected.seen &&
        book.pending &&
        matches(book.pending, expected) &&
        (!expected.receipt || book.pending.refund === expected.receipt),
    );
    return { book, verified: false };
  } finally {
    if (requested) writing.delete(sale);
  }
}
