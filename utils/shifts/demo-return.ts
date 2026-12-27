import { practiceLineTotal } from '../catalog/migration-practice';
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
  state: z.enum([
    'available',
    'requested',
    'received',
    'review',
    'match_request',
    'match_receive',
    'waiting_request',
    'waiting_receive',
  ]),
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
export type StopReturn = { stop: ReturnCommand };
export type ReturnPlan = ReturnCommand | StopReturn;
type IO = {
  attempt?: (id: string) => Promise<unknown>;
  stop?: (body: ReturnCommand) => Promise<unknown>;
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
    practiceLineTotal(a.lines.reduce((t, x) => t + x.quantity, 0), a.amount)
  );
}
export function readReturn(value: unknown, context: ReturnIdentity) {
  const b = record.parse(value);
  check(same(b, identity.parse(context)));
  if (b.state === 'available') check(!b.request && !b.receipt && !b.returned);
  else {
    check(b.request && b.receipt !== b.request);
    if (b.state === 'waiting_request') check(!b.closed && !b.receipt && !b.returned);
    else if (b.state === 'waiting_receive') check(!b.closed && b.receipt && b.returned);
    else if (b.state !== 'review') {
      check(b.returned);
      check(Boolean(b.receipt) === (b.state === 'received' || b.state === 'match_receive'));
    }
  }
  return b;
}
export function planReturn(b: ReturnRecord, generate: () => string): ReturnCommand | null {
  if (
    b.closed ||
    b.state === 'waiting_request' ||
    b.state === 'waiting_receive' ||
    b.state === 'received' ||
    b.state === 'review'
  )
    return null;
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
const ticket = z.strictObject({
  id: uuid,
  sale: key,
  shift: uuid,
  state: z.enum(['absent', 'waiting', 'issued', 'stopped']),
  command: command.nullable(),
});
function equalCommands(a: ReturnCommand, b: ReturnCommand) {
  return (
    a.action === b.action &&
    a.shift === b.shift &&
    a.id === b.id &&
    a.returned === b.returned &&
    a.request === b.request &&
    same(a, b)
  );
}
function held(book: ReturnRecord): ReturnCommand | null {
  const { state, closed: _, receipt, ...rest } = book;
  if (state === 'waiting_request')
    return command.parse({ ...rest, action: 'request', request: null, id: book.request, confirm: true });
  if (state === 'waiting_receive') return command.parse({ ...rest, action: 'receive', id: receipt, confirm: true });
  return null;
}
// The only proof of a stopped command is the durable server entry, bound to
// the exact operation, item lines, shift and payment. "Absent" is not proof.
async function inspectAttempt(io: IO, book: ReturnRecord, attempt: ReturnCommand) {
  check(io.attempt && io.stop && same(attempt, book) && attempt.shift === book.shift);
  const request = attempt.action === 'request';
  check(request || attempt.action === 'receive');
  check(
    request
      ? attempt.request === null && attempt.returned === null
      : !!attempt.request &&
          !!attempt.returned &&
          attempt.request === book.request &&
          attempt.returned === book.returned &&
          attempt.request !== attempt.id,
  );
  const proof = ticket.parse(await io.attempt(attempt.id));
  check(proof.sale === book.sale && proof.shift === book.shift && proof.id === attempt.id);
  if (proof.state === 'absent') check(!proof.command);
  else check(proof.command && equalCommands(proof.command, attempt));
  if (proof.state === 'waiting') {
    const pending = held(book);
    check(pending && equalCommands(attempt, pending));
  } else {
    check(proof.state !== 'issued' && attempt.id !== book.request && attempt.id !== book.receipt);
  }
  check(await io.current());
  return proof.state;
}
type Result = { book: ReturnRecord; verified: boolean; canStop?: ReturnCommand; stopped?: boolean };
const writing = new Set<string>();
export async function syncReturn(context: ReturnIdentity, io: IO, intent?: ReturnPlan): Promise<Result> {
  const { sale } = identity.parse(context);
  check(!writing.has(sale));
  if (intent) writing.add(sale);
  try {
    const read = async () => readReturn(await io.read(), context);
    let marker = await io.store.get();
    let expected = marker === null ? null : command.parse(JSON.parse(marker));
    if (expected) check(same(expected, context));
    if (intent) {
      const fresh = await read();
      const stopping = 'stop' in intent;
      const action = command.parse(stopping ? intent.stop : intent);
      if (stopping) {
        const candidate = expected ?? held(fresh);
        check(!fresh.closed && candidate && equalCommands(candidate, action));
        const status = await inspectAttempt(io, fresh, action);
        check(status === 'waiting' || status === 'absent');
      } else {
        const planned = planReturn(fresh, () => action.id);
        check(planned && equalCommands(planned, action));
        if (expected) {
          check(!matchMarker(expected, fresh) && action.id === expected.id && action.action.startsWith('match_'));
        }
      }
      check((await io.current()) && (await io.store.get()) === marker);
      expected = action;
      // Retain the original intent even if the stop message or response is lost.
      marker = JSON.stringify(action);
      await io.store.save(marker);
      check((await io.store.get()) === marker && (await io.current()));
      try {
        if (stopping) await io.stop!(action);
        else await io.send(action);
      } catch {
        /* Only read back. */
      }
    }
    const book = await read();
    check(await io.current());
    const pending = held(book);
    const candidate = expected ?? pending;
    if (!candidate) return { book, verified: false };
    if (
      expected &&
      marker !== null &&
      expected.id ===
        (expected.action === 'request' || expected.action === 'match_request' ? book.request : book.receipt) &&
      !pending
    ) {
      if (matchMarker(expected, book)) {
        await io.store.clearIf(marker);
        return { book, verified: true };
      }
      check(['review', 'match_request', 'match_receive'].includes(book.state));
      return { book, verified: false };
    }
    const state = await inspectAttempt(io, book, candidate);
    check((await io.store.get()) === marker);
    if (state === 'stopped') {
      check(marker !== null && expected);
      await io.store.clearIf(marker);
      return { book, verified: false, stopped: true };
    }
    check(!book.closed);
    return { book, verified: false, canStop: candidate };
  } finally {
    if (intent) writing.delete(sale);
  }
}

// An already delivered order can be missing its local journal update. This
// operation verifies that observation and never dispatches a second delivery.
const handover = identity.extend({ shift: uuid, delivered: z.iso.datetime(), state: z.enum(['recorded', 'matched']) });
export type Handover = z.infer<typeof handover>;
type MatchHandover = Omit<Handover, 'state'> & { confirm: true };
export function handoverReviewPath(sale: string) {
  return '/admin/orders/' + key.parse(sale) + '/pos-demo-handover-review';
}
export function deliveryProof(raw: unknown, context: ReturnIdentity, when: string) {
  const result = handover.parse(raw);
  check(same(result, identity.parse(context)) && result.delivered === when);
  return result;
}
export async function matchHandover(
  approved: Handover,
  io: {
    current: () => Promise<boolean>;
    read: () => Promise<unknown>;
    send: (body: MatchHandover) => Promise<unknown>;
  },
) {
  const { state, ...context } = handover.parse(approved);
  check(state === 'recorded');
  const verify = async () => {
    const result = deliveryProof(
      await io.read(),
      {
        sale: context.sale,
        clerk: context.clerk,
        customer: context.customer,
        location: context.location,
        fulfillment: context.fulfillment,
        payment: context.payment,
        lines: context.lines,
        amount: context.amount,
      },
      context.delivered,
    );
    check(result.shift === context.shift && (await io.current()));
    return result.state;
  };
  if ((await verify()) === 'matched') return;
  try {
    await io.send({ ...context, confirm: true });
  } catch {
    /* Read the same receipt again. */
  }
  check((await verify()) === 'matched');
}
