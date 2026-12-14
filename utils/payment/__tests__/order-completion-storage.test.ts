import { orderCompletionStorage } from '../../storage';
import { kv } from '../../storage/kv';

jest.mock('../../storage/kv', () => ({
  kv: { get: jest.fn(), set: jest.fn(), delete: jest.fn() },
}));

const get = jest.mocked(kv.get);
const set = jest.mocked(kv.set);
const remove = jest.mocked(kv.delete);

beforeEach(() => {
  const values = new Map<string, string>();
  get.mockImplementation(async (key) => values.get(key) ?? null);
  set.mockImplementation(async (key, value) => { values.set(key, value); });
  remove.mockImplementation(async (key) => { values.delete(key); });
});

test('reads a pending reference after reopening the same draft and keeps other drafts independent', async () => {
  const original = orderCompletionStorage('draft_one');
  await original.markPending();
  await original.recordOrderId('order_one');

  const reopened = orderCompletionStorage('draft_one');
  await expect(reopened.read()).resolves.toEqual({ orderId: 'order_one' });
  await expect(reopened.isPending()).resolves.toBe(true);
  await expect(orderCompletionStorage('draft_two').read()).resolves.toBeNull();
  await reopened.clear();
  await expect(original.read()).resolves.toBeNull();
});

test.each(['pending', 'unknown-old-value', 'order:   ', 'tenders-posted:   '])('keeps a pending guard with no known order for %p', async (value) => {
  get.mockResolvedValue(value);
  const recovery = orderCompletionStorage('draft_one');
  await expect(recovery.read()).resolves.toEqual({});
  await expect(recovery.isPending()).resolves.toBe(true);
});

test('rediscovers acknowledged tender posting without clearing the recovery guard', async () => {
  const recovery = orderCompletionStorage('draft_one');
  await recovery.markPending();
  await recovery.recordOrderId('order_one');
  await recovery.recordTenderPosting('order_one');

  const reopened = orderCompletionStorage('draft_one');
  await expect(reopened.read()).resolves.toEqual({ orderId: 'order_one', tendersPosted: true });
  await expect(reopened.isPending()).resolves.toBe(true);
});

test('requires read-back of the converted order reference before recording payment', async () => {
  const recovery = orderCompletionStorage('draft_one');
  await recovery.markPending();
  set.mockResolvedValue(undefined);

  await expect(recovery.recordOrderId('order_one')).rejects.toThrow('Could not save checkout recovery state');
  await expect(recovery.read()).resolves.toEqual({});
});
