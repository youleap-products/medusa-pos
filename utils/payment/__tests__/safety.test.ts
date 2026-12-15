import { providerKey, confirmRemoval, createCashTenderRecorder, finishCheckoutReceiptPrint, recordPayments, needsReview } from '../safety';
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
test('a double tap opens the cash drawer and records cash once', async () => {
  const recordCashTender = createCashTenderRecorder<readonly number[]>();
  const snapshot: number[] = [];
  let release!: () => void;
  const waitForDrawer = new Promise<void>(resolve => { release = resolve; });
  const openDrawer = jest.fn(() => waitForDrawer);
  const record = jest.fn();

  const firstTap = recordCashTender(snapshot, openDrawer, record);
  await recordCashTender(snapshot, openDrawer, record);
  expect(openDrawer).toHaveBeenCalledTimes(1);
  expect(record).not.toHaveBeenCalled();
  release();
  await firstTap;
  await recordCashTender(snapshot, openDrawer, record);
  expect(openDrawer).toHaveBeenCalledTimes(1);
  expect(record).toHaveBeenCalledTimes(1);
});
test('accepts another partial cash tender once the list contains the first', async () => {
  const recordCashTender = createCashTenderRecorder<readonly number[]>();
  const openDrawer = jest.fn().mockResolvedValue(undefined);
  const record = jest.fn();

  await recordCashTender([], openDrawer, record);
  await recordCashTender([450], openDrawer, record);

  expect(openDrawer).toHaveBeenCalledTimes(2);
  expect(record).toHaveBeenCalledTimes(2);
});
test('does not record cash when the drawer rejects and allows retry after a check', async () => {
  const recordCashTender = createCashTenderRecorder<readonly number[]>();
  const snapshot: number[] = [];
  const openDrawer = jest.fn().mockRejectedValueOnce(new Error('Drawer unavailable')).mockResolvedValueOnce(undefined);
  const record = jest.fn();

  await expect(recordCashTender(snapshot, openDrawer, record)).rejects.toThrow('Drawer unavailable');
  expect(record).not.toHaveBeenCalled();
  await recordCashTender(snapshot, openDrawer, record);
  expect(record).toHaveBeenCalledTimes(1);
});
test('timeouts, malformed approvals and communications failures require review', () => {
  expect(needsReview({ success: false, errorCode: 'TIMEOUT' })).toBe(true);
  expect(needsReview({ success: false, errorCategory: 'comm' })).toBe(true);
  expect(needsReview({ success: true })).toBe(true);
  expect(needsReview({ success: false, errorCategory: 'limit' })).toBe(false);
  expect(needsReview({ success: true, uid: '1' })).toBe(false);
});
