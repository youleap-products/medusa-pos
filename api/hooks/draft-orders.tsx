import { sealDemoSale } from '@/utils/payment/demo-claim';
import {
  OrderReconciliationRequired,
  cancelDraftCheckout,
  createOrderCompletion,
  editDraftCheckout,
  requireCompletedOrder,
  requirePaidOrder,
  requireDraftOrderForCompletion,
} from '@/utils/payment/order-completion';
import { pendingOrderCompletionQuery } from '@/utils/payment/order-completion-query';
import { cardJournal } from '@/utils/payment/card-journal';
import { recordPayments } from '@/utils/payment/safety';
import {
  matchesTenderCart,
  type TenderCart,
  validateTenderCurrency,
  validateTenderTotal,
} from '@/utils/payment/tender-total';
import { useAuthenticated, useMedusaSdk } from '@/contexts/auth';
import { allowDemoShifts } from '@/utils/shifts/demo-shift';
import { simulatedTerminal } from '@/utils/payment/terminal-setup';
import { useSettings } from '@/contexts/settings';
import { isFetchError, showErrorToast } from '@/utils/errors';
import {
  AdminAddDraftOrderItems,
  AdminCustomer,
  AdminDraftOrderPreviewResponse,
  AdminDraftOrderResponse,
  AdminUpdateDraftOrderItem,
} from '@medusajs/types';
import { useIsMutating, useMutation, UseMutationOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { draftOrderStorage, orderCompletionStorage } from '@/utils/storage';
import * as React from 'react';

export const DRAFT_ORDER_DEFAULT_CUSTOMER_EMAIL = 'noreply+pos-guest@agilo.com';

const useGetOrSetDefaultCustomer = () => {
  const sdk = useMedusaSdk();

  return React.useCallback(async () => {
    const existingCustomer = await sdk.admin.customer.list({
      email: DRAFT_ORDER_DEFAULT_CUSTOMER_EMAIL,
      fields: 'id',
      limit: 1,
    });

    if (existingCustomer.customers.length > 0) {
      return existingCustomer.customers[0].id;
    }

    const newCustomer = await sdk.admin.customer.create(
      {
        email: DRAFT_ORDER_DEFAULT_CUSTOMER_EMAIL,
      },
      {
        fields: 'id',
      },
    );

    return newCustomer.customer.id;
  }, [sdk]);
};

const useGetOrSetDraftOrderId = () => {
  const sdk = useMedusaSdk();
  const settings = useSettings();
  const getOrSetDefaultCustomer = useGetOrSetDefaultCustomer();

  return React.useCallback(async () => {
    const draftOrderId = await draftOrderStorage.get();

    if (draftOrderId) {
      return draftOrderId;
    }

    if (!settings.data?.region?.id) {
      throw new Error('Region ID is not set in settings');
    }

    if (!settings.data?.sales_channel?.id) {
      throw new Error('Sales Channel ID is not set in settings');
    }

    const defaultCustomerId = await getOrSetDefaultCustomer();

    const newDraftOrder = await sdk.admin.draftOrder.create({
      region_id: settings.data?.region?.id,
      sales_channel_id: settings.data?.sales_channel?.id,
      customer_id: defaultCustomerId,
    });

    await draftOrderStorage.set(newDraftOrder.draft_order.id);

    return newDraftOrder.draft_order.id;
  }, [getOrSetDefaultCustomer, sdk, settings.data?.region?.id, settings.data?.sales_channel?.id]);
};

const useGuardedDraftOrderEdit = () => {
  const getOrSetDraftOrderId = useGetOrSetDraftOrderId();

  return async <T,>(edit: (draftOrderId: string) => Promise<T>): Promise<T> => {
    const draftOrderId = await getOrSetDraftOrderId();
    return editDraftCheckout(
      draftOrderId,
      cardJournal.guardMarker(draftOrderId, orderCompletionStorage(draftOrderId)),
      () => edit(draftOrderId),
    );
  };
};

export const DRAFT_PRICE_FIELDS =
  '+customer_id,+currency_code,+tax_total,+discount_total,+subtotal,+total,+items.total,+items.tax_total,+items.discount_total,+items.variant.options.*,+items.variant.options.option.*,+items.variant.inventory_quantity,+customer.*';

export const useDraftOrderOrOrder = (draftOrderId: string) => {
  const sdk = useMedusaSdk();

  return useQuery({
    queryKey: ['draft-order', draftOrderId],
    queryFn: async () => {
      return sdk.admin.draftOrder
        .retrieve(draftOrderId, {
          fields: DRAFT_PRICE_FIELDS + ',+items.adjustments.*',
        })
        .then((res) => res.draft_order)
        .catch(async () => {
          const res = await sdk.admin.order.retrieve(draftOrderId, {
            fields: DRAFT_PRICE_FIELDS,
          });
          return res.order;
        });
    },
    enabled: !!draftOrderId,
  });
};

export const useCurrentDraftOrder = () => {
  const sdk = useMedusaSdk();

  return useQuery({
    queryKey: ['draft-order'],
    queryFn: async () => {
      const draftOrderId = await draftOrderStorage.get();

      if (!draftOrderId) {
        return null;
      }

      return sdk.admin.draftOrder.retrieve(draftOrderId, {
        fields: DRAFT_PRICE_FIELDS + ',+items.adjustments.*',
      });
    },
  });
};

export const useCancelDraftOrder = (options?: Omit<UseMutationOptions<void>, 'mutationKey' | 'mutationFn'>) => {
  const sdk = useMedusaSdk();
  const queryClient = useQueryClient();

  return useMutation({
    mutationKey: ['draft-order', 'cancel'],
    mutationFn: async () => {
      const draftOrderId = await draftOrderStorage.get();
      if (!draftOrderId) {
        throw new Error('Draft order ID not found');
      }

      await cancelDraftCheckout(
        draftOrderId,
        cardJournal.guardMarker(draftOrderId, orderCompletionStorage(draftOrderId)),
        () => sdk.admin.draftOrder.delete(draftOrderId),
        () => draftOrderStorage.clearIfCurrent(draftOrderId),
      );
    },
    ...options,
    onSettled: async (...args) => {
      if (queryClient.isMutating({ mutationKey: ['draft-order'], exact: false }) === 1) {
        await queryClient.invalidateQueries({
          queryKey: ['draft-order'],
          exact: false,
        });
      }

      return options?.onSettled?.(...args);
    },
    onError(error, variables, context) {
      showErrorToast(error);
      return options?.onError?.(error, variables, context);
    },
  });
};

export const useAddToDraftOrder = (
  options?: Omit<
    UseMutationOptions<AdminDraftOrderPreviewResponse, Error, AdminAddDraftOrderItems, unknown>,
    'mutationKey' | 'mutationFn'
  >,
) => {
  const sdk = useMedusaSdk();
  const queryClient = useQueryClient();
  const editDraftOrder = useGuardedDraftOrderEdit();

  return useMutation({
    mutationKey: ['draft-order', 'items', 'add'],
    mutationFn: (items: AdminAddDraftOrderItems) =>
      editDraftOrder(async (draftOrderId) => {
        await sdk.admin.draftOrder.beginEdit(draftOrderId);
        await sdk.admin.draftOrder.addItems(draftOrderId, items).catch(async (error) => {
          await sdk.admin.draftOrder.cancelEdit(draftOrderId);
          throw error;
        });
        return sdk.admin.draftOrder.confirmEdit(draftOrderId);
      }),
    ...options,
    onSettled: async (...args) => {
      if (queryClient.isMutating({ mutationKey: ['draft-order'], exact: false }) === 1) {
        await queryClient.invalidateQueries({
          queryKey: ['draft-order'],
          exact: false,
        });
      }

      return options?.onSettled?.(...args);
    },
    onError: (error, variables, context) => {
      if (isFetchError(error)) {
        console.error('[addItems] FetchError status:', error.status, 'message:', error.message, error);
      } else {
        console.error('[addItems] error:', error);
      }
      showErrorToast(error);
      return options?.onError?.(error, variables, context);
    },
  });
};

const updateChains = new Map<
  string,
  {
    promise: Promise<void>;
    abortController: AbortController;
  }
>();
const debounceTimeouts = new Map<string, ReturnType<typeof setTimeout>>();

class UpdateDraftOrderItemAborted extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UpdateDraftOrderItemAborted';
  }
}

