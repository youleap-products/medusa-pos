import { queryOptions } from '@tanstack/react-query';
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
