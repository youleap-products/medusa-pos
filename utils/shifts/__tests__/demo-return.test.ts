import { planReturn, readReturn, returnPath, ReturnRecord, syncReturn } from '../demo-return';

const row = { id: 'a', quantity: 1 },
  other = { id: 'b', quantity: 1 };
const context = {
  sale: 'order_1',
  payment: 'pay_1',
  customer: 'customer_1',
  fulfillment: 'ful_1',
  location: 'site_1',
  clerk: 'demo',
  lines: [row, other],
  amount: 200000,
};
const key = (n: number) => '00000000-0000-4000-8000-00000000000' + n;
const fresh: ReturnRecord = {
  ...context,
  closed: false,
  shift: key(1),
  state: 'available',
  request: null,
  receipt: null,
  returned: null,
};
const opened: ReturnRecord = { ...fresh, state: 'requested', request: key(2), returned: 'return_1' };
const done: ReturnRecord = { ...opened, state: 'received', receipt: key(3) };
const first = planReturn(fresh, () => key(2))!;
const second = planReturn(opened, () => key(3))!;
const pending: ReturnRecord = { ...done, state: 'match_receive' };
function fixture(book: unknown = fresh, initial: string | null = null) {
  let marker = initial;
  let current = book;
  const io = {
    store: {
      get: jest.fn(async () => marker),
      save: jest.fn(async (v: string) => {
        marker = v;
      }),
      clearIf: jest.fn(async (v: string) => {
        if (v !== marker) throw Error('mismatch');
        marker = null;
      }),
    },
    read: jest.fn(async () => current),
    send: jest.fn(async (_: unknown) => {
      current = opened;
    }),
    current: jest.fn(async () => true),
  };
  return {
    io,
    marker: () => marker,
    set: (b: unknown) => {
      current = b;
    },
  };
}
test('a return uses the specific order route', () => {
  expect(returnPath(context.sale)).toBe('/admin/orders/order_1/pos-demo-return');
  expect(() => returnPath('not/an/id')).toThrow();
});
test.each([
  { sale: 'other' },
  { customer: 'other' },
  { payment: 'other' },
  { location: 'other' },
  { fulfillment: 'other' },
  { clerk: 'other' },
  { amount: 200001 },
  { lines: [row, row] },
  { lines: [row] },
  { lines: [{ id: 'a', quantity: 2 }] },
  { lines: [row, { ...other, id: 'c' }] },
  { lines: [row, { ...other, quantity: 0.5 }] },
  { state: 'received' },
  { state: 'review' },
  { state: 'requested' },
  { request: key(2) },
  { closed: 'false' },
  { state: 'match_receive' },
  { extra: 1 },
])('reject an incomplete or mismatched return %#', (change) =>
  expect(() => readReturn({ ...fresh, ...change }, context)).toThrow(),
);
test('line order is irrelevant', () =>
  expect(readReturn({ ...opened, lines: [other, row] }, context).state).toBe('requested'));
test('a receipt must be distinct and linked to a specific returned order', () => {
  for (const patch of [{ receipt: opened.request }, { receipt: null }, { returned: null }, { request: null }])
    expect(() => readReturn({ ...done, ...patch }, context)).toThrow();
});
test.each<ReturnRecord>([
  done,
  { ...fresh, closed: true },
  { ...opened, closed: true },
  { ...opened, state: 'review' },
])('block writes in a terminal or held state %#', (b) => expect(planReturn(b, () => key(5))).toBeNull());
test('cannot reuse a request id for a receipt', () => expect(planReturn(opened, () => key(2))).toBeNull());
test.each([
  { customer: 'other' },
  { clerk: 'other' },
  { shift: key(7) },
  { returned: 'other' },
  { closed: true },
  { request: key(6) },
  { state: 'received' },
  { lines: [row] },
])('revalidate before receipt %#', async (change) => {
  const { io } = fixture({ ...opened, ...change });
  await expect(syncReturn(context, io, second)).rejects.toThrow();
  expect(io.send).not.toHaveBeenCalled();
  expect(io.store.save).not.toHaveBeenCalled();
});
test('unknown POST is never repeated. Exact request readback is required', async () => {
  const f = fixture();
  f.io.send.mockImplementationOnce(async () => {
    throw Error('disconnected');
  });
  await expect(syncReturn(context, f.io, first)).rejects.toThrow();
  expect(f.marker()).toBeTruthy();
  await expect(syncReturn(context, f.io, first)).rejects.toThrow();
  f.set({ ...opened, request: key(4) });
  await expect(syncReturn(context, f.io)).rejects.toThrow();
  f.set(opened);
  expect((await syncReturn(context, f.io)).verified).toBe(true);
  expect(f.marker()).toBeNull();
  expect(f.io.send).toHaveBeenCalledTimes(1);
});
test('POST response is irrelevant when the exact receipt is proven', async () => {
  const f = fixture(opened);
  f.io.send.mockImplementationOnce(async () => {
    f.set(done);
    throw Error('lost');
  });
  expect((await syncReturn(context, f.io, second)).verified).toBe(true);
  expect(f.io.send).toHaveBeenCalledTimes(1);
  expect(f.marker()).toBeNull();
});
test('receipt waits for explicit reconciliation and preserves its id', async () => {
  const f = fixture(pending, JSON.stringify(second));
  const read = await syncReturn(context, f.io);
  expect(read.verified).toBe(false);
  const next = planReturn(read.book, () => key(7))!;
  expect(next.id).toBe(second.id);
  expect(next.action).toBe('match_receive');
  f.io.send.mockImplementationOnce(async () => f.set(done));
  expect((await syncReturn(context, f.io, next)).verified).toBe(true);
  expect(f.io.send).toHaveBeenCalledWith(next);
  expect(f.marker()).toBeNull();
});
test('repair of a request in a new browser never issues another request', async () => {
  const b: ReturnRecord = { ...opened, state: 'match_request' };
  const f = fixture(b);
  const command = planReturn(b, () => key(9))!;
  expect(command.action).toBe('match_request');
  expect(command.id).toBe(first.id);
  expect((await syncReturn(context, f.io, command)).verified).toBe(true);
  expect(f.io.send).toHaveBeenCalledTimes(1);
});
test.each(['corrupt', JSON.stringify({ ...first, clerk: 'other' }), JSON.stringify({ ...first, shift: key(5) })])(
  'retain unrelated marker %#',
  async (initial) => {
    const f = fixture(opened, initial);
    await expect(syncReturn(context, f.io)).rejects.toThrow();
    expect(f.marker()).toBe(initial);
  },
);
test('a user change after local persistence stops dispatch', async () => {
  const f = fixture();
  f.io.current.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(syncReturn(context, f.io, first)).rejects.toThrow();
  expect(f.io.send).not.toHaveBeenCalled();
  expect(f.marker()).toBeTruthy();
});
test('failed durable write blocks server write', async () => {
  const f = fixture();
  f.io.store.save.mockRejectedValueOnce(Error('disk'));
  await expect(syncReturn(context, f.io, first)).rejects.toThrow();
  expect(f.io.send).not.toHaveBeenCalled();
});
test('parallel confirmations from one runtime send once', async () => {
  const f = fixture();
  const running = syncReturn(context, f.io, first);
  await expect(syncReturn(context, f.io, first)).rejects.toThrow();
  expect((await running).verified).toBe(true);
  expect(f.io.send).toHaveBeenCalledTimes(1);
});
