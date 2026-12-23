import { allowDemoShifts, confirmed, parseCount, parseShift, plan, synchronize } from '../demo-shift';
const context = { clerk: 'c', location: 's' };
const origin = 'http://127.0.0.1:19327';
const key = 'bae923cd-c73c-421d-840a-434d5fd80744';
const report = 'ad6dc99e-59ae-4782-8d4e-eaaa2f990ae2';
const note = 'caa18aac-9b9e-401f-b6aa-565005be182f';
const time = '2026-12-23T10:01:01.123Z';
const before = '2026-12-23T10:01:00.123Z';
const empty = { ...context, shift: null, currency: 'ils' as const, station: 'demo-01' as const };
const totals = { sales: 1, cash: 40000, card: 60000, cashRefund: 0, cardRefund: 10000, unresolved: 0, expected: 50000 };
const open = {
  id: key,
  station: empty.station,
  opening: 10000,
  closed: false,
  counted: null,
  closedAt: null,
  openedAt: time,
  totals,
  report: null,
  variance: null,
};
const closed = { ...open, closed: true, counted: 50000, closedAt: time, report };
const variance = { id: note, expected: 50000, counted: 45000, reason: 'recount' as const, recorded: time };
const live = { ...empty, shift: open };
const final = { ...empty, shift: closed };
const close = plan(live, '500', null, () => report)!;
const start = plan(empty, '100', null, () => key)!;
const count = plan(live, '450', 'recount', () => note)!;
describe('mock shift scope', () => {
  it('requires both opt-ins and the development simulator', () => {
    expect(allowDemoShifts(true, '1', '1', origin)).toBe(true);
    expect(allowDemoShifts(false, '1', '1', origin)).toBe(false);
    expect(allowDemoShifts(true, '1', undefined, origin)).toBe(false);
    expect(allowDemoShifts(true, undefined, '1', origin)).toBe(false);
  });
  it.each([
    'https://shop.invalid',
    'http://localhost:80',
    'http://127.0.0.1:123.evil',
    'http://127.0.0.1:12/',
    'http://192.168.1.1:8080',
  ])('rejects %s', (u) => {
    expect(allowDemoShifts(true, '1', '1', u)).toBe(false);
  });
  it.each([
    ['0', 0],
    ['0.09', 9],
    ['1.9', 190],
    ['12.34', 1234],
    ['1000000.00', 100000000],
  ] as const)('cash %s uses exact agorot', (s, n) => expect(parseCount(s)).toBe(n));
  it.each([
    '',
    '-0',
    '00',
    '2.',
    '1.009',
    '1e3',
    ' 0',
    '1,20',
    '2\n',
    '1000000.01',
    '+0.2',
    'NaN',
    'Infinity',
    '0.00 1',
  ])('refuses ambiguous cash %j', (x) => expect(parseCount(x)).toBeNull());
  it.each([empty, live, final, { ...live, shift: { ...open, variance } }])('parses valid snapshots', (snapshot) =>
    expect(parseShift(snapshot, context)).toEqual(snapshot),
  );
  it.each([
    null,
    {},
    false,
    { ...live, clerk: 'b' },
    { ...live, location: 't' },
    { ...live, station: 'other' },
    { ...live, currency: 'usd' },
    { ...live, shift: undefined },
    { ...live, writeKey: 'unsafe' },
  ])('ignores wrong identity or format %#', (snapshot) => expect(() => parseShift(snapshot, context)).toThrow());
  it.each([
    { id: 'a' },
    { opening: -1 },
    { opening: 1.1 },
    { station: 'other' },
    { closedAt: time },
    { closed: 'false' },
    { counted: 0 },
    { report },
    { openedAt: 'bad' },
    { variance: { ...variance, reason: 'other' } },
    { variance: { ...variance, expected: 45000 } },
    { variance: { ...variance, recorded: before } },
  ])('rejects impossible open shift %#', (change) =>
    expect(() => parseShift({ ...live, shift: { ...open, ...change } }, context)).toThrow(),
  );
  it.each([
    { report: null },
    { closedAt: before },
    { closedAt: null },
    { counted: 0 },
    { totals: { ...totals, unresolved: 1 } },
  ])('rejects inconsistent Z report %#', (change) =>
    expect(() => parseShift({ ...live, shift: { ...closed, ...change } }, context)).toThrow(),
  );
  it.each([
    { cash: -1 },
    { card: 0 },
    { expected: 50001 },
    { sales: 0 },
    { unresolved: 0.1 },
    { cardRefund: 60001 },
    { cashRefund: 40001, expected: 9999 },
    { sales: '1' },
    { cash: 1.2, expected: 10001.2 },
  ])('rejects inconsistent totals %#', (change) =>
    expect(() => parseShift({ ...live, shift: { ...open, totals: { ...totals, ...change } } }, context)).toThrow(),
  );
});
describe('shift decisions and recovery', () => {
  it('requires a preceding close when opening the next shift', () => {
    expect(start).toMatchObject({ ...context, action: 'open', previous: null, id: key, amount: 10000 });
    expect(plan(final, '0', null, () => note)).toMatchObject({ action: 'open', previous: key, id: note, amount: 0 });
    expect(confirmed(start, live)).toBe(true);
    expect(confirmed(start, final)).toBe(false);
  });
  it('blocks unresolved or invalid counts and never closes a discrepancy', () => {
    expect(plan(live, '500.009', null, () => note)).toBeNull();
    expect(plan(live, '450', null, () => note)).toBeNull();
    expect(
      plan({ ...live, shift: { ...open, totals: { ...totals, unresolved: 1 } } }, '500', null, () => note),
    ).toBeNull();
    expect(count).toMatchObject({ action: 'variance', seen: totals, id: key, note, reason: 'recount', amount: 45000 });
    expect(confirmed(count, live)).toBe(false);
    expect(confirmed(count, { ...live, shift: { ...open, variance } })).toBe(true);
    expect(confirmed(count, { ...live, shift: { ...open, variance: { ...variance, id: report } } })).toBe(false);
  });
  it('includes the last saved variance and the exact statement when closing', () => {
    const after = plan({ ...live, shift: { ...open, variance } }, '500', null, () => note)!;
    expect(after).toEqual({ ...close, varianceId: note });
    expect(confirmed(after, final)).toBe(false);
    expect(confirmed(after, { ...final, shift: { ...closed, variance } })).toBe(true);
    expect(confirmed(close, { ...final, shift: { ...closed, totals: { ...totals, card: 65000 } } })).toBe(false);
  });
  it.each(['empty', 'lost', '404', 'late'])(
    'never retries a write on %s and requires a matching read',
    async (fault) => {
      const send = jest.fn(async () => {
        if (fault === 'lost' || fault === '404') throw Error(fault);
        return {};
      });
      const read = jest.fn(async () => (fault === '404' || fault === 'late' ? live : final));
      const done = await synchronize(context, read, { send, intent: close });
      expect(done.confirmed).toBe(fault === 'empty' || fault === 'lost');
      expect(send).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledTimes(1);
    },
  );
  it('ignores optimistic writes, fails closed on lost or changed read and never dispatches under another actor', async () => {
    const send = jest.fn(async () => final);
    await expect(
      synchronize(
        context,
        async () => {
          throw Error('offline');
        },
        { send, intent: close },
      ),
    ).rejects.toThrow();
    await expect(
      synchronize(context, async () => ({ ...final, clerk: 'b' }), { send, intent: close }),
    ).rejects.toThrow();
    await expect(
      synchronize({ ...context, location: 'other' }, async () => final, { send, intent: close }),
    ).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(2);
  });
});
