import type { PaymentProviderKey, PaymentResult } from './types';

export function providerKey(key: string | undefined, dev: boolean): PaymentProviderKey {
  if (key === 'ashrait') return key;
  if (dev && (key === 'mock' || !key)) return 'mock';
  throw new Error('Card payments unavailable. Configure a live payment provider.');
}

export async function confirmRemoval(uid: string | undefined, cancel: (id: string) => Promise<PaymentResult>) {
  if (!uid?.trim()) throw new Error('Missing transaction ID');
  const result = await cancel(uid);
  if (result?.success !== true) throw new Error('Void not confirmed');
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

// Only the winning submission may open the drawer, even for several cash tenders.
// A hardware error after confirmation must never cause a retry of the sale.
export async function submitWithCashDrawer(
  submit: () => Promise<boolean>,
  tenders: readonly { method: 'cash' | 'card'; amount: number }[],
  isCurrent: () => boolean,
  openDrawer: () => Promise<void>,
): Promise<'skipped' | 'confirmed' | 'drawer-unconfirmed'> {
  if (!(await submit()) || !isCurrent()) return 'skipped';
  if (tenders.some((tender) => tender.method === 'cash' && tender.amount > 0)) {
    try {
      await openDrawer();
    } catch {
      return 'drawer-unconfirmed';
    }
  }
  return 'confirmed';
}

// View-local interlock only. POS-01 still requires a durable server attempt ledger.
export function needsReview(result: PaymentResult) {
  if (result?.success === true) return typeof result.uid !== 'string' || !result.uid.trim();
  if (result?.success !== false) return true;
  return !['card', 'limit'].includes(result.errorCategory ?? '');
}
