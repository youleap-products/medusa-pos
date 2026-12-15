import { useMedusaSdk } from '@/contexts/auth';
import { useSettings } from '@/contexts/settings';
import { showErrorToast } from '@/utils/errors';
import { paymentService } from '@/utils/payment/PaymentService';
import { OriginalCharge, voidOriginalCharge } from '@/utils/payment/order-void';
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
          '+tax_total,+discount_total,+subtotal,+total,+items.variant.options.*,+items.variant.options.option.*,+items.variant.inventory_quantity,+customer.*,+metadata,+summary,+credit_lines.*,+payment_status,+payment_collections.*,+payment_collections.payments.*,+fulfillments.*,+fulfillments.items.*',
      });
    },
    enabled: !!orderId,
  });
};

export const useVoidOrderPayment = () => {
  const sdk = useMedusaSdk();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ['orders', 'void'],
    retry: false,
    networkMode: 'always', // Never queue a terminal request for automatic replay on reconnect.
    mutationFn: async (confirmed: OriginalCharge) => {
      if (process.env.EXPO_PUBLIC_PAYMENT_PROVIDER !== 'ashrait') {
        throw new Error('The original terminal provider is unavailable.');
      }

      await voidOriginalCharge(confirmed, {
        retrieve: async (id) => {
          const { order } = await sdk.admin.order.retrieve(id, {
            fields:
              '+total,+currency_code,+summary,+metadata,+payment_status,+credit_lines.*,+payment_collections.*,+payment_collections.payments.*',
          });
          return order;
        },
        voidCharge: (request) => paymentService.void(request),
        record: async (id, amount) => {
          const { payment } = await sdk.admin.payment.refund(id, { amount });
          return payment;
        },
      });
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['orders'] }),
  });
};

export type FulfillOrderInput = {
  order: AdminOrder;
};

/**
 * Fulfills all unfulfilled items in a POS order and immediately marks them as shipped.
 *
 * POS assumption: the customer is present and takes items immediately, so
 * createFulfillment → createShipment happens in a single action with no tracking info.
 */
export const useFulfillOrder = (
  options?: Omit<UseMutationOptions<void, DefaultError, FulfillOrderInput>, 'mutationKey' | 'mutationFn'>,
) => {
  const sdk = useMedusaSdk();
  const queryClient = useQueryClient();
  const settings = useSettings();

  return useMutation({
    mutationKey: ['orders', 'fulfill'],
    mutationFn: async ({ order: cachedOrder }: FulfillOrderInput): Promise<void> => {
      // Refetch right before fulfilling — the order passed in is cached
      // TanStack state that may pre-date convertToOrder, and Medusa's line-item
      // ids on the converted order don't match the draft's. Always use
      // server-fresh ids and metadata for the payload.
      const { order } = await sdk.admin.order.retrieve(cachedOrder.id, {
        fields: '+items.*,+items.detail.*,+metadata',
      });
      const unfulfilledItems = order.items
        ?.filter((item) => item.quantity - (item.detail?.fulfilled_quantity ?? 0) > 0)
        .map((item) => ({
          id: item.id,
          quantity: item.quantity - (item.detail?.fulfilled_quantity ?? 0),
        }));

      if (!unfulfilledItems?.length) {
        throw new Error('No items left to fulfill');
      }

      const locationId = settings.data?.stock_location?.id;
      // Recover the shipping option the cashier picked at checkout. Medusa's
      // createFulfillment uses this to resolve a fulfillment provider — much
      // cleaner than pre-attaching a shipping_method to the order, and it
      // makes shipping a fulfillment-time concern (POS sales rarely ship).
      const shippingOptionId = (order.metadata as Record<string, unknown> | null | undefined)
        ?.pos_shipping_option_id as string | undefined;

      console.log('[fulfillOrder] step: createFulfillment', {
        orderId: order.id,
        locationId,
        shippingOptionId,
        items: unfulfilledItems,
      });

      try {
        await sdk.admin.order.createFulfillment(order.id, {
          items: unfulfilledItems,
          ...(locationId ? { location_id: locationId } : {}),
          ...(shippingOptionId ? { shipping_option_id: shippingOptionId } : {}),
          no_notification: true,
        });
        console.log('[fulfillOrder] createFulfillment done');
      } catch (e: any) {
        console.error(
          '[fulfillOrder] createFulfillment failed',
          e?.status,
          JSON.stringify({
            message: e?.message,
            statusText: e?.statusText,
            type: e?.type,
            response: e?.response,
          }),
        );
        throw e;
      }

      // Stop at "fulfilled". For in-store pickup the items have physically
      // changed hands, but Medusa's "delivered" status implies an actual
      // delivery flow which we don't model in POS — and for shipping cases
      // the items haven't been delivered yet. A future "Mark as Delivered"
      // action can be added explicitly for the shipping case.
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
