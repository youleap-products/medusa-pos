import { providerKey, confirmRemoval, recordPayments, needsReview } from '../safety';
test.each([undefined, 'mock', 'invalid', ''])('reject release configuration %p', (key) => {
  expect(() => providerKey(key, false)).toThrow();
});
test('explicit live provider and local simulation', () => {
  expect(providerKey('ashrait', false)).toBe('ashrait');
  expect(providerKey('mock', true)).toBe('mock');
});
test('no cancellation without original transaction', async () => {
  const cancel = jest.fn();
  await expect(confirmRemoval(undefined, cancel)).rejects.toThrow();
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
test('timeouts, malformed approvals and communications failures require review', () => {
  expect(needsReview({ success: false, errorCode: 'TIMEOUT' })).toBe(true);
  expect(needsReview({ success: false, errorCategory: 'comm' })).toBe(true);
  expect(needsReview({ success: true })).toBe(true);
  expect(needsReview({ success: false, errorCategory: 'limit' })).toBe(false);
  expect(needsReview({ success: true, uid: '1' })).toBe(false);
});
