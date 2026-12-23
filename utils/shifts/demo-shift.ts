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
