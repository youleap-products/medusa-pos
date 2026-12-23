import { createCheckoutSubmitter, requireCompletedOrder } from '../order-completion';
import { providerKey, confirmRemoval, finishCheckoutReceiptPrint, submitWithCashDrawer, recordPayments, needsReview } from '../safety';
test.each([undefined, 'mock', 'invalid', ''])('reject release configuration %p', (key) => {
  expect(() => providerKey(key, false)).toThrow();
});
test('explicit live provider and local simulation', () => {
  expect(providerKey('ashrait', false)).toBe('ashrait');
  expect(providerKey('mock', true)).toBe('mock');
});
test.each([undefined, '  '])('no cancellation without original transaction %p', async (uid) => {
  const cancel = jest.fn();
  await expect(confirmRemoval(uid, cancel)).rejects.toThrow();
  expect(cancel).not.toHaveBeenCalled();
});
test('decline and timeout keep payment', async () => {
  await expect(confirmRemoval('u', async () => ({ success: false }))).rejects.toThrow();
  await expect(
    confirmRemoval('u', async () => {
      throw Error('timeout');
    }),
  ).rejects.toThrow();
});
test('confirmed cancellation uses original transaction', async () => {
  const cancel = jest.fn().mockResolvedValue({ success: true });
  await confirmRemoval('u', cancel);
  expect(cancel).toHaveBeenCalledWith('u');
});
test.each([404, 500])('posting failure %i blocks completion', async (status) => {
  const post = jest.fn().mockRejectedValue({ status });
  await expect(recordPayments(post)).rejects.toThrow('Do not charge');
  expect(post).toHaveBeenCalledTimes(1);
});
test('returns to the confirmed sale state when the receipt printer resolves', async () => {
  const print = jest.fn().mockResolvedValue(undefined);
  await expect(finishCheckoutReceiptPrint(print)).resolves.toBe('idle');
  expect(print).toHaveBeenCalledTimes(1);
});
test('reports a receipt printer failure without retrying the print', async () => {
  const print = jest.fn().mockRejectedValue(new Error('Printer disconnected'));
  await expect(finishCheckoutReceiptPrint(print)).resolves.toBe('failed');
  expect(print).toHaveBeenCalledTimes(1);
});
test('also guards a synchronous printer error after checkout completion', async () => {
  const print = jest.fn(() => { throw new Error('Printer unavailable'); });
  await expect(finishCheckoutReceiptPrint(print)).resolves.toBe('failed');
  expect(print).toHaveBeenCalledTimes(1);
});
const cash = { method: 'cash', amount: 40000 } as const;
const card = { method: 'card', amount: 60000 } as const;
const current = () => true;

test('two cash parts and repeated taps open the drawer once, only after confirmation', async () => {
  const checkout = createCheckoutSubmitter();
  const split = [cash, { ...cash, amount: 60000 }];
  const open = jest.fn().mockResolvedValue(undefined);
  let confirm!: () => void;
  const wait = new Promise<void>((resolve) => { confirm = resolve; });
  const complete = jest.fn(() => wait);
  const submit = () => checkout.submit(complete, split);
  const first = submitWithCashDrawer(submit, split, current, open);
  await expect(submitWithCashDrawer(submit, split, current, open)).resolves.toBe('skipped');
  expect(open).not.toHaveBeenCalled();
  confirm();
  await expect(first).resolves.toBe('confirmed');
  await expect(submitWithCashDrawer(submit, split, current, open)).resolves.toBe('skipped');
  expect(complete).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledTimes(1);
});

test('400 cash plus 600 card opens once, card alone or zero cash does not open', async () => {
  const open = jest.fn().mockResolvedValue(undefined);
  const submit = async () => true;
  await submitWithCashDrawer(submit, [card], current, open);
  await submitWithCashDrawer(submit, [{ ...cash, amount: 0 }], current, open);
  expect(open).not.toHaveBeenCalled();
  await submitWithCashDrawer(submit, [cash, card], current, open);
  expect(open).toHaveBeenCalledTimes(1);
});

test('an unconfirmed order or a checkout that lost focus cannot open the drawer', async () => {
  const open = jest.fn();
  const checkout = createCheckoutSubmitter();
  const split = [cash, card];
  const incomplete = async () => requireCompletedOrder('order', { order: { id: 'order', status: 'pending' } });
  const submit = () => checkout.submit(incomplete, split);
  await expect(submitWithCashDrawer(submit, split, current, open)).resolves.toBe('skipped');
  await submitWithCashDrawer(async () => true, split, () => false, open);
  expect(open).not.toHaveBeenCalled();
});

test('drawer timeout cannot reopen a confirmed sale or retry the drawer', async () => {
  const open = jest.fn().mockRejectedValue(new Error('timeout'));
  const checkout = createCheckoutSubmitter();
  const complete = jest.fn().mockResolvedValue(undefined);
  const split = [cash, card];
  const submit = () => checkout.submit(complete, split);
  await expect(submitWithCashDrawer(submit, split, current, open)).resolves.toBe('drawer-unconfirmed');
  await expect(submitWithCashDrawer(submit, split, current, open)).resolves.toBe('skipped');
  expect(complete).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledTimes(1);
});
test('timeouts, malformed approvals and communications failures require review', () => {
  expect(needsReview({ success: false, errorCode: 'TIMEOUT' })).toBe(true);
  expect(needsReview({ success: false, errorCategory: 'comm' })).toBe(true);
  expect(needsReview({ success: true })).toBe(true);
  expect(needsReview({ success: false, errorCategory: 'limit' })).toBe(false);
  expect(needsReview({ success: true, uid: '1' })).toBe(false);
});

test.each(['false', 'true', 1, {}])('does not remove a card on nonboolean approval %p', async success => {
  await expect(confirmRemoval('u', jest.fn().mockResolvedValue({ success }))).rejects.toThrow();
});
