import type { AdminOrder, AdminPayment } from '@medusajs/types';
import { needsVoidReview, originalCharge, voidOriginalCharge } from '../order-void';

const orderFixture = (uid = '12345678901234567890123', amount = 112.01): AdminOrder => {
  const totals = { amount, captured_amount: amount, refunded_amount: 0, currency_code: 'ils' };
  return {
    id: 'order_a',
    status: 'completed',
    currency_code: 'ils',
    payment_status: 'captured',
    metadata: { caspit_uid: uid },
    total: amount,
    summary: { paid_total: amount, refunded_total: 0, pending_difference: 0 },
    credit_lines: [],
    payment_collections: [
      {
        ...totals,
        id: 'collection_a',
        status: 'completed',
        payments: [{ ...totals, id: 'pay_a', provider_id: 'test-provider', data: { caspit_uid: uid } }],
      },
    ],
  } as unknown as AdminOrder;
};

function effects(order: AdminOrder) {
  const payment = order.payment_collections[0]?.payments?.[0];
  return {
    retrieve: jest.fn().mockResolvedValue(order),
    voidCharge: jest.fn().mockResolvedValue({ success: true }),
    record: jest.fn().mockResolvedValue({ ...payment, refunded_amount: order.total } as AdminPayment),
  };
}

const blocked: [string, (order: AdminOrder) => void][] = [
  [
    'order UID without matching payment evidence',
    (order) => {
      order.payment_collections[0].payments![0].data = undefined;
    },
  ],
  [
    'unknown prior credit lines',
    (order) => {
      order.credit_lines = undefined;
    },
  ],
  [
    'prior credit line',
    (order) => {
      order.credit_lines = [{ amount: 5 }] as AdminOrder['credit_lines'];
    },
  ],
  [
    'invoice without collection',
    (order) => {
      order.payment_collections = [];
    },
  ],
  [
    'open account',
    (order) => {
      order.payment_status = 'not_paid';
    },
  ],
  [
    'outstanding balance',
    (order) => {
      order.summary.pending_difference = 5;
    },
  ],
  [
    'authorized only',
    (order) => {
      order.payment_status = 'authorized';
    },
  ],
  [
    'partial payment',
    (order) => {
      order.payment_status = 'partially_captured';
    },
  ],
  [
    'prior refund',
    (order) => {
      order.payment_collections[0].payments![0].refunded_amount = 10;
    },
  ],
  [
    'refunded',
    (order) => {
      order.payment_status = 'refunded';
    },
  ],
  [
    'canceled',
    (order) => {
      order.status = 'canceled';
    },
  ],
  [
    'missing original terminal reference',
    (order) => {
      order.metadata = null;
    },
  ],
  [
    'invalid reference',
    (order) => {
      order.metadata = { caspit_uid: 'unknown' };
    },
  ],
  [
    'different payment reference',
    (order) => {
      order.payment_collections[0].payments![0].data = { caspit_uid: 'another' };
    },
  ],
  [
    'currency mismatch',
    (order) => {
      order.payment_collections[0].currency_code = 'usd';
    },
  ],
  [
    'split across collections',
    (order) => {
      order.payment_collections.push(order.payment_collections[0]);
    },
  ],
  [
    'split within collection',
    (order) => {
      const payments = order.payment_collections[0].payments!;
      payments.push({ ...payments[0], id: 'pay_b' });
    },
  ],
  [
    'missing payment',
    (order) => {
      order.payment_collections[0].payments = undefined;
    },
  ],
  [
    'unconfirmed refunded amount',
    (order) => {
      order.payment_collections[0].refunded_amount = undefined;
    },
  ],
  [
    'mismatched capture',
    (order) => {
      order.payment_collections[0].payments![0].captured_amount = 50;
    },
  ],
];

it.each(blocked)('prevents terminal and ledger changes for %s', async (_, change) => {
  const order = orderFixture();
  const confirmed = originalCharge(order)!;
  change(order);
  const actions = effects(order);
  expect(originalCharge(order)).toBeNull();
  await expect(voidOriginalCharge(confirmed, actions)).rejects.toThrow('Payment changed');
  expect(actions.voidCharge).not.toHaveBeenCalled();
  expect(actions.record).not.toHaveBeenCalled();
});

