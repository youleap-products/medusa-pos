import { useAuthenticated, useMedusaSdk } from '@/contexts/auth';
import { useSettings } from '@/contexts/settings';
import { preparePickupItems, submitPickup } from '@/utils/fulfillment/pickup';
import { settingsStorage } from '@/utils/storage';
import { showErrorToast } from '@/utils/errors';
import { reconciliationOrderStatusQuery } from '@/utils/payment/order-completion-query';
import { paymentService } from '@/utils/payment/PaymentService';
import { shortenXfield } from '@/utils/payment/xfield';
import { AdminOrder, AdminOrderFilters, AdminOrderListResponse } from '@medusajs/types';
import {
  DefaultError,
  InfiniteData,
  UndefinedInitialDataInfiniteOptions,
  useMutation,
  UseMutationOptions,
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';

const PER_PAGE = 20;

export const useReconciliationOrderStatus = (orderId?: string) => {
  const sdk = useMedusaSdk();
  const { medusaUrl, user } = useAuthenticated();
  return useQuery(reconciliationOrderStatusQuery(orderId, medusaUrl, user.id, id =>
    sdk.admin.order.retrieve(id, { fields: 'id,status,payment_status' }),
  ));
};

export const useOrders = (
  query?: Omit<AdminOrderFilters, 'limit' | 'offset'>,
  limit = PER_PAGE,
  options?: Omit<
    UndefinedInitialDataInfiniteOptions<
      AdminOrderListResponse,
      unknown,
      InfiniteData<AdminOrderListResponse>,
      readonly unknown[],
      number
    >,
    'queryKey' | 'queryFn' | 'initialPageParam' | 'getNextPageParam' | 'getPreviousPageParam'
  >,
) => {
  const sdk = useMedusaSdk();

  return useInfiniteQuery({
    queryKey: ['orders', JSON.stringify(query ?? {})],
    queryFn: async ({ pageParam = 1 }) => {
      return sdk.admin.order.list({
        ...query,
        limit,
        offset: (pageParam - 1) * limit,
      });
    },
    initialPageParam: 1,
    getNextPageParam: (lastPage) => {
      const nextPage = (lastPage.offset + lastPage.limit) / limit + 1;
      return lastPage.count > lastPage.offset + lastPage.limit ? nextPage : undefined;
    },
    getPreviousPageParam: (firstPage) => {
      const prevPage = (firstPage.offset + firstPage.limit) / limit - 1;
      return prevPage >= 1 ? prevPage : undefined;
    },
    ...options,
  });
};

export const useOrder = (orderId: string) => {
  const sdk = useMedusaSdk();

  return useQuery({
    queryKey: ['orders', 'order', orderId],
    queryFn: async () => {
      return sdk.admin.order.retrieve(orderId, {
        fields:
          '+tax_total,+discount_total,+subtotal,+total,+items.variant.options.*,+items.variant.options.option.*,+items.variant.inventory_quantity,+customer.*,+metadata,+payment_status,+payment_collections.*,+payment_collections.payments.*,+fulfillments.*,+fulfillments.items.*',
      });
    },
    enabled: !!orderId,
  });
};

export type RefundOrderInput = {
  order: AdminOrder;
  /** Amount to refund in agorot. Defaults to the full paid amount. */
  amount?: number;
};

export type RefundOrderResult = {
  /** Which path was taken */
  method: 'void' | 'refund';
};

/**
 * Refunds (or voids) a completed POS order.
 *
 * Decision logic:
 * - If `order.metadata.caspit_uid` exists → **void** (same-day cancel, no card needed).
 *   Void is only valid before end-of-day Shva transmission.
 * - Otherwise → **independent refund** (cardholder taps card again on terminal).
 *
 * After the terminal approves, records the refund in Medusa via the payment SDK
 * so the order's `refunded_amount` is updated correctly.
 */
export const useRefundOrder = (
  options?: Omit<
    UseMutationOptions<RefundOrderResult, DefaultError, RefundOrderInput>,
    'mutationKey' | 'mutationFn'
  >,
) => {
  const sdk = useMedusaSdk();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ['orders', 'refund'],
    mutationFn: async ({ order, amount }: RefundOrderInput): Promise<RefundOrderResult> => {
      const refundAmount = amount ?? order.total;
      const caspitUid = order.metadata?.caspit_uid as string | undefined;

      // Use void if we have the uid and the order was paid today (same-day cancel)
      if (caspitUid) {
        const result = await paymentService.void({
          originalUid: caspitUid,
          xfield: shortenXfield(`V${order.id}`),
          amount: refundAmount,
          creditTerms: '1',
          tranType: '1',
        });

        if (!result.success) {
          throw new Error(result.errorMessage ?? `Terminal void failed (${result.errorCode})`);
        }
      } else {
        // Independent refund — cardholder taps card on terminal
        const result = await paymentService.refund({
          amount: refundAmount,
          xfield: shortenXfield(`R${order.id}`),
        });

        if (!result.success) {
          throw new Error(result.errorMessage ?? `Terminal refund failed (${result.errorCode})`);
        }
      }

      // Record the refund in Medusa so payment_status updates correctly
      const payment = order.payment_collections
        ?.flatMap((col) => col.payments ?? [])
        .find((p) => (p.captured_amount ?? 0) > 0);

      if (payment) {
        await sdk.admin.payment.refund(payment.id, { amount: refundAmount });
      }

      return { method: caspitUid ? 'void' : 'refund' };
    },
    ...options,
    onSuccess: async (data, variables, context) => {
      await queryClient.invalidateQueries({ queryKey: ['orders', 'order', variables.order.id] });
      await queryClient.invalidateQueries({ queryKey: ['orders'] });
      return options?.onSuccess?.(data, variables, context);
    },
    onError: (error, variables, context) => {
      showErrorToast(error);
      return options?.onError?.(error, variables, context);
    },
  });
};

