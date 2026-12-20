import type { PaymentProviderKey, PaymentResult } from './types';

export function providerKey(key: string | undefined, dev: boolean): PaymentProviderKey {
  if (key === 'ashrait') return key;
  if (dev && (key === 'mock' || !key)) return 'mock';
  throw new Error('Card payments unavailable. Configure a live payment provider.');
}

export async function confirmRemoval(uid: string | undefined, cancel: (id: string) => Promise<PaymentResult>) {
  if (!uid) throw new Error('Missing transaction ID');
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

// View-local interlock only. POS-01 still requires a durable server attempt ledger.
export function needsReview(result: PaymentResult) {
  if (result.success) return !result.uid;
  return !['card', 'limit'].includes(result.errorCategory ?? '');
}
