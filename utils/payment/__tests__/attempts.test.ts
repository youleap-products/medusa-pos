import { attemptGuard } from '../attempts';
function setup() {
  const data = new Map<string, string>();
  const store = {
    get: async (k: string) => data.get(k) ?? null,
    set: async (k: string, v: string) => {
      data.set(k, v);
    },
    delete: async (k: string) => {
      data.delete(k);
    },
  };
  const provider = {
    charge: jest.fn().mockResolvedValue({ success: true, uid: 'u' }),
    getStatus: jest.fn().mockResolvedValue({ success: false }),
  };
  let n = 0;
  return { data, store, provider, guard: () => attemptGuard(store, provider, () => String(++n)) };
}
test('timeout probes same id, locks cash and card after restart, stores late evidence once', async () => {
  const { data, provider, guard } = setup();
  provider.charge.mockRejectedValueOnce(Error('timeout'));
  expect((await guard().tender('d', [], 120, 'card')).success).toBe(false);
  expect(provider.charge).toHaveBeenCalledWith({ orderId: '1', amount: 120 });
  expect(provider.getStatus).toHaveBeenCalledWith('1', 120);
  provider.getStatus.mockResolvedValue({ success: true, uid: 'late', pan: 'never persist' });
  await expect(guard().tender('d', [], 120, 'cash')).rejects.toThrow();
  await expect(guard().tender('d', [], 120, 'card')).rejects.toThrow();
  expect(provider.charge).toHaveBeenCalledTimes(1);
  expect(provider.getStatus).toHaveBeenCalledTimes(2);
  expect(JSON.parse([...data.values()][0])).toEqual([{ id: '1', amount: 120, observedUid: 'late' }]);
});
test('definite decline permits a fresh id, missing prior approval prevents another charge', async () => {
  const { guard, provider } = setup();
  provider.charge.mockResolvedValueOnce({ success: false, errorCategory: 'limit' });
  await guard().tender('d', [], 10, 'card');
  await guard().tender('d', [], 10, 'card');
  expect(provider.charge).toHaveBeenLastCalledWith({ orderId: '2', amount: 10 });
  await expect(guard().tender('d', [], 10, 'card')).rejects.toThrow();
  await guard().clearedVoid('d', 'u');
  await guard().tender('d', [], 10, 'card');
  await guard().completed('d');
});
test('storage failure prevents dispatch', async () => {
  const { guard, store, provider } = setup();
  store.set = async () => {
    throw Error('offline');
  };
  await expect(guard().tender('d', [], 10, 'card')).rejects.toThrow();
  expect(provider.charge).not.toHaveBeenCalled();
});
test('concurrent entry across instances rejected', async () => {
  const { guard } = setup();
  const a = guard().tender('d', [], 10, 'card');
  await expect(guard().tender('d', [], 10, 'cash')).rejects.toThrow();
  await a;
});
