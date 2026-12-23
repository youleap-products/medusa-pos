import {
  deliveryProof,
  matchHandover,
  handoverReviewPath,
  planReturn,
  readReturn,
  returnPath,
  ReturnRecord,
  syncReturn,
} from '../demo-return';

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

describe('pre-dispatch recovery', () => {
  const waiting: ReturnRecord = { ...fresh, state: 'waiting_request', request: first.id };
  const receiving: ReturnRecord = { ...opened, state: 'waiting_receive', receipt: second.id };
  function recovery(book: ReturnRecord, tx = first, marker: string | null = JSON.stringify(tx)) {
    const f = fixture(book, marker);
    const proof = {
      sale: context.sale,
      id: tx.id,
      shift: fresh.shift,
      state: 'absent',
      command: null as typeof tx | null,
    };
    const io = {
      ...f.io,
      attempt: jest.fn(async (_id: string): Promise<unknown> => ({ ...proof })),
      stop: jest.fn(async (_body: typeof tx) => {
        proof.state = 'stopped';
        proof.command = tx;
        f.set(tx.action === 'request' ? fresh : opened);
      }),
    };
    return { ...f, io, proof };
  }
  test.each([waiting, receiving])('a held ticket can never issue another movement %#', (book) => {
    expect(planReturn(book, () => key(8))).toBeNull();
  });
  test.each([
    [fresh, first],
    [opened, second],
  ] as const)('unknown request must be explicitly stopped and proven %#', async (book, tx) => {
    const f = recovery(book, tx);
    expect((await syncReturn(context, f.io)).canStop).toEqual(tx);
    expect(f.marker()).toBeTruthy();
    expect(f.io.stop).not.toHaveBeenCalled();
    await expect(syncReturn(context, f.io, tx)).rejects.toThrow();
    expect((await syncReturn(context, f.io, { stop: tx })).stopped).toBe(true);
    expect(f.io.stop).toHaveBeenCalledWith(tx);
    expect(f.marker()).toBeNull();
    expect(f.io.send).not.toHaveBeenCalled();
  });
  test.each([
    [waiting, first],
    [receiving, second],
  ] as const)('another register sees the waiting id and can retire it once %#', async (book, tx) => {
    const f = recovery(book, tx, null);
    Object.assign(f.proof, { state: 'waiting', command: tx });
    expect((await syncReturn(context, f.io)).canStop).toEqual(tx);
    await expect(syncReturn(context, f.io, { stop: { ...tx, id: key(9) } })).rejects.toThrow();
    expect(f.io.stop).not.toHaveBeenCalled();
    expect((await syncReturn(context, f.io, { stop: tx })).stopped).toBe(true);
    await expect(syncReturn(context, f.io, { stop: tx })).rejects.toThrow();
    expect(f.io.stop).toHaveBeenCalledTimes(1);
    expect(f.io.send).not.toHaveBeenCalled();
  });
  test.each([
    { state: 'issued', command: first },
    { state: 'unknown' },
    { state: 'stopped' },
    { state: 'waiting', command: first },
    { state: 'stopped', command: { ...first, id: key(9) } },
    { state: 'stopped', command: { ...first, customer: 'other' } },
    { state: 'stopped', command: { ...first, amount: 42 } },
    { state: 'stopped', command: { ...first, request: key(8) } },
    { state: 'stopped', command: { ...first, shift: key(6) } },
    { state: 'stopped', command: { ...first, lines: [row, row] } },
    { state: 'stopped', command: { ...first, action: 'receive' } },
    { state: 'stopped', command: { ...first, confirm: false } },
    { id: key(9) },
    { shift: key(2) },
    { sale: 'other' },
    { stopped: true },
    { command: first },
    { command: undefined },
  ])('retain marker on invalid proof %#', async (patch) => {
    const f = recovery(fresh);
    Object.assign(f.proof, patch);
    await expect(syncReturn(context, f.io)).rejects.toThrow();
    await expect(syncReturn(context, f.io, { stop: first })).rejects.toThrow();
    expect(f.io.stop).not.toHaveBeenCalled();
    expect(f.marker()).toBeTruthy();
  });
  test('a lost acknowledgment and offline status never trigger automatic resubmission', async () => {
    const f = recovery(fresh);
    f.io.stop.mockImplementationOnce(async () => {
      Object.assign(f.proof, { state: 'stopped', command: first });
      f.io.attempt.mockRejectedValueOnce(Error('offline'));
      throw Error('lost');
    });
    await expect(syncReturn(context, f.io, { stop: first })).rejects.toThrow();
    expect(f.marker()).toBeTruthy();
    expect((await syncReturn(context, f.io)).stopped).toBe(true);
    expect(f.io.stop).toHaveBeenCalledTimes(1);
    expect(f.io.send).not.toHaveBeenCalled();
    expect(f.marker()).toBeNull();
  });
  test('a committed operation wins a race with stopping it', async () => {
    const f = recovery(fresh);
    f.io.stop.mockImplementationOnce(async () => {
      f.set(opened);
      throw Error('conflict');
    });
    const result = await syncReturn(context, f.io, { stop: first });
    expect(result.verified).toBe(true);
    expect(result.stopped).toBeUndefined();
    expect(f.marker()).toBeNull();
    expect(f.io.send).not.toHaveBeenCalled();
  });
  test('the returned boolean is not proof if no refusal is recorded', async () => {
    const f = recovery(fresh);
    f.io.stop.mockResolvedValueOnce(undefined);
    const result = await syncReturn(context, f.io, { stop: first });
    expect(result.stopped).toBeUndefined();
    expect(result.canStop).toEqual(first);
    expect(f.marker()).toBeTruthy();
  });
  test('changed local marker blocks stop dispatch', async () => {
    const f = recovery(fresh);
    f.io.store.get.mockResolvedValueOnce(JSON.stringify(first)).mockResolvedValueOnce(null);
    await expect(syncReturn(context, f.io, { stop: first })).rejects.toThrow();
    expect(f.io.stop).not.toHaveBeenCalled();
  });
  test('prior receipt marker cannot be used for another return', async () => {
    const f = recovery({ ...opened, returned: 'wrong' }, second);
    await expect(syncReturn(context, f.io, { stop: second })).rejects.toThrow();
    expect(f.io.stop).not.toHaveBeenCalled();
  });
  test.each([
    { ...waiting, closed: true },
    { ...receiving, closed: true },
    { ...waiting, request: null },
    { ...waiting, receipt: key(6) },
    { ...waiting, returned: 't' },
    { ...receiving, receipt: null },
    { ...receiving, returned: null },
  ])('malformed queued entry %#', (bad) => expect(() => readReturn(bad, context)).toThrow());
});

