import { defaultShouldDehydrateQuery, queryOptions, type Query } from '@tanstack/react-query';
import { draftOrderStorage, orderCompletionStorage } from '../storage';

export const pendingOrderCompletionQuery = (draftOrderId: string) =>
  queryOptions({
    queryKey: ['pos-order-completion', draftOrderId],
    queryFn: () => orderCompletionStorage(draftOrderId).read(),
    enabled: !!draftOrderId,
    // The device can read the recovery marker while Medusa is unreachable.
    networkMode: 'always',
    retry: false,
  });

export const currentCheckoutRecoveryQuery = queryOptions({
  queryKey: ['draft-order', 'checkout-recovery'],
  queryFn: async () => {
    const draftOrderId = await draftOrderStorage.get();
    if (!draftOrderId) return null;

    try {
      const recovery = await orderCompletionStorage(draftOrderId).read();
      return recovery ? draftOrderId : null;
    } catch {
      // The checkout screen can route this draft to reconciliation if its marker cannot be read.
      return draftOrderId;
    }
  },
  networkMode: 'always',
  retry: false,
});

const orderStatusLabels = new Map([
  ['draft', 'Draft'],
  ['pending', 'Pending'],
  ['completed', 'Completed'],
  ['requires_action', 'Requires action'],
  ['canceled', 'Canceled'],
  ['archived', 'Archived'],
]);

const paymentStatusLabels = new Map([
  ['not_paid', 'Not paid'],
  ['awaiting', 'Awaiting payment'],
  ['authorized', 'Authorized'],
  ['partially_authorized', 'Partially authorized'],
  ['captured', 'Captured'],
  ['partially_captured', 'Partially captured'],
  ['partially_refunded', 'Partially refunded'],
  ['refunded', 'Refunded'],
  ['canceled', 'Canceled'],
  ['requires_action', 'Requires action'],
]);

export const reconciliationOrderStatusQuery = (
  orderId: string | undefined,
  storeUrl: string,
  operatorId: string,
  readOrder: (id: string) => Promise<{ order?: { id?: string; status?: string; payment_status?: string } }>,
) => queryOptions({
  queryKey: ['orders', 'pos-reconciliation', storeUrl, operatorId, orderId],
  queryFn: async () => {
    if (!orderId) return null;
    const { order } = await readOrder(orderId);
    if (order?.id !== orderId) return null;

    const orderStatus = order.status ? orderStatusLabels.get(order.status) : undefined;
    const paymentStatus = order.payment_status ? paymentStatusLabels.get(order.payment_status) : undefined;
    return orderStatus || paymentStatus ? { orderStatus, paymentStatus } : null;
  },
  enabled: !!orderId,
  retry: false,
  gcTime: 0,
});

export function shouldDehydrateCheckoutQuery(query: Query): boolean {
  const [resource, purpose] = query.queryKey;
  // The terminal ID and its check belong in device storage only.
  if (resource === 'caspit-config') return false;
  if (resource === 'orders' && purpose === 'pos-reconciliation') return false;
  return defaultShouldDehydrateQuery(query);
}