export const useUpdateDraftOrderItem = (
  options?: Omit<
    UseMutationOptions<void, Error, { id: string; update: Pick<AdminUpdateDraftOrderItem, 'quantity'> }, unknown>,
    'mutationKey' | 'mutationFn'
  >,
) => {
  const sdk = useMedusaSdk();
  const queryClient = useQueryClient();
  const editDraftOrder = useGuardedDraftOrderEdit();

  return useMutation({
    mutationKey: ['draft-order', 'items', 'update'],
    mutationFn: async (item: { id: string; update: Pick<AdminUpdateDraftOrderItem, 'quantity'> }) => {
      // Clear existing timeout for this item
      if (debounceTimeouts.has(item.id)) {
        clearTimeout(debounceTimeouts.get(item.id)!);
        debounceTimeouts.delete(item.id);
      }

      // Cancel any existing update for this item
      const existingChain = updateChains.get(item.id);
      if (existingChain) {
        existingChain.abortController.abort();
      }

      // Create new abort controller for this update
      const abortController = new AbortController();

      // Create a new promise that chains after the existing one (if any)
      const previousPromise = existingChain?.promise ?? Promise.resolve();

      const updatePromise = previousPromise
        .catch(() => {
          // Ignore errors from previous updates in the chain
        })
        .then(async () => {
          // Wait for debounce period
          await new Promise<void>((debounceResolve) => {
            const timeoutId = setTimeout(() => {
              debounceTimeouts.delete(item.id);
              debounceResolve();
            }, 300);

            debounceTimeouts.set(item.id, timeoutId);

            // Handle abortion during debounce
            if (abortController.signal.aborted) {
              clearTimeout(timeoutId);
              debounceTimeouts.delete(item.id);
              throw new UpdateDraftOrderItemAborted(
                `Update for item ${item.id} with ${item.update.quantity} quantity aborted`,
              );
            }

            abortController.signal.addEventListener('abort', () => {
              clearTimeout(timeoutId);
              debounceTimeouts.delete(item.id);
              debounceResolve(); // Resolve to allow chain to continue
            });
          });

          // Check if aborted after debounce
          if (abortController.signal.aborted) {
            throw new UpdateDraftOrderItemAborted(
              `Update for item ${item.id} with ${item.update.quantity} quantity aborted`,
            );
          }

          // Perform the actual update
          await editDraftOrder(async (draftOrderId) => {
            await sdk.admin.draftOrder.beginEdit(draftOrderId);

            try {
              await sdk.admin.draftOrder.updateItem(draftOrderId, item.id, item.update);
              await sdk.admin.draftOrder.confirmEdit(draftOrderId);
            } catch (error) {
              await sdk.admin.draftOrder.cancelEdit(draftOrderId);
              throw error;
            }
          });
        })
        .catch((error) => {
          // Only reject if not aborted (aborted updates should resolve silently)
          if (!(error instanceof UpdateDraftOrderItemAborted)) {
            throw error;
          }
        })
        .finally(() => {
          // Clean up chain if this was the latest update
          const currentChain = updateChains.get(item.id);
          if (currentChain?.abortController === abortController) {
            updateChains.delete(item.id);
          }
        });

      // Store the new chain
      updateChains.set(item.id, {
        promise: updatePromise,
        abortController,
      });

      return updatePromise;
    },
    ...options,
    onMutate(variables) {
      options?.onMutate?.(variables);

      queryClient.cancelQueries({
        queryKey: ['draft-order'],
        exact: false,
      });

      const cachedDraftOrder = queryClient.getQueryData<AdminDraftOrderResponse>(['draft-order']);
      if (cachedDraftOrder) {
        const updatedDraftOrder: AdminDraftOrderResponse = {
          ...cachedDraftOrder,
          draft_order: {
            ...cachedDraftOrder.draft_order,
            items:
              variables.update.quantity === 0
                ? cachedDraftOrder.draft_order.items.filter((item) => item.id !== variables.id)
                : cachedDraftOrder.draft_order.items.map((item) =>
                    item.id === variables.id
                      ? {
                          ...item,
                          ...variables.update,
                        }
                      : item,
                  ),
          },
        };

        queryClient.setQueryData(['draft-order'], updatedDraftOrder);

        return { previousDraftOrder: cachedDraftOrder };
      }

      return { previousDraftOrder: undefined };
    },
    onError: (error, variables, context) => {
      if (context?.previousDraftOrder) {
        queryClient.setQueryData(['draft-order'], context.previousDraftOrder);
      }

      showErrorToast(error);

      return options?.onError?.(error, variables, context);
    },
    onSettled: async (...args) => {
      if (queryClient.isMutating({ mutationKey: ['draft-order'], exact: false }) === 1) {
        await queryClient.invalidateQueries({
          queryKey: ['draft-order'],
          exact: false,
        });
      }

      return options?.onSettled?.(...args);
    },
  });
};

