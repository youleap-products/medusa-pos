import {
  parseRefund,
  planReconciliation,
  planRefund,
  refundPath,
  syncRefund,
  type RefundBook,
  type RefundIntent,
} from '../demo-refund';
const ctx = { sale: 'order_1', clerk: 'clerk', payment: 'pay_1', location: 'stock', customer: 'demo' };
const ref = (n: number) => 'ad21edfc-3f5e-4977-b166-' + String(n).padStart(12, '0');
const start: RefundBook = {
  ...ctx,
  returned: 'ret_1',
  station: 'demo-01',
  shift: ref(0),
  currency: 'ils',
  amount: 100000,
  balance: 100000,
  closed: false,
  pending: null,
  history: [],
  parts: [
    { ref: ref(1), method: 'cash', amount: 40000, refunded: 0 },
    { ref: ref(2), method: 'card', amount: 60000, refunded: 0 },
  ],
};
const request = planRefund(start, ref(2), '200', () => ref(3))!;
const event = { part: ref(2), amount: 20000, prior: 0, method: 'card' as const, id: ref(3) };
const done: RefundBook = {
  ...start,
  balance: 80000,
  parts: [start.parts[0], { ...start.parts[1], refunded: 20000 }],
  history: [{ ...event, refund: 'ref_1', reconciled: false }],
};
const uncertain: RefundBook = { ...start, pending: { ...event, state: 'uncertain', refund: null } };
const credited: RefundBook = { ...start, pending: { ...event, state: 'credited', refund: 'ref_1' } };
const posted: RefundBook = { ...start, balance: 80000, pending: { ...event, state: 'posted', refund: 'ref_1' } };
const repair = planReconciliation(credited)!;
function fake() {
  let saved: string | null = null;
  let state: unknown = start;
  const storage = {
    get: jest.fn(async () => saved),
    save: jest.fn(async (v: string) => {
      saved = v;
    }),
    clearIf: jest.fn(async (v: string) => {
      if (saved === v) saved = null;
    }),
  };
  return {
    storage,
    read: jest.fn(async () => state),
    send: jest.fn(async (_i: RefundIntent): Promise<unknown> => {
      state = done;
      return {};
    }),
    stillActive: jest.fn(async () => true),
    update: (v: unknown) => {
      state = v;
    },
    marker: () => saved,
  };
}
describe('demo refund evidence', () => {
  test('uses an order scoped route', () => {
    expect(refundPath('order_1')).toBe('/admin/orders/order_1/pos-demo-refund');
    expect(() => refundPath('')).toThrow();
  });
  test.each([start, done, uncertain, credited, posted])('accepts a matching snapshot', (b) =>
    expect(parseRefund(b, ctx)).toEqual(b),
  );
  test.each(['location', 'sale', 'customer', 'payment', 'clerk', 'currency', 'station'] as const)(
    'rejects changed %s',
    (field) => {
      expect(() => parseRefund({ ...done, [field]: 'other' }, ctx)).toThrow();
    },
  );
  test.each([
    undefined,
    null,
    {},
    [],
    { ...done, closed: true },
    { ...done, history: [] },
    { ...done, balance: 0 },
    { ...done, amount: 1 },
    { ...start, parts: [...start.parts, start.parts[0]] },
    { ...done, history: [...done.history, ...done.history] },
    { ...done, extra: 100 },
    { ...done, parts: start.parts },
    { ...done, history: [{ ...done.history[0], method: 'cash' }] },
    { ...done, history: [{ ...done.history[0], part: ref(1) }] },
    { ...done, history: [{ ...done.history[0], prior: 1 }] },
    { ...done, history: [{ ...done.history[0], refund: '' }] },
    { ...posted, balance: 100000 },
    { ...credited, balance: 80000 },
    { ...uncertain, pending: { ...uncertain.pending, refund: 'x' } },
    { ...posted, pending: { ...posted.pending, refund: null } },
    { ...start, parts: [{ ...start.parts[0], amount: 1.01 }, start.parts[1]] },
    { ...done, pending: { ...done.history[0], state: 'posted' } },
    { ...done, pending: { ...credited.pending, prior: 20000, id: ref(77) } },
    { ...start, pending: { ...credited.pending, amount: 70000 } },
  ])('refuses unbalanced, incomplete or duplicate identities %#', (value) =>
    expect(() => parseRefund(value, ctx)).toThrow(),
  );
  test.each(['0', '-1', '200.001', '1.', '1e2', '', '400.01', '500.00', 'NaN', '01', ' 12'])(
    'no new credit for %s',
    (v) => {
      expect(planRefund(done, ref(2), v, () => ref(4))).toBeNull();
    },
  );
  test('split boundaries and no automatic repair', () => {
    expect(request).toMatchObject({ action: 'refund', receipt: null, seen: 0, ...event });
    expect(planRefund(done, ref(2), '400', () => ref(4))).toMatchObject({ amount: 40000, prior: 20000, seen: 1 });
    expect(planRefund(done, ref(1), '400', () => ref(4))).toMatchObject({ method: 'cash', amount: 40000, prior: 0 });
    expect(planRefund(done, ref(1), '10', () => event.id)).toBeNull();
    expect(planRefund(start, ref(77), '100', () => ref(4))).toBeNull();
    expect(planReconciliation(done)).toBeNull();
    expect(planReconciliation(uncertain)).toBeNull();
    expect(repair).toMatchObject({ id: event.id, receipt: 'ref_1', action: 'reconcile' });
    expect(planReconciliation(posted)).toEqual(repair);
    for (const b of [uncertain, credited, posted]) expect(planRefund(b, ref(1), '20', () => ref(4))).toBeNull();
  });
});
describe('read after disconnect', () => {
  test.each([true, false])('lost reply = %s always needs independent GET', async (lost) => {
    const io = fake();
    io.send.mockImplementationOnce(async () => {
      io.update(done);
      if (lost) throw Error('offline');
      return undefined;
    });
    expect((await syncRefund(ctx, io, request)).verified).toBe(true);
    expect(io.read).toHaveBeenCalledTimes(2);
    expect(io.send).toHaveBeenCalledTimes(1);
    expect(io.marker()).toBeNull();
  });
  test('lost write response and lost read after commit retain marker until verified on remount', async () => {
    const io = fake();
    io.send.mockImplementationOnce(async () => {
      io.update(done);
      io.read.mockRejectedValueOnce(Error('404'));
      throw Error('dropped');
    });
    await expect(syncRefund(ctx, io, request)).rejects.toThrow();
    expect(io.marker()).toBeTruthy();
    await expect(syncRefund(ctx, io, request)).rejects.toThrow();
    io.update({ ...done, history: [{ ...done.history[0], id: ref(9) }] });
    await expect(syncRefund(ctx, io)).rejects.toThrow();
    expect(io.marker()).toBeTruthy();
    io.update(done);
    expect((await syncRefund(ctx, io)).verified).toBe(true);
    expect(io.send).toHaveBeenCalledTimes(1);
    expect(io.marker()).toBeNull();
  });
  test.each([uncertain, credited, posted])('pending evidence locks payment after reload', async (snapshot) => {
    const io = fake();
    io.send.mockImplementationOnce(async () => {
      io.update(snapshot);
      throw Error('dropped');
    });
    const result = await syncRefund(ctx, io, request);
    expect(result.verified).toBe(false);
    expect((await syncRefund(ctx, io)).verified).toBe(false);
    await expect(syncRefund(ctx, io, request)).rejects.toThrow();
    expect(io.send).toHaveBeenCalledTimes(1);
    if (snapshot !== uncertain) {
      const result = await syncRefund(ctx, io, repair);
      expect(result.verified).toBe(true);
      expect(io.send.mock.calls.map(([x]) => x.action)).toEqual(['refund', 'reconcile']);
      expect(io.marker()).toBeNull();
    } else await expect(syncRefund(ctx, io, repair)).rejects.toThrow();
  });
  test('unknown server result and no matching server evidence cannot clear stored marker', async () => {
    const io = fake();
    io.send.mockResolvedValueOnce({ confirmed: true });
    await expect(syncRefund(ctx, io, request)).rejects.toThrow();
    await expect(syncRefund(ctx, io)).rejects.toThrow();
    expect(io.marker()).toBeTruthy();
    expect(io.send).toHaveBeenCalledTimes(1);
  });
  test.each([
    { clerk: 'other' },
    { location: 'other' },
    { customer: 'other' },
    { payment: 'other' },
    { sale: 'order_9' },
    { shift: ref(4) },
    { returned: 'ret_2' },
    { method: 'cash' },
    { amount: 60001 },
    { amount: 1.5 },
    { confirm: false },
    { prior: 5 },
    { part: ref(4) },
    { receipt: 'other' },
    { seen: 1 },
    { action: 'reconcile' },
  ])('rejects stale or inconsistent intent %#', async (patch) => {
    const io = fake();
    await expect(syncRefund(ctx, io, { ...request, ...patch } as RefundIntent)).rejects.toThrow();
    expect(io.send).not.toHaveBeenCalled();
  });
  test('stale preview, closed journal and missing receipt cannot be reconciled', async () => {
    const io = fake();
    for (const book of [start, uncertain, done, { ...credited, pending: { ...credited.pending, refund: 'wrong' } }]) {
      io.update(book);
      await expect(syncRefund(ctx, io, repair)).rejects.toThrow();
    }
    io.update(done);
    await expect(syncRefund(ctx, io, request)).rejects.toThrow();
    expect(io.send).not.toHaveBeenCalled();
  });
  test('preflight, store and session readback fail closed', async () => {
    const io = fake();
    io.read.mockRejectedValueOnce(Error('offline'));
    await expect(syncRefund(ctx, io, request)).rejects.toThrow();
    io.storage.save.mockResolvedValueOnce(undefined);
    await expect(syncRefund(ctx, io, request)).rejects.toThrow();
    io.stillActive.mockResolvedValueOnce(false);
    await expect(syncRefund(ctx, io, request)).rejects.toThrow();
    io.storage.get.mockResolvedValueOnce('bad-json');
    await expect(syncRefund(ctx, io, request)).rejects.toThrow();
    io.stillActive.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    await expect(syncRefund(ctx, io, request)).rejects.toThrow();
    expect(io.send).not.toHaveBeenCalled();
  });
  test('concurrent confirmations cannot both write and a late reply does not replace the server state', async () => {
    const io = fake();
    let deliver!: () => void;
    const wait = new Promise<void>((resolve) => {
      deliver = resolve;
    });
    io.send.mockImplementationOnce(async () => {
      await wait;
      io.update(done);
      return { confirmed: false };
    });
    const first = syncRefund(ctx, io, request);
    await expect(syncRefund(ctx, io, request)).rejects.toThrow();
    deliver();
    expect((await first).verified).toBe(true);
    expect(io.send).toHaveBeenCalledTimes(1);
  });
});
