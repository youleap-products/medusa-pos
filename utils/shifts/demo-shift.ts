import { z } from 'zod/v4';
import { allowDemoDelivery } from '../fulfillment/demo-delivery';

export const demoShiftRoute = '/admin/pos-demo-shift';
export const reasons = {
  recount: 'Counting error',
  cash_change: 'Change discrepancy',
  unexplained: 'Cause unknown',
} as const;
export type Reason = keyof typeof reasons;
type Context = { clerk: string; location: string };
export function allowDemoShifts(simulated: boolean, pickup: string | undefined, flag: string | undefined, url: string) {
  return flag === '1' && allowDemoDelivery(simulated, pickup, url);
}

const id = z.string().regex(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
const amount = z.number().int().nonnegative();
const count = amount.max(100000000);
const date = z.iso.datetime();
const totals = z.strictObject({
  sales: amount,
  cash: amount,
  card: amount,
  cashRefund: amount,
  cardRefund: amount,
  unresolved: amount,
  expected: amount,
});
const variance = z.strictObject({
  id,
  counted: count,
  expected: amount,
  recorded: date,
  reason: z.enum(['recount', 'cash_change', 'unexplained']),
});
const shiftData = z.strictObject({
  id,
  opening: count,
  closed: z.boolean(),
  counted: count.nullable(),
  totals,
  station: z.literal('demo-01'),
  openedAt: date,
  closedAt: date.nullable(),
  report: id.nullable(),
  variance: variance.nullable(),
});
const snapshot = z.strictObject({
  clerk: z.string().min(1),
  location: z.string().min(1),
  station: z.literal('demo-01'),
  currency: z.literal('ils'),
  shift: shiftData.nullable(),
});
export type Snapshot = z.infer<typeof snapshot>;
export function parseShift(response: unknown, context: Context): Snapshot {
  const result = snapshot.parse(response);
  if (result.location !== context.location || result.clerk !== context.clerk) throw Error('Incorrect shift identity');
  const s = result.shift;
  if (!s) return result;
  const t = s.totals;
  if (
    t.expected !== s.opening + t.cash - t.cashRefund ||
    t.cardRefund > t.card ||
    t.cashRefund > t.cash ||
    !Number.isSafeInteger(t.cash + t.card) ||
    (t.sales === 0) !== (t.card + t.cash === 0)
  )
    throw Error('Inconsistent totals');
  if (
    s.closed
      ? !s.closedAt ||
        !s.report ||
        s.counted !== t.expected ||
        t.unresolved ||
        Date.parse(s.closedAt) < Date.parse(s.openedAt)
      : s.closedAt !== null || s.report !== null || s.counted !== null
  )
    throw Error('Inconsistent report');
  if (
    s.variance &&
    (s.variance.expected === s.variance.counted ||
      Date.parse(s.variance.recorded) < Date.parse(s.openedAt) ||
      (s.closedAt && Date.parse(s.variance.recorded) > Date.parse(s.closedAt)))
  )
    throw Error('Inconsistent variance');
  return result;
}

// Keep typed amounts in integer agorot. Never round an ambiguous cash count.
export function parseCount(value: string): number | null {
  if (!/^(?:0|[1-9][0-9]{0,6})(?:\.[0-9]{1,2})?$/.test(value)) return null;
  const [major, minor = ''] = value.split('.');
  const n = Number(major) * 100 + Number(minor.padEnd(2, '0'));
  return count.safeParse(n).success ? n : null;
}
export function ils(agorot: number) {
  return '₪' + (agorot / 100).toFixed(2);
}

type Intent = {
  id: string;
  amount: number;
  clerk: string;
  location: string;
  station: string;
  confirm: true;
} & (
  | { action: 'open'; previous: string | null }
  | ({ seen: z.infer<typeof totals>; varianceId: string | null } & (
      | { action: 'close' }
      | { action: 'variance'; note: string; reason: Reason }
    ))
);
export function plan(snapshot: Snapshot, input: string, reason: Reason | null, freshId: () => string): Intent | null {
  const n = parseCount(input);
  if (n === null) return null;
  const { clerk, station, location, shift } = snapshot;
  const common = { clerk, location, station, amount: n, confirm: true as const };
  if (!shift || shift.closed)
    return { ...common, id: id.parse(freshId()), action: 'open', previous: shift?.id ?? null };
  if (shift.totals.unresolved) return null;
  const base = { ...common, id: shift.id, seen: shift.totals, varianceId: shift.variance?.id ?? null };
  if (n === shift.totals.expected) return { ...base, action: 'close' };
  if (!reason || !Object.prototype.hasOwnProperty.call(reasons, reason)) return null;
  return { ...base, action: 'variance', note: id.parse(freshId()), reason };
}
export type ShiftIntent = Intent;
export function confirmed(intent: Intent, current: Snapshot) {
  const { shift } = current;
  if (
    !shift ||
    shift.id !== intent.id ||
    current.clerk !== intent.clerk ||
    current.location !== intent.location ||
    current.station !== intent.station
  )
    return false;
  if (intent.action === 'open') return !shift.closed && shift.opening === intent.amount;
  if (intent.action === 'variance')
    return (
      !shift.closed &&
      shift.variance?.id === intent.note &&
      shift.variance.counted === intent.amount &&
      shift.variance.expected === intent.seen.expected &&
      shift.variance.reason === intent.reason
    );
  return (
    shift.closed &&
    !!shift.report &&
    shift.counted === intent.amount &&
    (shift.variance?.id ?? null) === intent.varianceId &&
    Object.entries(intent.seen).every(([key, value]) => shift.totals[key as keyof typeof shift.totals] === value)
  );
}

// A write is attempted once, including if the network disconnects after commit.
// A separate read is authoritative. Never treat an empty response as confirmation.
export async function synchronize(
  context: Context,
  read: () => Promise<unknown>,
  write?: { intent: Intent; send: (intent: Intent) => Promise<unknown> },
) {
  if (write) {
    if (write.intent.clerk !== context.clerk || write.intent.location !== context.location)
      throw Error('Shift changed');
    try {
      await write.send(write.intent);
    } catch {
      /* Only read from this point on. */
    }
  }
  const snapshot = parseShift(await read(), context);
  return { snapshot, confirmed: write ? confirmed(write.intent, snapshot) : undefined };
}

// Historical requests are read-only and anchored to the displayed register.
// Never interpret the current shift as a response to a missing historical one.
type Totals = z.infer<typeof totals>;
const comparison = snapshot.omit({ shift: true }).extend({
  shift: shiftData.omit({ variance: true }),
  previous: id.nullable(),
  matched: z.boolean(),
  recomputed: totals,
});
const noPrevious = snapshot.extend({ before: id, shift: z.null() });
export type HistoryCursor =
  | { kind: 'before'; key: string; until: string }
  | { kind: 'report'; key: string; until?: string; original?: NonNullable<Snapshot['shift']> };
export type HistoryRecord = z.infer<typeof comparison>;
export function historyStart(shift: NonNullable<Snapshot['shift']>): HistoryCursor {
  if (shift.closed) return { kind: 'report', key: id.parse(shift.report), original: shift };
  return { kind: 'before', key: id.parse(shift.id), until: shift.openedAt };
}
export function historyUrl(cursor: HistoryCursor) {
  return demoShiftRoute + '?' + cursor.kind + '=' + id.parse(cursor.key);
}
export function sameTotals(a: Totals, b: Totals) {
  return (Object.keys(totals.shape) as (keyof Totals)[]).every((k) => a[k] === b[k]);
}
export function parseHistory(
  input: unknown,
  context: Context,
  cursor: HistoryCursor,
  seen: readonly string[],
): HistoryRecord | null {
  const before = cursor.kind === 'before';
  if (before) {
    const empty = noPrevious.safeParse(input);
    if (empty.success) {
      const { before: anchor, ...current } = empty.data;
      parseShift(current, context);
      if (anchor !== cursor.key) throw Error('Wrong active shift');
      return null;
    }
  }
  const result = before ? comparison.extend({ before: id }).parse(input) : comparison.parse(input);
  if (before && (!('before' in result) || result.before !== cursor.key)) throw Error('Wrong shift link');
  const { clerk, location, station, currency, shift: s, previous, matched, recomputed } = result;
  parseShift({ clerk, location, station, currency, shift: { ...s, variance: null } }, context);
  if (
    !s.closed ||
    !s.report ||
    !s.closedAt ||
    seen.includes(s.report) ||
    s.report === previous ||
    (previous !== null && seen.includes(previous)) ||
    (before ? s.id === cursor.key : s.report !== cursor.key) ||
    (cursor.until !== undefined && Date.parse(s.closedAt) > Date.parse(cursor.until))
  )
    throw Error('Invalid history link');
  if (!before && cursor.original) {
    const current = cursor.original;
    if (
      current.id !== s.id ||
      current.report !== s.report ||
      current.closedAt !== s.closedAt ||
      current.openedAt !== s.openedAt ||
      current.opening !== s.opening ||
      current.counted !== s.counted ||
      !sameTotals(current.totals, s.totals)
    )
      throw Error('Closed register data changed');
  }
  // A mismatch is useful evidence. Never turn it into a successful check or
  // substitute the recalculation for the report saved when the register closed.
  if (matched && (!sameTotals(s.totals, recomputed) || recomputed.unresolved !== 0)) throw Error('Unverified match');
  return { clerk, location, station, currency, shift: s, previous, matched, recomputed };
}
