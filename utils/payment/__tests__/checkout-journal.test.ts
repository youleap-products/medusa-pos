import { attemptGuard } from '../attempts';
import {
  applyTenderChange,
  cancelDraftCheckout,
  chargeDraftCard,
  editDraftCheckout,
  OrderReconciliationRequired,
  voidDraftCard,
} from '../order-completion';

function device() {
  const data = new Map<string, string>();
  const kv = {
    get: async (key: string) => data.get(key) ?? null,
    set: async (key: string, value: string) => { data.set(key, value); },
    delete: async (key: string) => { data.delete(key); },
  };
  const provider = {
    charge: jest.fn().mockResolvedValue({ success: true, uid: 'first' }),
    getStatus: jest.fn().mockResolvedValue({ success: false }),
  };
  let pending = false;
  const marker = {
    isPending: async () => pending,
    markPending: async () => { pending = true; },
    clear: async () => { pending = false; },
  };
  let id = 0;
  const reopen = () => attemptGuard(kv, provider, () => String(++id));
  const pay = (journal: ReturnType<typeof reopen>) =>
    applyTenderChange('draft', journal.guardMarker('draft', marker), [], async (commit) => {
      await chargeDraftCard(marker, () => journal.tender('draft', [], 100, 'card'), () => commit(() => {}));
    });
  return { provider, marker, reopen, pay };
}

test('approval survives remount before conversion and blocks fresh card, cash, edits and cart cancellation', async () => {
  const { provider, marker, reopen, pay } = device();
  await pay(reopen());
  expect(await marker.isPending()).toBe(false);
  const journal = reopen();
  const guarded = journal.guardMarker('draft', marker);
  const mutate = jest.fn();
  await expect(pay(journal)).rejects.toBeInstanceOf(OrderReconciliationRequired);
  await expect(applyTenderChange('draft', guarded, [], mutate)).rejects.toBeInstanceOf(OrderReconciliationRequired);
  await expect(editDraftCheckout('draft', guarded, mutate)).rejects.toBeInstanceOf(OrderReconciliationRequired);
  await expect(cancelDraftCheckout('draft', guarded, mutate, mutate)).rejects.toBeInstanceOf(OrderReconciliationRequired);
  expect(mutate).not.toHaveBeenCalled();
  expect(provider.charge).toHaveBeenCalledTimes(1);
});

test('an unknown terminal outcome stays locked across remount even if only the journal remains', async () => {
  const { provider, marker, reopen, pay } = device();
  provider.charge.mockRejectedValueOnce(new Error('timeout'));
  await expect(pay(reopen())).rejects.toBeInstanceOf(OrderReconciliationRequired);
  await expect(pay(reopen())).rejects.toBeInstanceOf(OrderReconciliationRequired);
  await marker.clear();
  await expect(pay(reopen())).rejects.toBeInstanceOf(OrderReconciliationRequired);
  expect(provider.charge).toHaveBeenCalledTimes(1);
});

test('the exact approved split can continue, while a changed amount or missing reference cannot', async () => {
  const { marker, reopen, pay } = device();
  const journal = reopen();
  await pay(journal);
  const card = { method: 'card', caspit_uid: 'first', amount: 100 } as const;
  expect(await journal.matches('draft', [card, { method: 'cash', amount: 20 }])).toBe(true);
  expect(await journal.matches('draft', [{ ...card, amount: 99 }])).toBe(false);
  expect(await journal.matches('draft', [{ ...card, caspit_uid: undefined }])).toBe(false);
  await applyTenderChange('draft', journal.guardMarker('draft', marker, [card]), [card], async () => {
    await voidDraftCard(marker, () => journal.clearedVoid('draft', 'first'), () => {});
  });
  expect(await journal.guardMarker('draft', marker).isPending()).toBe(false);
});

test('leaving checkout while saving the attempt cannot dispatch to hardware', async () => {
  const { provider, reopen } = device();
  const journal = reopen();
  await expect(journal.tender('draft', [], 100, 'card', () => false)).rejects.toThrow();
  expect(provider.charge).not.toHaveBeenCalled();
  expect(await journal.matches('draft', [])).toBe(true);
});
