import { draftOrderStorage as store } from '../../storage';
import { kv } from '../../storage/kv';
jest.mock('../../storage/kv', () => ({ kv: { get: jest.fn(), set: jest.fn(), delete: jest.fn() } }));
beforeEach(() => {
  let current: string | null = null;
  jest.mocked(kv.get).mockImplementation(async () => current);
  jest.mocked(kv.set).mockImplementation(async (_, id) => {
    current = id;
  });
  jest.mocked(kv.delete).mockImplementation(async () => {
    current = null;
  });
});
test('competing site and handoff imports keep first draft, retry is safe', async () => {
  const results = await Promise.allSettled([
    store.setIfEmpty('site'),
    store.setIfEmpty('handoff'),
    store.setIfEmpty('site'),
  ]);
  expect(results.map((x) => x.status)).toEqual(['fulfilled', 'rejected', 'fulfilled']);
  await store.clearIfCurrent('handoff');
  expect(await store.get()).toBe('site');
  await store.clearIfCurrent('site');
  await store.setIfEmpty('handoff');
  expect(await store.get()).toBe('handoff');
});
test('missing ID, unavailable storage or failed verification cannot confirm an imported cart', async () => {
  await expect(store.setIfEmpty(' ')).rejects.toThrow();
  jest.mocked(kv.set).mockResolvedValueOnce(undefined);
  await expect(store.setIfEmpty('a')).rejects.toThrow();
  jest.mocked(kv.get).mockRejectedValueOnce(new Error('Offline'));
  await expect(store.setIfEmpty('b')).rejects.toThrow();
  expect(await store.get()).toBeNull();
});
