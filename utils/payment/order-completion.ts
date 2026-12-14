type CompleteOrder = (orderId: string) => Promise<void>;

type PendingCompletion = {
  isPending: () => Promise<boolean>;
  markPending: () => Promise<void>;
  recordOrderId: (orderId: string) => Promise<void>;
  clear: () => Promise<void>;
};

const reconcileMessage = 'Order completion unconfirmed. Reconcile this order before retrying. Do not charge again.';
const activeDrafts = new Set<string>();

export class OrderReconciliationRequired extends Error {
  constructor(readonly orderId?: string) {
    super(reconcileMessage);
    this.name = 'OrderReconciliationRequired';
  }
}

export function getOrderCompletionPresentation(
  isDraftOrder: boolean,
  status: 'idle' | 'pending' | 'error' | 'success',
  error: Error | null,
): 'checkout' | 'confirmed' | 'reconcile' {
  if (status === 'pending') return 'checkout';
  if (error instanceof OrderReconciliationRequired) return 'reconcile';
  if (isDraftOrder) return 'checkout';
  return status === 'success' ? 'confirmed' : 'reconcile';
}

/**
 * Coordinate checkout on this device. The server still owns tender recovery and cross-device consistency.
 */
export function createOrderCompletion(draftOrderId: string, pending: PendingCompletion) {
  let status: 'idle' | 'reconcile' | 'complete' = 'idle';

  return async function completeOrder(
    prepare: () => Promise<void>,
    convert: () => Promise<string | undefined>,
    complete: CompleteOrder,
  ) {
    if (status === 'reconcile') throw new OrderReconciliationRequired();
    if (status === 'complete') throw new Error('This checkout has already completed.');
    if (activeDrafts.has(draftOrderId)) throw new Error('Order completion is already in progress.');
    activeDrafts.add(draftOrderId);

    try {
      try {
        if (await pending.isPending()) throw new OrderReconciliationRequired();
      } catch {
        status = 'reconcile';
        throw new OrderReconciliationRequired();
      }

      await prepare();

      // A conversion or payment request can reach the server even if the client gets no confirmation.
      let orderId: string | undefined;
      try {
        await pending.markPending();
        orderId = (await convert())?.trim();
        if (!orderId) throw new Error('Missing converted order ID.');
        await pending.recordOrderId(orderId);
        await complete(orderId);
        status = 'complete';
      } catch {
        status = 'reconcile';
        throw new OrderReconciliationRequired(orderId);
      }

      // Completion is authoritative. A failed erase leaves a conservative marker
      // for the next visit, but must not turn a confirmed sale into a retry.
      await pending.clear().catch(() => {});
    } finally {
      activeDrafts.delete(draftOrderId);
    }
  };
}