export const useAddPromotion = (
  options?: Omit<
    UseMutationOptions<AdminDraftOrderPreviewResponse, Error, string, unknown>,
    'mutationKey' | 'mutationFn'
  >,
) => {
  const sdk = useMedusaSdk();
  const queryClient = useQueryClient();
  const editDraftOrder = useGuardedDraftOrderEdit();

  return useMutation({
    mutationKey: ['draft-order', 'promotions', 'add'],
    mutationFn: (promotionCode: string) =>
      editDraftOrder(async (draftOrderId) => {
        await sdk.admin.draftOrder.beginEdit(draftOrderId);
        await sdk.admin.draftOrder
          .addPromotions(draftOrderId, {
            promo_codes: [promotionCode],
          })
          .catch(async (error) => {
            await sdk.admin.draftOrder.cancelEdit(draftOrderId);
            throw error;
          });
        return sdk.admin.draftOrder.confirmEdit(draftOrderId);
      }),
    ...options,
    onSettled: async (...args) => {
      if (queryClient.isMutating({ mutationKey: ['draft-order'], exact: false }) === 1) {
        await queryClient.invalidateQueries({
          queryKey: ['draft-order'],
          exact: false,
        });
      }

      return options?.onSettled?.(...args);
    },
    onError(error, variables, context) {
      showErrorToast(error);
      return options?.onError?.(error, variables, context);
    },
  });
};

