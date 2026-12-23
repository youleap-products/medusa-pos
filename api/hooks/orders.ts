import { useAuthenticated, useMedusaSdk } from '@/contexts/auth';
import { useSettings } from '@/contexts/settings';
import { PickupConfirmation, submitPickup, verifyPickup } from '@/utils/fulfillment/pickup';
import { settingsStorage } from '@/utils/storage';
import { showErrorToast } from '@/utils/errors';
import { reconciliationOrderStatusQuery } from '@/utils/payment/order-completion-query';
import { paymentService } from '@/utils/payment/PaymentService';
import { OriginalCharge, voidOriginalCharge } from '@/utils/payment/order-void';
import { useEffect, useRef } from 'react';
import { AdminOrderFilters, AdminOrderListResponse } from '@medusajs/types';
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
  return useQuery(
    reconciliationOrderStatusQuery(orderId, medusaUrl, user.id, (id) =>
      sdk.admin.order.retrieve(id, { fields: 'id,status,payment_status' }),
    ),
  );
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
          '+customer_id,+items.detail.*,+items.variant_id,+currency_code,+fulfillment_status,+tax_total,+discount_total,+subtotal,+total,+items.variant.options.*,+items.variant.options.option.*,+items.variant.inventory_quantity,+customer.*,+metadata,+summary,+credit_lines.*,+payment_status,+payment_collections.*,+payment_collections.payments.*,+fulfillments.*,+fulfillments.items.*',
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
  confirmation: PickupConfirmation;
  confirmedLocationId: string | undefined;
};

/** Record the remaining items as fulfilled for in-store pickup. */
export const useFulfillOrder = (
  options?: Omit<UseMutationOptions<void, DefaultError, FulfillOrderInput>, 'mutationKey' | 'mutationFn'>,
) => {
  const sdk = useMedusaSdk();
  const queryClient = useQueryClient();
  const settings = useSettings();
  const { user, medusaUrl } = useAuthenticated();
  const register = useRef<{ clerk: string; server: string } | null>(null);
  useEffect(() => {
    register.current = { clerk: user.id, server: medusaUrl };
    return () => {
      register.current = null;
    };
  }, [user.id, medusaUrl]);

  return useMutation({
    mutationKey: ['orders', 'fulfill'],
    mutationFn: ({ confirmation, confirmedLocationId }: FulfillOrderInput) =>
      submitPickup({
        orderId: confirmation.id,
        confirmedLocationId,
        currentLocationId: settings.data?.stock_location?.id,
        readLocation: async () => {
          const settings = await settingsStorage.load();
          // The screen may have unmounted or changed operator during the request.
          if (register.current?.clerk !== confirmation.clerk || register.current.server !== confirmation.server) {
            throw new Error('Register changed. Check the order before pickup.');
          }
          return settings.stock_location_id;
        },
        prepare: async () => {
          // Recheck the lines the cashier saw when opening the confirmation.
          const { order } = await sdk.admin.order.retrieve(confirmation.id, {
            fields: '+customer_id,+currency_code,+payment_status,+items.*,+items.detail.*,+metadata',
          });
          const { items, acknowledge } = verifyPickup(confirmation, order, user.id, medusaUrl);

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
    networkMode: 'always',
    onSuccess: async (data, variables, context) => {
      await queryClient.invalidateQueries({ queryKey: ['orders', 'order', variables.confirmation.id] });
      await queryClient.invalidateQueries({ queryKey: ['orders'] });
      return options?.onSuccess?.(data, variables, context);
    },
    onError: (error, variables, context) => {
      showErrorToast(error);
      return options?.onError?.(error, variables, context);
    },
  });
};
