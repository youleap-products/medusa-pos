type CompleteOrder = (orderId: string) => Promise<void>;

const reconcileMessage = 'Order completion unconfirmed. Reconcile this order before retrying. Do not charge again.';

/**
 * Coordinate one checkout instance. The server still owns crash recovery and cross-device consistency.
 */
export function createOrderCompletion() {
  let status: 'idle' | 'pending' | 'reconcile' | 'complete' = 'idle';

  return async function completeOrder(
    prepare: () => Promise<void>,
    convert: () => Promise<string | undefined>,
    complete: CompleteOrder,
  ) {
    if (status === 'reconcile') throw new Error(reconcileMessage);
    if (status === 'pending') throw new Error('Order completion is already in progress.');
    if (status === 'complete') throw new Error('This checkout has already completed.');
    status = 'pending';

    try {
      await prepare();
    } catch (error) {
      status = 'idle';
      throw error;
    }

    // A conversion or payment request can reach the server even if the client gets no confirmation.
    try {
      const orderId = await convert();
      if (!orderId?.trim()) throw new Error('Missing converted order ID.');
      await complete(orderId);
      status = 'complete';
    } catch {
      status = 'reconcile';
      throw new Error(reconcileMessage);
    }
  };
}
