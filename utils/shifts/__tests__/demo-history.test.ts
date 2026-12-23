import { historyStart, historyUrl, parseHistory, type HistoryCursor } from '../demo-shift';
const location = 'location',
  clerk = 'cashier';
const context = { location, clerk };
const identity = { ...context, station: 'demo-01' as const, currency: 'ils' as const };
const shiftId = '12466469-092c-41ac-9fd0-ad225a3373ac';
const report = '45faced2-f7ec-4cd1-91ed-578d93990aed';
const previous = '73967d33-bbbc-477e-8cfe-3c7f6250b80b';
const current = '2f18d616-7daf-47bb-8181-fac25525f609';
const openedAt = '2026-12-23T10:00:00.123Z',
  closedAt = '2026-12-23T10:10:00.123Z';
const totals = {
  sales: 1,
  cash: 40000,
  card: 60000,
  cashRefund: 40000,
  cardRefund: 60000,
  unresolved: 0,
  expected: 10000,
};
const shift = {
  id: shiftId,
  station: identity.station,
  opening: 10000,
  counted: 10000,
  closed: true,
  openedAt,
  closedAt,
  report,
  totals,
};
const response = { ...identity, shift, previous, recomputed: totals, matched: true };
const cursor = historyStart({ ...shift, variance: null });
const before = historyStart({
  ...shift,
  id: current,
  closed: false,
  openedAt: closedAt,
  closedAt: null,
  report: null,
  counted: null,
  variance: null,
});
const read = (input: unknown, c: HistoryCursor = cursor, seen: string[] = []) => parseHistory(input, context, c, seen);
it('requests only the selected report and accepts a verified matching copy', () => {
  expect(historyUrl(cursor)).toBe('/admin/pos-demo-shift?report=' + report);
  expect(read(response)).toEqual(response);
});
it('requests the predecessor while the new register is open and checks its anchor', () => {
  expect(historyUrl(before)).toBe('/admin/pos-demo-shift?before=' + current);
  expect(read({ ...response, before: current }, before)).toEqual(response);
  expect(read({ ...identity, before: current, shift: null }, before)).toBeNull();
});
it('does not modify the signed-off totals or hide a reported mismatch', () => {
  const copy = { ...response, matched: false, recomputed: { ...totals, expected: 9999 } };
  expect(read(copy)?.shift.totals.expected).toBe(10000);
  expect(read(copy)?.recomputed.expected).toBe(9999);
  expect(read({ ...response, matched: false })?.matched).toBe(false);
});
it.each(['sales', 'card', 'cash', 'cashRefund', 'cardRefund', 'expected', 'unresolved'])(
  'never trusts a false match on %s',
  (key) => {
    const field = key as keyof typeof totals;
    expect(() => read({ ...response, recomputed: { ...totals, [key]: totals[field] + 1 } })).toThrow();
  },
);
it.each([
  null,
  undefined,
  {},
  { ...response, extra: true },
  { ...response, matched: 1 },
  { ...response, matched: undefined },
  { ...response, clerk: 'changed' },
  { ...response, station: 'different' },
  { ...response, location: 'altered' },
  { ...response, currency: 'usd' },
  { ...response, previous: report },
  { ...response, previous: 'unknown' },
  { ...response, shift: null },
  { ...response, shift: { ...shift, report: previous } },
  { ...response, shift: { ...shift, id: previous } },
  { ...response, shift: { ...shift, closed: false } },
  { ...response, shift: { ...shift, closedAt: openedAt } },
  { ...response, shift: { ...shift, counted: 10001 } },
  { ...response, shift: { ...shift, totals: { ...totals, cashRefund: 40001 } } },
  { ...response, recomputed: { ...totals, card: 0.1 } },
  { ...response, recomputed: { ...totals, card: -10 } },
  { ...response, recomputed: { ...totals, sales: Number.MAX_SAFE_INTEGER + 2 } },
  { ...identity, shift: null, before: current },
  { ...response, before: current },
])('rejects unverified stored data %#', (value) => expect(() => read(value)).toThrow());
it.each([
  response,
  { ...response, before: previous },
  { ...identity, before: shiftId, shift: null },
  { ...identity, clerk: 'other', before: current, shift: null },
  { ...response, shift: { ...shift, id: current }, before: current },
])('refuses mismatched active register %#', (v) => expect(() => read(v, before)).toThrow());
it('rejects cycles and reports from overlapping later shifts', () => {
  expect(() => read(response, cursor, [report])).toThrow();
  expect(() => read(response, cursor, [previous])).toThrow();
  expect(() => read(response, { kind: 'report', key: report, until: openedAt })).toThrow();
});
it('rejects malformed route identifiers before dispatch', () => {
  expect(() => historyUrl({ kind: 'report', key: 'invalid&before=' + current })).toThrow();
});
it('verifies the closed anchor even when both response totals were altered identically', () => {
  const changed = { ...totals, card: 60001 };
  expect(() => read({ ...response, recomputed: changed, shift: { ...shift, totals: changed } })).toThrow();
});