export type FulfillOrderInput = {
  order: AdminOrder;
  confirmedLocationId: string | undefined;
};

/** Record the remaining items as fulfilled for in-store pickup. */
export const useFulfillOrder = (
  options?: Omit<
    UseMutationOptions<void, DefaultError, FulfillOrderInput>,
    'mutationKey' | 'mutationFn'
  >,
) => {
  const sdk = useMedusaSdk();
  const queryClient = useQueryClient();
  const settings = useSettings();

  return useMutation({
    mutationKey: ['orders', 'fulfill'],
    mutationFn: ({ order: cachedOrder, confirmedLocationId }: FulfillOrderInput) =>
      submitPickup({
        orderId: cachedOrder.id,
        confirmedLocationId,
        currentLocationId: settings.data?.stock_location?.id,
        readLocation: async () => (await settingsStorage.load()).stock_location_id,
        prepare: async () => {
          // Conversion changes line IDs. Always use the current order and quantities.
          const { order } = await sdk.admin.order.retrieve(cachedOrder.id, {
            fields: '+items.*,+items.detail.*,+metadata',
          });
          if (order.id !== cachedOrder.id) throw new Error('Order changed. Check the order before pickup.');
          const { items, acknowledge } = preparePickupItems(order.id, order.items ?? []);

          const shippingOptionId = order.metadata?.pos_shipping_option_id;
          return async (locationId: string) => {
            await sdk.admin.order.createFulfillment(order.id, {
              items,
              location_id: locationId,
              ...(typeof shippingOptionId === 'string' && shippingOptionId
                ? { shipping_option_id: shippingOptionId }
                : {}),
              no_notification: true,
            });
            acknowledge();
          };
        },
      }),
    ...options,
    retry: false,
    onSuccess: async (data, variables, context) => {
      await queryClient.invalidateQueries({ queryKey: ['orders', 'order', variables.order.id] });
      await queryClient.invalidateQueries({ queryKey: ['orders'] });
      return options?.onSuccess?.(data, variables, context);
    },
    onError: (error, variables, context) => {
      showErrorToast(error);
      return options?.onError?.(error, variables, context);
    },
  });
};
