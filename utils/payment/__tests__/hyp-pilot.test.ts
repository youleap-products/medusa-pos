import type { AdminOrder } from '@medusajs/types';
import { createCheckoutSubmitter, createOrderCompletion } from '../order-completion';
import { originalCharge } from '../order-void';
import { finishCheckoutReceiptPrint, recordPayments, submitWithCashDrawer } from '../safety';
import { validateTenderTotal } from '../tender-total';

// Synthetic pilot amounts in agorot. No provider, network, hardware or live documents.
const uid = '10000000000000000000001';
const tenders = [
  { method: 'cash' as const, amount: 40000 },
  { method: 'card' as const, amount: 60000, caspit_uid: uid },
];

function lane() {
  let pending = false;
  const marker = {
    isPending: async () => pending,
    markPending: async () => { pending = true; },
    clear: async () => { pending = false; },
    recordOrderId: jest.fn(async (_id: string) => {}),
    recordTenderPosting: jest.fn(async (_id: string) => {}),
  };
  const convert = jest.fn(async () => ({ id: 'order-pilot', total: 1000, currencyCode: 'ils' }));
  const post = jest.fn(async () => {});
  const open = jest.fn(async () => {});
  function reopen() {
    const checkout = createCheckoutSubmitter();
    const complete = createOrderCompletion('draft-pilot', marker);
    const sale = () => complete(
      async () => validateTenderTotal(tenders, 1000),
      convert,
      async (order, acknowledge) => {
        validateTenderTotal(tenders, order.total);
        await recordPayments(post);
        await acknowledge();
      },
    );
    return () => submitWithCashDrawer(() => checkout.submit(sale, tenders), tenders, () => true, open);
  }
  return { convert, post, open, marker, reopen };
}

test('400 cash + 600 card: racing taps and a print failure cannot repeat a confirmed sale', async () => {
  const { reopen, open, convert, post, marker } = lane();
  const submit = reopen();
  expect((await Promise.all([submit(), submit()])).sort()).toEqual(['confirmed', 'skipped']);
  expect(await finishCheckoutReceiptPrint(async () => { throw Error('offline'); })).toBe('failed');
  expect(await submit()).toBe('skipped');
  expect(convert).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
  expect(marker.recordTenderPosting).toHaveBeenCalledWith('order-pilot');
  expect(open).toHaveBeenCalledTimes(1);
  expect(open.mock.invocationCallOrder[0]).toBeGreaterThan(marker.recordTenderPosting.mock.invocationCallOrder[0]);
});

test('unknown posting outcome survives reopening with the same store, without another dispatch', async () => {
  const { reopen, open, convert, post, marker } = lane();
  post.mockRejectedValueOnce(new Error('timeout'));
  expect(await reopen()()).toBe('skipped');
  expect(await marker.isPending()).toBe(true);
  expect(await reopen()()).toBe('skipped');
  expect(convert).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
});

test('a split sale cannot be voided as a single card payment using the order reference', () => {
  const amounts = { amount: 1000, captured_amount: 1000, refunded_amount: 0, currency_code: 'ils' };
  const order = {
    id: 'order-pilot', status: 'completed', payment_status: 'captured', total: 1000, currency_code: 'ils',
    metadata: { caspit_uid: uid }, credit_lines: [],
    summary: { pending_difference: 0, paid_total: 1000, refunded_total: 0 },
    payment_collections: [{
      ...amounts, id: 'collection', status: 'completed',
      payments: tenders.map(tender => ({
        id: tender.method, provider_id: 'test', currency_code: 'ils', amount: tender.amount / 100,
        captured_amount: tender.amount / 100, refunded_amount: 0, data: { caspit_uid: tender.caspit_uid },
      })),
    }],
  } as unknown as AdminOrder;
  validateTenderTotal(tenders, order.total);
  expect(originalCharge(order)).toBeNull();
});
