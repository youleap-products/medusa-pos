import { queryOptions } from '@tanstack/react-query';
import { orderCompletionStorage } from '../storage';

export const pendingOrderCompletionQuery = (draftOrderId: string) =>
  queryOptions({
    queryKey: ['pos-order-completion', draftOrderId],
    queryFn: () => orderCompletionStorage(draftOrderId).read(),
    enabled: !!draftOrderId,
    // The device can read the recovery marker while Medusa is unreachable.
    networkMode: 'always',
    retry: false,
  });