export const useRemovePromotion = (
  options?: Omit<
    UseMutationOptions<AdminDraftOrderPreviewResponse, Error, string, unknown>,
    'mutationKey' | 'mutationFn'
  >,
) => {
  const sdk = useMedusaSdk();
  const queryClient = useQueryClient();
  const editDraftOrder = useGuardedDraftOrderEdit();

  return useMutation({
    mutationKey: ['draft-order', 'promotions', 'remove'],
    mutationFn: (promotionCode: string) =>
      editDraftOrder(async (draftOrderId) => {
        await sdk.admin.draftOrder.beginEdit(draftOrderId);
        await sdk.admin.draftOrder
          .removePromotions(draftOrderId, {
            promo_codes: [promotionCode],
          })
          .catch(async (error) => {
            await sdk.admin.draftOrder.cancelEdit(draftOrderId);
            throw error;
          });
        return sdk.admin.draftOrder.confirmEdit(draftOrderId);
      }),
    ...options,
    onSettled: async (...args) => {
      if (queryClient.isMutating({ mutationKey: ['draft-order'], exact: false }) === 1) {
        await queryClient.invalidateQueries({
          queryKey: ['draft-order'],
          exact: false,
        });
      }

      return options?.onSettled?.(...args);
    },
    onError(error, variables, context) {
      showErrorToast(error);
      return options?.onError?.(error, variables, context);
    },
  });
};

