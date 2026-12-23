import { z } from 'zod/v4';

const key = z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/);
const uuid = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
const item = z.strictObject({ id: key, quantity: z.number().int().min(1).max(3) });
const identity = z.strictObject({
  sale: key,
  clerk: key,
  customer: key,
  location: key,
  payment: key,
  fulfillment: key,
  amount: z.number().int().positive().max(300000),
  lines: z.array(item).min(1).max(3),
});
const record = identity.extend({
  shift: uuid,
  closed: z.boolean(),
  request: uuid.nullable(),
  receipt: uuid.nullable(),
  returned: key.nullable(),
  state: z.enum(['available', 'requested', 'received', 'review', 'match_request', 'match_receive']),
});
const command = identity.extend({
  shift: uuid,
  request: uuid.nullable(),
  returned: key.nullable(),
  action: z.enum(['request', 'receive', 'match_request', 'match_receive']),
  id: uuid,
  confirm: z.literal(true),
});
export type ReturnIdentity = z.infer<typeof identity>;
export type ReturnRecord = z.infer<typeof record>;
export type ReturnCommand = z.infer<typeof command>;
type IO = {
  read: () => Promise<unknown>;
  send: (body: ReturnCommand) => Promise<unknown>;
  current: () => Promise<boolean>;
  store: {
    get: () => Promise<string | null>;
    save: (value: string) => Promise<void>;
    clearIf: (value: string) => Promise<void>;
  };
};
export function returnPath(id: string) {
  return '/admin/orders/' + key.parse(id) + '/pos-demo-return';
}
function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Check the stock return before continuing.');
}
function same(a: ReturnIdentity, b: ReturnIdentity) {
  const lines = new Map(a.lines.map((x) => [x.id, x.quantity]));
  return (
    a.sale === b.sale &&
    a.customer === b.customer &&
    a.location === b.location &&
    a.payment === b.payment &&
    a.fulfillment === b.fulfillment &&
    a.clerk === b.clerk &&
    a.amount === b.amount &&
    lines.size === a.lines.length &&
    a.lines.length === b.lines.length &&
    new Set(b.lines.map((x) => x.id)).size === b.lines.length &&
    b.lines.every((x) => lines.get(x.id) === x.quantity) &&
    a.lines.reduce((t, x) => t + x.quantity, 0) * 100000 === a.amount
  );
}
export function readReturn(value: unknown, context: ReturnIdentity) {
  const b = record.parse(value);
  check(same(b, identity.parse(context)));
  if (b.state === 'available') check(!b.request && !b.receipt && !b.returned);
  else {
    check(b.request && b.receipt !== b.request);
    if (b.state !== 'review') {
      check(b.returned);
      check(Boolean(b.receipt) === (b.state === 'received' || b.state === 'match_receive'));
    }
  }
  return b;
}
export function planReturn(b: ReturnRecord, generate: () => string): ReturnCommand | null {
  if (b.closed || b.state === 'received' || b.state === 'review') return null;
  const { closed: _, state, receipt, ...rest } = b;
  const action = state === 'available' ? 'request' : state === 'requested' ? 'receive' : state;
  const id = action === 'match_request' ? b.request : action === 'match_receive' ? receipt : generate();
  if (!id || (action === 'receive' && id === b.request)) return null;
  return command.parse({ ...rest, action, id, confirm: true });
}
function matchMarker(i: ReturnCommand, b: ReturnRecord) {
  check(same(i, b) && i.shift === b.shift);
  const request = i.action === 'request' || i.action === 'match_request';
  if (i.action === 'request') check(i.request === null && i.returned === null);
  else check(i.request && i.request === b.request && i.returned && i.returned === b.returned);
  check(i.id === (request ? b.request : b.receipt));
  return b.state === 'received' || (request && b.state === 'requested');
}
// Never issue a second stock operation based on a timeout. Only a server
// read of the very same movement may clear a local marker.
const writing = new Set<string>();
export async function syncReturn(context: ReturnIdentity, io: IO, intent?: ReturnCommand) {
  const { sale } = identity.parse(context);
  check(!writing.has(sale));
  if (intent) writing.add(sale);
  try {
    const read = async () => readReturn(await io.read(), context);
    let marker = await io.store.get();
    let expected = marker === null ? null : command.parse(JSON.parse(marker));
    if (expected) check(same(expected, context));
    if (intent) {
      const action = command.parse(intent);
      const fresh = await read();
      const planned = planReturn(fresh, () => action.id);
      check(
        planned &&
          same(planned, action) &&
          planned.action === action.action &&
          planned.id === action.id &&
          planned.shift === action.shift &&
          planned.request === action.request &&
          planned.returned === action.returned,
      );
      if (expected) {
        check(!matchMarker(expected, fresh) && action.id === expected.id && action.action.startsWith('match_'));
      }
      check((await io.current()) && (await io.store.get()) === marker);
      expected = action;
      marker = JSON.stringify(action);
      await io.store.save(marker);
      check((await io.store.get()) === marker && (await io.current()));
      try {
        await io.send(action);
      } catch {
        /* Only read back. */
      }
    }
    const book = await read();
    check(await io.current());
    if (!expected || marker === null) return { book, verified: false };
    if (matchMarker(expected, book)) {
      await io.store.clearIf(marker);
      return { book, verified: true };
    }
    check(['review', 'match_request', 'match_receive'].includes(book.state));
    return { book, verified: false };
  } finally {
    if (intent) writing.delete(sale);
  }
}
