import { createPilotPayments, createPilotStore, type PilotPaymentRequest } from '../pilotLedger';

function registers() {
  const store = createPilotStore();
  const a = createPilotPayments(store);
  const b = createPilotPayments(store);
  const restart = () => createPilotPayments(store);
  const request = (attemptId: string, overrides: Partial<PilotPaymentRequest> = {}): PilotPaymentRequest => ({
    orderId: 'sale', registerId: 'A', totalAgorot: 100000, attemptId, method: 'card', amountAgorot: 60000,
    ...overrides,
  });
  function pay() {
    a.begin(request('cash', { method: 'cash', amountAgorot: 40000 }));
    a.resolve('sale', 'cash', 'approved');
    b.begin(request('card', { registerId: 'B' }));
    return b.resolve('sale', 'card', 'approved');
  }
  return { a, b, restart, request, pay };
}

test('two simultaneous reservations dispatch only once and leave other orders independent', async () => {
  const { a, b, request } = registers();
  const sent: string[] = [];
  const results = await Promise.allSettled([a, b].map(async (lane, i) => {
    const id = 'try-' + i;
    const result = lane.begin(request(id, { registerId: 'register-' + i }));
    if (result.acquired) sent.push(id);
  }));
  expect(results.filter(r => r.status === 'fulfilled').length).toBe(1);
  expect(sent.length).toBe(1);
  expect(a.snapshot('sale').blockedBy).toBe(sent[0]);
  expect(b.begin(request('other', { orderId: 'unrelated' })).acquired).toBe(true);
});

test('uncertain charge locks both cash and card after reopen until the original attempt is resolved', () => {
  const { a, b, restart, request } = registers();
  a.begin(request('first'));
  expect(a.resolve('sale', 'first', 'unknown').paidAgorot).toBe(0);
  expect(restart().snapshot('sale').status).toBe('unknown');
  expect(() => b.begin(request('extra', { registerId: 'B', method: 'cash' }))).toThrow();
  expect(() => restart().begin(request('extra-card'))).toThrow();
  expect(() => b.resolve('sale', 'other', 'approved')).toThrow();
  expect(() => b.resolve('other', 'first', 'approved')).toThrow();
  expect(b.resolve('sale', 'first', 'approved').remainingAgorot).toBe(40000);
  expect(restart().resolve('sale', 'first', 'approved').paidAgorot).toBe(60000);
  expect(() => a.resolve('sale', 'first', 'declined')).toThrow();
});

test('declined charge releases the order without making a replay a new attempt', () => {
  const { a, b, request } = registers();
  a.begin(request('first'));
  a.resolve('sale', 'first', 'unknown');
  expect(b.resolve('sale', 'first', 'declined').remainingAgorot).toBe(100000);
  expect(a.begin(request('first')).acquired).toBe(false);
  expect(b.begin(request('next', { registerId: 'B' })).acquired).toBe(true);
  expect(a.resolve('sale', 'first', 'declined').blockedBy).toBe('next');
});

test('failed cancellation retains the original amount and cannot create another charge', () => {
  const { a, b, request, pay, restart } = registers();
  expect(pay().status).toBe('paid');
  a.begin(request('cancel', { originalId: 'card', kind: 'void' }));
  a.resolve('sale', 'cancel', 'unknown');
  expect(() => restart().begin(request('cancel-again', { originalId: 'card', kind: 'void' }))).toThrow();
  expect(() => b.begin(request('refund', { originalId: 'card', kind: 'refund' }))).toThrow();
  expect(b.resolve('sale', 'cancel', 'declined').paidAgorot).toBe(100000);
  expect(() => a.begin(request('new'))).toThrow();
});

test('confirmed cancellation releases only the original tender, exactly once', () => {
  const { a, b, request, pay } = registers();
  pay();
  const cancel = request('cancel', { originalId: 'card', kind: 'void' });
  expect(() => a.begin({ ...cancel, amountAgorot: 1000 })).toThrow();
  a.begin(cancel);
  expect(a.resolve('sale', 'cancel', 'approved').remainingAgorot).toBe(60000);
  expect(a.begin(cancel).acquired).toBe(false);
  expect(() => b.begin({ ...cancel, attemptId: 'cancel-again' })).toThrow();
  b.begin(request('replacement', { method: 'cash', registerId: 'B' }));
  expect(b.resolve('sale', 'replacement', 'approved').status).toBe('paid');
});

test('split refunds are capped per source, reconciled once and never reopen a settled sale', () => {
  const { a, b, request, pay, restart } = registers();
  pay();
  const first = request('refund-1', { kind: 'refund', originalId: 'card', amountAgorot: 20000 });
  expect(() => a.begin({ ...first, originalId: 'cash' })).toThrow();
  expect(() => a.begin({ ...first, originalId: 'missing' })).toThrow();
  a.begin(first);
  a.resolve('sale', 'refund-1', 'unknown');
  expect(() => b.begin({ ...first, attemptId: 'race', registerId: 'B' })).toThrow();
  expect(restart().resolve('sale', 'refund-1', 'approved').status).toBe('partially-refunded');
  expect(a.begin(first).acquired).toBe(false);
  expect(a.resolve('sale', 'refund-1', 'approved').refundedAgorot).toBe(20000);
  expect(() => b.begin({ ...first, attemptId: 'over', amountAgorot: 40001 })).toThrow();
  expect(() => a.begin(request('void', { kind: 'void', originalId: 'card' }))).toThrow();
  b.begin({ ...first, attemptId: 'refund-2', amountAgorot: 40000, registerId: 'B' });
  expect(b.resolve('sale', 'refund-2', 'approved').tenders[1].availableAgorot).toBe(0);
  a.begin(request('refund-3', { kind: 'refund', originalId: 'cash', method: 'cash', amountAgorot: 40000 }));
  const final = a.resolve('sale', 'refund-3', 'approved');
  expect(final.status).toBe('refunded');
  expect(final.refundedAgorot).toBe(100000);
  expect(final.remainingAgorot).toBe(0);
  expect(() => a.begin(request('recharge'))).toThrow();
});

test('invalid values, changed totals and reused attempt IDs cannot mutate the order', () => {
  const { a, b, request } = registers();
  for (const amountAgorot of [0, -1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, 100001]) {
    expect(() => a.begin(request('bad', { amountAgorot }))).toThrow();
  }
  expect(a.snapshot('sale').status).toBe('empty');
  const original = request('first');
  a.begin(original);
  original.amountAgorot = 1;
  const receipt = a.resolve('sale', 'first', 'approved');
  receipt.tenders[0].availableAgorot = 1;
  expect(b.snapshot('sale').tenders[0].availableAgorot).toBe(60000);
  expect(() => b.begin(original)).toThrow();
  expect(() => b.begin(request('first', { orderId: 'another' }))).toThrow();
  expect(() => b.begin(request('next', { totalAgorot: 200000 }))).toThrow();
  expect(() => b.begin(request('refund', { kind: 'refund', originalId: 'first' }))).toThrow();
  expect(a.snapshot('sale').status).toBe('open');
});
