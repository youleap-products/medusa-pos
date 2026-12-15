import type { PaymentProviderKey, PaymentResult } from './types';

export function providerKey(key: string | undefined, dev: boolean): PaymentProviderKey {
  if (key === 'ashrait') return key;
  if (dev && (key === 'mock' || !key)) return 'mock';
  throw new Error('Card payments unavailable. Configure a live payment provider.');
}

export async function confirmRemoval(uid: string | undefined, cancel: (id: string) => Promise<PaymentResult>) {
  if (!uid?.trim()) throw new Error('Missing transaction ID');
  const result = await cancel(uid);
  if (!result.success) throw new Error('Void not confirmed');
}

export async function recordPayments(post: () => Promise<unknown>) {
  try {
    await post();
  } catch {
    throw new Error('Payment posting unconfirmed. Reconcile this order before retrying. Do not charge again.');
  }
}

export async function finishCheckoutReceiptPrint(print: () => Promise<void>): Promise<'idle' | 'failed'> {
  try {
    await print();
    return 'idle';
  } catch {
    return 'failed';
  }
}

export function createCashTenderRecorder<TenderSnapshot extends object>() {
  let pending = false;
  const recordedSnapshots = new WeakSet<TenderSnapshot>();

  return async function recordCashTender(
    snapshot: TenderSnapshot,
    openDrawer: () => Promise<void>,
    record: () => void,
  ): Promise<void> {
    if (pending || recordedSnapshots.has(snapshot)) return;
    pending = true;

    try {
      await openDrawer();
      record();
      // A queued tap can still see the old list until React renders the added tender.
      recordedSnapshots.add(snapshot);
    } finally {
      pending = false;
    }
  };
}

// View-local interlock only. POS-01 still requires a durable server attempt ledger.
export function needsReview(result: PaymentResult) {
  if (result.success) return !result.uid?.trim();
  return !['card', 'limit'].includes(result.errorCategory ?? '');
}
