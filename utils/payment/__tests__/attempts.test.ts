import { chargeDraftCard, OrderReconciliationRequired } from '../order-completion';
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

describe('split payment reference integrity', () => {
  test.each(['u', ' u ', 'u '])('holds repeated approval %j before tender commit', async (uid) => {
    const { guard, provider } = setup();
    const first = await guard().tender('split', [], 700, 'card');
    expect(first.success).toBe(true);
    provider.charge.mockResolvedValueOnce({ success: true, uid });
    expect(await guard().tender('split', ['u'], 300, 'card')).toMatchObject({ success: false, errorCode: 'REVIEW' });
    expect(await guard().matches('split', [{ method: 'card', amount: 700, caspit_uid: 'u' }])).toBe(false);
    for (const method of ['cash', 'card'] as const)
      await expect(guard().tender('split', ['u'], 300, method)).rejects.toThrow('Reconciliation required');
    expect(provider.charge).toHaveBeenCalledTimes(2);
  });
  test('distinct approvals survive remount', async () => {
    const { guard, provider } = setup();
    await guard().tender('split', [], 700, 'card');
    provider.charge.mockResolvedValueOnce({ success: true, uid: 'v' });
    expect((await guard().tender('split', ['u'], 300, 'card')).success).toBe(true);
    expect(
      await guard().matches('split', [
        { method: 'card', amount: 700, caspit_uid: 'u' },
        { method: 'card', amount: 300, caspit_uid: 'v' },
      ]),
    ).toBe(true);
  });
});

test('checkout retains recovery marker and commits only the first split approval', async () => {
  const { guard, provider } = setup();
  let pending = false;
  const marker = {
    markPending: async () => {
      pending = true;
    },
    clear: async () => {
      pending = false;
    },
    isPending: async () => pending,
  };
  const commit = jest.fn();
  await chargeDraftCard(marker, () => guard().tender('split', [], 750, 'card'), commit);
  expect(pending).toBe(false);
  await expect(
    chargeDraftCard(marker, () => guard().tender('split', ['u'], 250, 'card'), commit),
  ).rejects.toBeInstanceOf(OrderReconciliationRequired);
  expect(commit).toHaveBeenCalledTimes(1);
  expect(pending).toBe(true);
  expect(provider.charge).toHaveBeenCalledTimes(2);
});
test.each([{ success: 'false', uid: 'u' }, { errorCategory: 'card' }, { success: true, uid: 45 }, null])(
  'keeps malformed result %p locked after reopening',
  async (result) => {
    const { provider, guard, data } = setup();
    provider.charge.mockResolvedValueOnce(result);
    provider.getStatus.mockResolvedValue({ success: 'false', uid: 'invalid' });
    await expect(guard().tender('d', [], 120, 'card')).resolves.toMatchObject({ errorCode: 'REVIEW' });
    await expect(guard().tender('d', [], 120, 'cash')).rejects.toThrow();
    await expect(guard().tender('d', [], 120, 'card')).rejects.toThrow();
    expect(provider.charge).toHaveBeenCalledTimes(1);
    expect(JSON.parse([...data.values()][0])).toEqual([{ id: '1', amount: 120 }]);
  },
);
describe('demo journal completion', () => {
  const key = 'pos.attempts.order_1';
  const entry = { id: 'id', amount: 500, uid: 'mock-uid-4' };
  const tender = { method: 'card' as const, amount: 500, caspit_uid: entry.uid, demoRef: 'ref' };
  const part = { method: 'card' as const, amount: 500, ref: 'ref' };
  it('binds the same mock reference then releases it', async () => {
    const f = setup();
    f.data.set(key, JSON.stringify([entry]));
    await f.guard().bindDemoParts('order_1', [tender]);
    await f.guard().releaseDemoParts('order_1', [part], async () => true);
    expect(f.data.has(key)).toBe(false);
    expect(f.provider.charge).not.toHaveBeenCalled();
  });
  it.each([{ amount: 501 }, { uid: 'other' }, { demoRef: 'other' }, { uid: undefined }, { observedUid: 'extra' }])(
    'mismatched attempt %p stays',
    async (patch) => {
      const f = setup();
      const value = JSON.stringify([{ ...entry, ...patch }]);
      f.data.set(key, value);
      await expect(f.guard().bindDemoParts('order_1', [tender])).rejects.toThrow();
      await expect(f.guard().releaseDemoParts('order_1', [part], async () => true)).rejects.toThrow();
      expect(f.data.get(key)).toBe(value);
    },
  );
  it('requires a current register and stable data', async () => {
    const f = setup();
    f.data.set(key, JSON.stringify([entry]));
    await f.guard().bindDemoParts('order_1', [tender]);
    await expect(f.guard().releaseDemoParts('order_1', [part], async () => false)).rejects.toThrow();
    await expect(
      f.guard().releaseDemoParts('order_1', [part], async () => {
        f.data.set(key, 'other');
        return true;
      }),
    ).rejects.toThrow();
    expect(f.data.get(key)).toBe('other');
  });
});
