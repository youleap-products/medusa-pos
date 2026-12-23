import type { AdminOrder, AdminPayment } from '@medusajs/types';
import type { PaymentResult, VoidParams } from './types';

export type OriginalCharge = {
  orderId: string;
  paymentId: string;
  collectionId: string;
  providerId: string;
  uid: string;
  amount: number; // Medusa major units
};

// An open invoice may need an account credit, never a standalone card credit.
// Require corroborating evidence on the payment. An order reference alone can be stale.
export function originalCharge(order: AdminOrder): OriginalCharge | null {
  const uid = order.metadata?.caspit_uid;
  const amount = order.total;
  const agorot = Math.round(amount * 100);
  if (
    !order.id ||
    !['pending', 'completed'].includes(order.status) ||
    order.payment_status !== 'captured' ||
    order.currency_code?.toLowerCase() !== 'ils' ||
    typeof uid !== 'string' ||
    !/^\d{23}$/.test(uid) ||
    !Number.isSafeInteger(agorot) ||
    agorot <= 0 ||
    agorot / 100 !== amount ||
    order.summary?.pending_difference !== 0 ||
    order.summary.paid_total !== amount ||
    order.summary.refunded_total !== 0 ||
    order.credit_lines?.length !== 0 ||
    order.payment_collections?.length !== 1
  )
    return null;

  const collection = order.payment_collections[0];
  if (
    !collection?.id ||
    collection.status !== 'completed' ||
    collection.currency_code?.toLowerCase() !== 'ils' ||
    collection.amount !== amount ||
    collection.captured_amount !== amount ||
    collection.refunded_amount !== 0 ||
    collection.payments?.length !== 1
  )
    return null;

  const payment = collection.payments[0];
  if (
    !payment?.id ||
    !payment.provider_id ||
    payment.canceled_at ||
    payment.currency_code?.toLowerCase() !== 'ils' ||
    payment.amount !== amount ||
    payment.captured_amount !== amount ||
    payment.refunded_amount !== 0 ||
    payment.refunds?.length ||
    payment.data?.caspit_uid !== uid
  )
    return null;

  return {
    orderId: order.id,
    paymentId: payment.id,
    collectionId: collection.id,
    providerId: payment.provider_id,
    uid,
    amount,
  };
}

type VoidActions = {
  retrieve: (id: string) => Promise<AdminOrder>;
  voidCharge: (request: VoidParams) => Promise<PaymentResult>;
  record: (id: string, amount: number) => Promise<AdminPayment>;
};

// A single app session cannot safely replay a terminal request after uncertainty.
// Cross-device and restart protection still require server-side reconciliation.
const dispatched = new Set<string>();
export const needsVoidReview = (uid: string) => dispatched.has(uid);

export async function voidOriginalCharge(confirmed: OriginalCharge, actions: VoidActions) {
  let current: OriginalCharge | null;
  try {
    current = originalCharge(await actions.retrieve(confirmed.orderId));
  } catch {
    throw new Error('Payment could not be verified. Reopen the order when connected.');
  }
  if (
    !current ||
    current.orderId !== confirmed.orderId ||
    current.paymentId !== confirmed.paymentId ||
    current.collectionId !== confirmed.collectionId ||
    current.providerId !== confirmed.providerId ||
    current.uid !== confirmed.uid ||
    current.amount !== confirmed.amount
  )
    throw new Error('Payment changed. Review the order before cancelling.');

  if (needsVoidReview(current.uid)) {
    throw new Error('Cancellation already requested. Check the terminal and payment record.');
  }
  dispatched.add(current.uid);

  let approved = false;
  try {
    const result = await actions.voidCharge({
      originalUid: current.uid,
      xfield: 'V' + current.uid.slice(-18),
      amount: Math.round(current.amount * 100),
      creditTerms: '1',
      tranType: '1',
    });
    if (result?.success !== true) throw new Error();
    approved = true;
    const payment = await actions.record(current.paymentId, current.amount);
    if (
      payment.id !== current.paymentId ||
      payment.provider_id !== current.providerId ||
      payment.currency_code?.toLowerCase() !== 'ils' ||
      payment.refunded_amount !== current.amount
    )
      throw new Error();
  } catch {
    throw new Error(
      approved
        ? 'Terminal approved cancellation. Verify the payment record before any further action.'
        : 'Cancellation unconfirmed. Check the terminal before any further action.',
    );
  }
}