describe('Recorded delivery review', () => {
  const delivered = '2026-12-23T09:10:11.123Z';
  const recorded = { ...context, shift: key(1), delivered, state: 'recorded' as const };
  const matched = { ...recorded, state: 'matched' as const };
  test('the route is fixed to the order', () => {
    expect(handoverReviewPath(context.sale)).toEqual('/admin/orders/order_1/pos-demo-handover-review');
    expect(() => handoverReviewPath('order_1/next')).toThrow();
    expect(deliveryProof(recorded, context, delivered)).toEqual(recorded);
  });
  test.each([
    null,
    undefined,
    { ...recorded, shift: '123' },
    { ...recorded, confirm: true },
    { ...recorded, delivered: '2026-12-23' },
    { ...recorded, state: 'review' },
    { ...recorded, lines: [row, row] },
    { ...recorded, lines: [row, { ...other, quantity: 2 }] },
    { ...recorded, amount: 200001 },
    { ...recorded, lines: [] },
  ])('invalid delivery evidence %p', (raw) => {
    expect(() => deliveryProof(raw, context, delivered)).toThrow();
  });
  test.each([
    { sale: 'next' },
    { payment: 'next' },
    { customer: 'next' },
    { fulfillment: 'next' },
    { location: 'next' },
    { clerk: 'next' },
    { shift: key(2) },
    { delivered: '2026-12-23T09:10:11.124Z' },
  ])('changed context prevents submission and late acceptance %p', async (patch) => {
    const lost = { ...matched, ...patch };
    const before = fixture(lost);
    await expect(matchHandover(recorded, before.io)).rejects.toThrow();
    expect(before.io.send).not.toHaveBeenCalled();
    const after = fixture(recorded);
    after.io.send.mockImplementationOnce(async () => after.set(lost));
    await expect(matchHandover(recorded, after.io)).rejects.toThrow();
    expect(after.io.send).toHaveBeenCalledTimes(1);
  });
  test('other station matched while reading', async () => {
    const { io } = fixture(matched);
    await expect(matchHandover(recorded, io)).resolves.toBeUndefined();
    await expect(matchHandover(matched, io)).rejects.toThrow();
    expect(io.send).not.toHaveBeenCalled();
  });
  test('dropped response is resolved by an exact match only', async () => {
    const f = fixture(recorded);
    f.io.send.mockImplementationOnce(async () => {
      f.set(matched);
      throw Error('offline');
    });
    await expect(matchHandover(recorded, f.io)).resolves.toBeUndefined();
    expect(f.io.send).toHaveBeenCalledTimes(1);
    expect(f.io.send).toHaveBeenCalledWith({ ...context, shift: recorded.shift, delivered, confirm: true });
    expect(f.io.read).toHaveBeenCalledTimes(2);
  });
  test('a positive response alone is insufficient', async () => {
    const f = fixture(recorded);
    f.io.send.mockImplementationOnce(async () => undefined);
    await expect(matchHandover(recorded, f.io)).rejects.toThrow();
    expect(f.io.send).toHaveBeenCalledTimes(1);
    expect(f.io.read).toHaveBeenCalledTimes(2);
  });
  test.each([true, false])('session lost before or after sending %s', async (before) => {
    const f = fixture(recorded);
    f.io.send.mockImplementationOnce(async () => f.set(matched));
    if (!before) f.io.current.mockResolvedValueOnce(true);
    f.io.current.mockResolvedValueOnce(false);
    await expect(matchHandover(recorded, f.io)).rejects.toThrow();
    expect(f.io.send).toHaveBeenCalledTimes(before ? 0 : 1);
  });
});