export const useUpdateDraftOrderCustomer = (
  options?: Omit<
    UseMutationOptions<AdminDraftOrderPreviewResponse, Error, AdminCustomer | undefined, unknown>,
    'mutationKey' | 'mutationFn'
  >,
) => {
  const sdk = useMedusaSdk();
  const queryClient = useQueryClient();
  const editDraftOrder = useGuardedDraftOrderEdit();

  return useMutation({
    mutationKey: ['draft-order', 'customer', 'update'],
    mutationFn: (data) =>
      editDraftOrder(async (draftOrderId) => {
        await sdk.admin.draftOrder.beginEdit(draftOrderId);
        await sdk.admin.draftOrder
          .update(draftOrderId, { customer_id: data?.id, email: data?.email })
          .catch(async (error) => {
            await sdk.admin.draftOrder.cancelEdit(draftOrderId);
            throw error;
          });
        return sdk.admin.draftOrder.confirmEdit(draftOrderId);
      }),
    ...options,
    onMutate(data) {
      options?.onMutate?.(data);

      const cachedDraftOrder = queryClient.getQueryData<AdminDraftOrderResponse>(['draft-order']);

      if (cachedDraftOrder) {
        const updatedDraftOrder: AdminDraftOrderResponse = {
          ...cachedDraftOrder,
          draft_order: {
            ...cachedDraftOrder.draft_order,
            email: data?.email ?? null,
            customer_id: data?.id ?? null,
            customer: data,
          },
        };

        queryClient.setQueryData(['draft-order'], updatedDraftOrder);

        return { previousDraftOrder: cachedDraftOrder };
      }

      return { previousDraftOrder: undefined };
    },
    onError(error, variables, context) {
      queryClient.setQueryData(['draft-order'], context?.previousDraftOrder);
      if (queryClient.isMutating({ mutationKey: ['draft-order'], exact: false }) === 1) {
        queryClient.invalidateQueries({
          queryKey: ['draft-order'],
          exact: false,
        });
      }

      showErrorToast(error);

      return options?.onError?.(error, variables, context);
    },
    onSettled: async (...args) => {
      if (queryClient.isMutating({ mutationKey: ['draft-order'], exact: false }) === 1) {
        await queryClient.invalidateQueries({
          queryKey: ['draft-order'],
          exact: false,
        });
      }

      return options?.onSettled?.(...args);
    },
  });
};

/**
 * Checkout tender with the locally observed currency. The payment endpoint
 * receives the existing tender payload after currency has been verified.
 */
export interface CompleteDraftOrderTender {
  demoRef?: string;
  method: 'cash' | 'card';
  currencyCode: string;
  /** Amount in the order's smallest currency unit (agorot/cents). */
  amount: number;
  /** Caspit Uid for card tenders — used by the backend to record the external reference. */
  caspit_uid?: string;
  pan?: string;
  cardName?: string;
}

export type CompleteDraftOrderInput = {
  demoSession?: string;
  cart: TenderCart;
  /**
   * Tenders that settle the order. Empty array is rejected — every completion
   * must carry at least one tender (a free order would still have a single
   * zero-amount cash tender, recorded for audit).
   */
  tenders: CompleteDraftOrderTender[];
  /**
   * Shipping option to attach to the draft order before conversion. Optional —
   * when omitted, we auto-pick the first option configured for the stock
   * location. Pass it explicitly when the cashier picked a different option
   * from the checkout screen.
   */
  shippingOptionId?: string;
};

export const usePendingOrderCompletion = (draftOrderId: string) => useQuery(pendingOrderCompletionQuery(draftOrderId));

const completeDraftOrderKey = (draftOrderId: string) => ['draft-order', draftOrderId, 'complete'];

export const useIsCompletingDraftOrder = (draftOrderId: string) =>
  useIsMutating({ mutationKey: completeDraftOrderKey(draftOrderId), exact: true }) > 0;