it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY, 0.001, 112.005, Number.MAX_SAFE_INTEGER])(
  'rejects an invalid ILS total %p',
  (amount) => {
    expect(originalCharge(orderFixture(undefined, amount))).toBeNull();
  },
);

it('rechecks the original payment after the confirmation dialog opened', async () => {
  const order = orderFixture();
  const confirmed = originalCharge(order)!;
  order.payment_collections[0].payments![0].id = 'pay_replaced';
  const actions = effects(order);
  await expect(voidOriginalCharge(confirmed, actions)).rejects.toThrow('Payment changed');
  expect(actions.voidCharge).not.toHaveBeenCalled();
});

it('requires a fresh server read and leaves the terminal untouched on network failure', async () => {
  const order = orderFixture();
  const actions = effects(order);
  actions.retrieve.mockRejectedValue(new Error('offline'));
  await expect(voidOriginalCharge(originalCharge(order)!, actions)).rejects.toThrow('could not be verified');
  expect(actions.voidCharge).not.toHaveBeenCalled();
});

it('uses agorot on the terminal, major units in Medusa, and one dispatch for two concurrent confirmations', async () => {
  const order = orderFixture('12345678901234567890121');
  const actions = effects(order);
  const confirmed = originalCharge(order)!;
  const calls = await Promise.allSettled([
    voidOriginalCharge(confirmed, actions),
    voidOriginalCharge(confirmed, actions),
  ]);
  expect(calls.map((c) => c.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(actions.retrieve).toHaveBeenCalledWith(order.id);
  expect(actions.voidCharge).toHaveBeenCalledTimes(1);
  expect(actions.voidCharge).toHaveBeenCalledWith(
    expect.objectContaining({ amount: 11201, originalUid: confirmed.uid }),
  );
  expect(actions.record).toHaveBeenCalledTimes(1);
  expect(actions.record).toHaveBeenCalledWith('pay_a', 112.01);
});

it('does not post or allow a replay after an unconfirmed terminal operation', async () => {
  const order = orderFixture('12345678901234567890122');
  const actions = effects(order);
  actions.voidCharge.mockResolvedValue({ success: false });
  const confirmed = originalCharge(order)!;
  await expect(voidOriginalCharge(confirmed, actions)).rejects.toThrow('unconfirmed');
  expect(actions.record).not.toHaveBeenCalled();
  expect(needsVoidReview(confirmed.uid)).toBe(true);
  await expect(voidOriginalCharge(confirmed, actions)).rejects.toThrow('already requested');
  expect(actions.voidCharge).toHaveBeenCalledTimes(1);
});

it('blocks replay when payment recording failed after terminal approval', async () => {
  const order = orderFixture('12345678901234567890124');
  const actions = effects(order);
  actions.record.mockRejectedValue(new Error('offline'));
  const confirmed = originalCharge(order)!;
  await expect(voidOriginalCharge(confirmed, actions)).rejects.toThrow('Terminal approved');
  await expect(voidOriginalCharge(confirmed, actions)).rejects.toThrow('already requested');
  expect(actions.voidCharge).toHaveBeenCalledTimes(1);
  expect(actions.record).toHaveBeenCalledTimes(1);
});

it('requires the refund response to match the target and full amount', async () => {
  const order = orderFixture('12345678901234567890125');
  const actions = effects(order);
  actions.record.mockResolvedValue({ ...order.payment_collections[0].payments![0], refunded_amount: 10 });
  await expect(voidOriginalCharge(originalCharge(order)!, actions)).rejects.toThrow('Verify the payment record');
});

it('does not post or allow a replay after a malformed terminal response', async () => {
  const order = orderFixture('12345678901234567890789');
  const actions = effects(order);
  actions.voidCharge.mockResolvedValue({ success: 'false' });
  const confirmed = originalCharge(order)!;
  await expect(voidOriginalCharge(confirmed, actions)).rejects.toThrow('unconfirmed');
  expect(actions.record).not.toHaveBeenCalled();
  expect(needsVoidReview(confirmed.uid)).toBe(true);
  await expect(voidOriginalCharge(confirmed, actions)).rejects.toThrow('already requested');
  expect(actions.voidCharge).toHaveBeenCalledTimes(1);
});
