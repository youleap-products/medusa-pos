import { isNotFoundError } from '../errors';
import { needsReview } from './safety';
import type { PaymentResult } from './types';

type ConvertedOrder = { id: string; total?: number; currencyCode?: string };
type CompleteOrder = (order: ConvertedOrder, acknowledgeTenderPosting: () => Promise<void>) => Promise<void>;

type PendingCompletion = {
  isPending: () => Promise<boolean>;
  markPending: () => Promise<void>;
  recordOrderId: (orderId: string) => Promise<void>;
  recordTenderPosting: (orderId: string) => Promise<void>;
  clear: () => Promise<void>;
};

const reconcileMessage = 'Order completion unconfirmed. Reconcile this order before retrying. Do not charge again.';
const activeDrafts = new Set<string>();
const activeDraftEdits = new Map<string, number>();

export class OrderReconciliationRequired extends Error {
  constructor(readonly orderId?: string, readonly tendersPosted = false) {
    super(reconcileMessage);
    this.name = 'OrderReconciliationRequired';
  }
}

function lockDraftCheckout(draftOrderId: string, pendingEditMessage: string): () => void {
  if (activeDrafts.has(draftOrderId)) throw new Error('A checkout operation is already in progress.');
  if (activeDraftEdits.has(draftOrderId)) throw new Error(pendingEditMessage);
  activeDrafts.add(draftOrderId);
  return () => { activeDrafts.delete(draftOrderId); };
}

export async function applyDraftTender(
  draftOrderId: string,
  pending: Pick<PendingCompletion, 'isPending'>,
  apply: () => Promise<void>,
): Promise<void> {
  const unlock = lockDraftCheckout(draftOrderId, 'Wait for cart updates before taking payment.');
  try {
    if (await pending.isPending().catch(() => true)) throw new OrderReconciliationRequired();
    await apply();
  } finally {
    unlock();
  }
}

// Queued taps may still close over the old list after the draft lock is released.
const replacedLists = new WeakSet<readonly unknown[]>();

export function applyTenderChange(
  draftOrderId: string,
  pending: Pick<PendingCompletion, 'isPending'>,
  snapshot: readonly unknown[],
  apply: (commit: (change: () => void) => void) => Promise<void>,
): Promise<void> {
  return applyDraftTender(draftOrderId, pending, async () => {
    if (replacedLists.has(snapshot)) return;
    await apply((change) => {
      replacedLists.add(snapshot);
      change();
    });
  });
}

// Run under the checkout lock. A restart during a terminal request must preserve the marker.
async function withTerminalRecovery<T>(
  pending: Pick<PendingCompletion, 'markPending' | 'clear' | 'isPending'>,
  request: () => Promise<T>,
): Promise<T> {
  await pending.markPending();

  try {
    const result = await request();
    await pending.clear();
    if (await pending.isPending()) throw new OrderReconciliationRequired();
    return result;
  } catch {
    throw new OrderReconciliationRequired();
  }
}

export function chargeDraftCard(
  pending: Pick<PendingCompletion, 'markPending' | 'clear' | 'isPending'>,
  charge: () => Promise<PaymentResult | null>,
  addApprovedTender: (result: PaymentResult) => void,
): Promise<PaymentResult | null> {
  return withTerminalRecovery(pending, async () => {
    const result = await charge();
    if (result && needsReview(result)) throw new OrderReconciliationRequired();
    if (result?.success) addApprovedTender(result);
    return result;
  });
}

export function voidDraftCard(
  pending: Pick<PendingCompletion, 'markPending' | 'clear' | 'isPending'>,
  confirmVoid: () => Promise<void>,
  removeVoidedTender: () => void,
): Promise<void> {
  return withTerminalRecovery(pending, async () => {
    await confirmVoid();
    removeVoidedTender();
  });
}

export async function editDraftCheckout<T>(
  draftOrderId: string,
  pending: Pick<PendingCompletion, 'isPending'>,
  edit: () => Promise<T>,
): Promise<T> {
  if (activeDrafts.has(draftOrderId)) throw new Error('A checkout operation is already in progress.');
  activeDraftEdits.set(draftOrderId, (activeDraftEdits.get(draftOrderId) ?? 0) + 1);

  try {
    if (await pending.isPending().catch(() => true)) throw new OrderReconciliationRequired();
    return await edit();
  } finally {
    const remaining = (activeDraftEdits.get(draftOrderId) ?? 1) - 1;
    if (remaining > 0) activeDraftEdits.set(draftOrderId, remaining);
    else activeDraftEdits.delete(draftOrderId);
  }
}

export async function cancelDraftCheckout(
  draftOrderId: string,
  pending: Pick<PendingCompletion, 'isPending' | 'markPending'>,
  deleteDraft: () => Promise<unknown>,
  clearDraft: () => Promise<void>,
): Promise<void> {
  const unlock = lockDraftCheckout(draftOrderId, 'Wait for cart updates before canceling this cart.');

  try {
    if (await pending.isPending().catch(() => true)) throw new OrderReconciliationRequired();

    try {
      await deleteDraft();
    } catch (error) {
      if (!isNotFoundError(error)) throw error;
      // Keep the draft reachable if the server may already have converted it.
      await pending.markPending().catch(() => {});
      throw new OrderReconciliationRequired();
    }

    await clearDraft();
  } finally {
    unlock();
  }
}