export const useCompleteDraftOrder = (
  draftOrderId: string,
  options?: Omit<UseMutationOptions<void, Error, CompleteDraftOrderInput, unknown>, 'mutationKey' | 'mutationFn'>,
) => {
  const sdk = useMedusaSdk();
  const queryClient = useQueryClient();
  const settings = useSettings();
  const { medusaUrl } = useAuthenticated();
  const captureLab =
    process.env.EXPO_PUBLIC_POS_CAPTURE_LAB === '1' &&
    allowDemoShifts(
      simulatedTerminal,
      process.env.EXPO_PUBLIC_POS_PICKUP_LAB,
      process.env.EXPO_PUBLIC_POS_SHIFT_LAB,
      medusaUrl,
    );
  const orderCompletion = React.useMemo(
    () => createOrderCompletion(draftOrderId, orderCompletionStorage(draftOrderId)),
    [draftOrderId],
  );

  return useMutation({
    mutationKey: completeDraftOrderKey(draftOrderId),
    mutationFn: async ({ tenders, shippingOptionId, cart, demoSession }: CompleteDraftOrderInput) => {
      if (!draftOrderId) {
        throw new Error('Draft order ID is required to complete the order');
      }
      if (!tenders || tenders.length === 0) {
        throw new Error('At least one tender is required to complete the order');
      }

      await orderCompletion(
        async () => {
          if (!(await cardJournal.matches(draftOrderId, tenders))) throw new OrderReconciliationRequired();
          const draftResponse = await sdk.admin.draftOrder.retrieve(draftOrderId, {
            fields: DRAFT_PRICE_FIELDS + ',+customer.addresses.*',
          });
          const draft = requireDraftOrderForCompletion(draftOrderId, draftResponse);
          if (!matchesTenderCart(cart, draft)) {
            throw new Error('Cart changed. Check the customer, items and payments before completing the sale.');
          }
          validateTenderCurrency(tenders, draft.currency_code);
          validateTenderTotal(tenders, draft.total);

          const stockLocation = settings.data?.stock_location;
          const billingAddress =
            draft.customer?.addresses.find(
              (address) => address.is_default_billing || address.id === draft.customer?.default_billing_address_id,
            ) || draft.customer?.addresses[0];

          console.log('[completeOrder] step: update');
          const addresses = {
            billing_address: billingAddress
              ? {
                  first_name: billingAddress.first_name ?? undefined,
                  last_name: billingAddress.last_name ?? undefined,
                  company: billingAddress.company ?? undefined,
                  address_1: billingAddress.address_1 ?? undefined,
                  address_2: billingAddress.address_2 ?? undefined,
                  postal_code: billingAddress.postal_code ?? undefined,
                  city: billingAddress.city ?? undefined,
                  province: billingAddress.province ?? undefined,
                  country_code: billingAddress.country_code ?? undefined,
                  phone: billingAddress.phone ?? undefined,
                }
              : undefined,
            shipping_address: stockLocation
              ? {
                  company: stockLocation.name,
                  address_1: stockLocation.address?.address_1 ?? undefined,
                  address_2: stockLocation.address?.address_2 ?? undefined,
                  postal_code: stockLocation.address?.postal_code ?? undefined,
                  city: stockLocation.address?.city ?? undefined,
                  province: stockLocation.address?.province ?? undefined,
                  country_code: stockLocation.address?.country_code ?? undefined,
                  phone: stockLocation.address?.phone ?? undefined,
                }
              : undefined,
          };
          await sdk.admin.draftOrder.update(
            draftOrderId,
            addresses,
            undefined,
            demoSession ? { 'X-Pos-Demo-Session': demoSession } : undefined,
          );

          // The synthetic server rejects an open edit. Never cancel another lane's edit in that lab.
          if (!demoSession) {
            try {
              await sdk.admin.draftOrder.cancelEdit(draftOrderId);
              console.log('[completeOrder] cancelEdit done (had open session)');
            } catch {
              // Existing non-lab behavior. A subsequent read verifies the cart.
            }
          }

          // Updating addresses and cancelling an edit can change the amount due.
          const confirmation = await sdk.admin.draftOrder.retrieve(draftOrderId, {
            fields: DRAFT_PRICE_FIELDS,
          });
          const confirmedDraft = requireDraftOrderForCompletion(draftOrderId, confirmation);
          if (!matchesTenderCart(cart, confirmedDraft)) {
            throw new Error('Cart changed. Check the customer, items and payments before completing the sale.');
          }
          validateTenderCurrency(tenders, confirmedDraft.currency_code);
          validateTenderTotal(tenders, confirmedDraft.total);
          if (
            demoSession &&
            !(await sealDemoSale(
              (body) => sdk.client.fetch('/admin/orders/' + draftOrderId + '/pos-demo-claim', { method: 'POST', body }),
              { draft: draftOrderId, session: demoSession, location: stockLocation?.id },
              tenders,
            ))
          )
            throw new OrderReconciliationRequired();
        },
        async () => {
          const { order } = await sdk.admin.draftOrder.convertToOrder(
            draftOrderId,
            { fields: '+total,+currency_code' },
            demoSession ? { 'X-Pos-Demo-Session': demoSession } : undefined,
          );
          return order && { id: order.id, total: order.total, currencyCode: order.currency_code };
        },
        async ({ id: orderId, total, currencyCode }, acknowledgeTenderPosting) => {
          // Conversion can change the amount after the last draft check.
          validateTenderCurrency(tenders, currencyCode);
          validateTenderTotal(tenders, total);
          // In the local capture fixture a lost reply must not erase the
          // pickup selection. Bind it before the single payment request.
          if (captureLab) {
            if (!demoSession || !shippingOptionId) throw new OrderReconciliationRequired(orderId);
            await cardJournal.bindDemoParts(draftOrderId, tenders);
            await sdk.admin.order.update(orderId, { metadata: { pos_shipping_option_id: shippingOptionId } });
          }
          // Never substitute a generic paid flag for the provider ledger.
          await recordPayments(async () => {
            const ack = await sdk.client.fetch<{ confirmed?: boolean; order_id?: string }>(
              `/admin/orders/${orderId}/pos-payments`,
              {
                method: 'POST',
                body: {
                  ...(demoSession ? { session: demoSession } : {}),
                  tenders: tenders.map(({ currencyCode: _currency, ...tender }) => tender),
                },
              },
            );
            if (demoSession && (ack?.confirmed !== true || ack.order_id !== orderId))
              throw new OrderReconciliationRequired();
          });
          await acknowledgeTenderPosting();

          // Stash the cashier's chosen shipping option in order metadata so
          // `useFulfillOrder` can pass it to `createFulfillment.shipping_option_id`
          // later — this lets fulfillment resolve a provider without us having to
          // attach a shipping_method to the order itself. If the cashier skipped
          // the picker, fulfillment will rely on Medusa's defaults / fail loudly.
          if (shippingOptionId && !captureLab) {
            try {
              await sdk.admin.order.update(orderId, {
                metadata: { pos_shipping_option_id: shippingOptionId },
              });
              console.log('[completeOrder] pos_shipping_option_id saved', shippingOptionId);
            } catch (e: any) {
              console.warn('[completeOrder] failed to save pos_shipping_option_id', e?.message);
            }
          }

          const recorded = await sdk.admin.order.retrieve(orderId, {
            fields: 'id,status,total,currency_code,payment_status,summary',
          });
          requirePaidOrder({ id: orderId, total, currencyCode }, recorded?.order);
          const completion = await sdk.admin.order.complete(orderId, {});
          requireCompletedOrder(orderId, completion);
          // Journal cleanup may never turn a confirmed sale into a retry.
          await cardJournal.completed(draftOrderId).catch(() => {});
          // Keep the cart reachable while the payment outcome is uncertain.
          // Clear only this cart, since another draft may have since opened.
          try {
            await draftOrderStorage.clearIfCurrent(draftOrderId);
          } catch {
            // Local cleanup cannot change the confirmed server outcome.
          }
        },
      );
    },
    ...options,
    retry: false,
    onSettled: async (...args) => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['draft-order'], exact: false }),
        queryClient.invalidateQueries({ queryKey: pendingOrderCompletionQuery(draftOrderId).queryKey, exact: true }),
      ]);

      return options?.onSettled?.(...args);
    },
    onError(error, variables, context) {
      showErrorToast(error);
      return options?.onError?.(error, variables, context);
    },
  });
};

export const useDraftOrderPromotions = (codes: string[]) => {
  const sdk = useMedusaSdk();

  return useQuery({
    queryKey: ['promotions', ...codes],
    queryFn: async () => {
      return sdk.admin.promotion.list({
        code: codes,
        limit: codes.length,
      });
    },
    enabled: codes.length > 0,
  });
};