export function requireDraftOrderForCompletion<Draft extends { id?: string; status?: string }>(
  draftOrderId: string,
  response: { draft_order?: Draft | null } | null | undefined,
): Draft {
  const draft = response?.draft_order;
  if (!draft || draft.id !== draftOrderId || !draft.status) throw new OrderReconciliationRequired();
  if (draft.status !== 'draft') throw new OrderReconciliationRequired(draftOrderId);
  return draft;
}

// A successful tender POST alone cannot establish that Medusa recorded the
// entire payment. A second open collection can leave the balance at zero
// even when the server reports a partial capture.
export function requirePaidOrder(
  expected: ConvertedOrder,
  order: {
    id?: string;
    status?: string;
    currency_code?: string;
    total?: number;
    payment_status?: string;
    summary?: { paid_total?: number; pending_difference?: number; refunded_total?: number } | null;
  } | null | undefined,
): void {
  if (
    !expected.id || !expected.currencyCode || typeof expected.total !== 'number' ||
    !Number.isFinite(expected.total) || expected.total < 0 ||
    order?.id !== expected.id || order.status !== 'pending' ||
    order.currency_code?.toLowerCase() !== expected.currencyCode.toLowerCase() ||
    order.total !== expected.total ||
    (expected.total > 0 && (
      order.payment_status !== 'captured' || order.summary?.paid_total !== expected.total ||
      order.summary.pending_difference !== 0 || order.summary.refunded_total !== 0
    ))
  ) throw new OrderReconciliationRequired(expected.id, true);
}

export function requireCompletedOrder(
  orderId: string,
  response: { order?: { id?: string; status?: string } } | null | undefined,
): void {
  if (response?.order?.id !== orderId || response.order.status !== 'completed') {
    throw new OrderReconciliationRequired(orderId);
  }
}

export function getOrderCompletionPresentation(
  isDraftOrder: boolean | undefined,
  status: 'idle' | 'pending' | 'error' | 'success',
  error: Error | null,
  recovery: 'checking' | 'blocked' | 'clear' = 'clear',
): 'checkout' | 'checking' | 'confirmed' | 'reconcile' {
  if (status === 'success') return isDraftOrder === false ? 'confirmed' : 'reconcile';
  if (status === 'pending' || recovery === 'checking') return 'checking';
  if (recovery === 'blocked' || error instanceof OrderReconciliationRequired || isDraftOrder === false) {
    return 'reconcile';
  }
  return 'checkout';
}

export function createCheckoutSubmitter() {
  let pending = false;
  let confirmed = false;

  return {
    blocksTenderChanges: () => pending || confirmed,
    async submit(complete: () => Promise<void>, snapshot: readonly unknown[]): Promise<boolean> {
      if (pending || confirmed || replacedLists.has(snapshot)) return false;
      pending = true;
      try {
        await complete();
        confirmed = true;
        return true;
      } catch {
        // The checkout mutation already reports the error to the cashier.
        return false;
      } finally {
        pending = false;
      }
    },
  };
}

/**
 * Coordinate checkout on this device. The server still owns tender recovery and cross-device consistency.
 */
export function createOrderCompletion(draftOrderId: string, pending: PendingCompletion) {
  let completed = false;
  let reconciliationError: OrderReconciliationRequired | undefined;

  return async function completeOrder(
    prepare: () => Promise<void>,
    convert: () => Promise<ConvertedOrder | undefined>,
    complete: CompleteOrder,
  ) {
    if (reconciliationError) throw reconciliationError;
    if (completed) throw new Error('This checkout has already completed.');
    const unlock = lockDraftCheckout(draftOrderId, 'Wait for cart updates before completing checkout.');

    try {
      try {
        if (await pending.isPending()) throw new OrderReconciliationRequired();
      } catch {
        reconciliationError = new OrderReconciliationRequired();
        throw reconciliationError;
      }

      try {
        await prepare();
      } catch (error) {
        // A missing draft may already have become an order on another device.
        if (isNotFoundError(error)) error = new OrderReconciliationRequired();
        if (!(error instanceof OrderReconciliationRequired)) throw error;

        // Keep subsequent visits in reconciliation even if the next read is stale.
        reconciliationError = error;
        await pending.markPending().catch(() => {});
        if (error.orderId) await pending.recordOrderId(error.orderId).catch(() => {});
        throw error;
      }

      // A conversion or payment request can reach the server even if the client gets no confirmation.
      let orderId: string | undefined;
      let tendersPosted = false;
      try {
        await pending.markPending();
        const order = await convert();
        orderId = order?.id?.trim();
        if (!orderId) throw new Error('Missing converted order ID.');
        await pending.recordOrderId(orderId);
        const confirmedOrderId = orderId;
        await complete({ ...order, id: confirmedOrderId }, async () => {
          tendersPosted = true;
          // A more specific local marker cannot undo an acknowledged server write.
          // If storage fails, the existing unknown-outcome guard still protects recovery.
          await pending.recordTenderPosting(confirmedOrderId).catch(() => {});
        });
        completed = true;
      } catch {
        reconciliationError = new OrderReconciliationRequired(orderId, tendersPosted);
        throw reconciliationError;
      }

      // Completion is authoritative. A failed erase leaves a conservative marker
      // for the next visit, but must not turn a confirmed sale into a retry.
      await pending.clear().catch(() => {});
    } finally {
      unlock();
    }
  };
}
