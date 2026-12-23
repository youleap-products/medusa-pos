import { previewTip } from '@/utils/payment/tipPreview';
import { confirmRemoval, needsReview } from '@/utils/payment/safety';
import { Alert } from 'react-native';
import { useCustomers } from '@/api/hooks/customers';
import {
  DRAFT_ORDER_DEFAULT_CUSTOMER_EMAIL,
  useAddPromotion,
  useCompleteDraftOrder,
  useCurrentDraftOrder,
  useDraftOrderOrOrder,
  useDraftOrderPromotions,
  useRemovePromotion,
  useUpdateDraftOrderCustomer,
} from '@/api/hooks/draft-orders';
import { Form } from '@/components/form/Form';
import { FormButton } from '@/components/form/FormButton';
import { TextField } from '@/components/form/TextField';
import { ChevronDown } from '@/components/icons/chevron-down';
import { ShoppingCart } from '@/components/icons/shopping-cart';
import { Tag } from '@/components/icons/tag';
import { Trash2 } from '@/components/icons/trash-2';
import { UserRoundPlus } from '@/components/icons/user-round-plus';
import { X } from '@/components/icons/x';
import { InfoBanner } from '@/components/InfoBanner';
import { CheckoutSkeleton } from '@/components/skeletons/CheckoutSkeleton';
import { LinePrice, PriceBreakdown } from '@/components/SourcePrice';
import { SwipeableListItem } from '@/components/SwipeableListItem';
import { Button } from '@/components/ui/Button';
import { Dialog } from '@/components/ui/Dialog';
import { Layout } from '@/components/ui/Layout';
import { Text } from '@/components/ui/Text';
import { useSettings } from '@/contexts/settings';
import { paymentService } from '@/utils/payment/PaymentService';
import { sameDraftPrice } from '@/utils/payment/source-price';
import { shortenXfield } from '@/utils/payment/xfield';
import { hardwareService } from '@/utils/hardware/HardwareService';
import { formatDate } from '@/utils/date';
import { useTenders, type Tender, type TenderMethod } from '@/hooks/useTenders';
import { useShippingOptions } from '@/api/hooks/shipping-options';
import { AdminDraftOrder, AdminOrderLineItem, AdminPromotion } from '@medusajs/types';
import { FlashList, ListRenderItem } from '@shopify/flash-list';
import { useIsMutating } from '@tanstack/react-query';
import { router, useLocalSearchParams, usePathname } from 'expo-router';
import React from 'react';
import { ActivityIndicator, Image, Pressable, TextInput, TouchableOpacity, View } from 'react-native';
import * as z from 'zod/v4';

type AddTenderState = 'idle' | 'charging' | 'failed';

interface PaymentError {
  code?: string;
  message?: string;
  category?: 'card' | 'limit' | 'comm' | 'data' | 'config' | 'device' | 'user' | 'unknown';
}

// ─── Cart item (left panel) ───────────────────────────────────────────────────

const DraftOrderItem: React.FC<{
  item: AdminOrderLineItem;
  currency?: string;
  updating: boolean;
}> = ({ item, currency, updating }) => {
  const thumbnail = item.thumbnail || item.product?.thumbnail || item.product?.images?.[0]?.url;

  return (
    <View className="flex-row gap-4 bg-white py-5">
      <View className="h-20 w-20 overflow-hidden rounded-xl bg-gray-200">
        {thumbnail && <Image source={{ uri: thumbnail }} className="h-full w-full object-cover" />}
      </View>
      <View className="flex-1 flex-col gap-1">
        <Text>{item.product_title}</Text>
        {item.variant?.options && item.variant.options.length > 0 && (
          <View className="flex-row flex-wrap gap-x-2 gap-y-1">
            {item.variant.options.map((option) => (
              <View className="flex-row gap-1" key={option.id}>
                <Text className="text-xs text-gray-400">{option.option?.title || option.option_id}:</Text>
                <Text className="text-xs text-gray-400">{option.value}</Text>
              </View>
            ))}
          </View>
        )}
        <Text className="text-sm text-gray-400">× {item.quantity}</Text>
      </View>
      <LinePrice item={item} currency={currency} updating={updating} />
    </View>
  );
};

// ─── Customer badge (right panel) ────────────────────────────────────────────

const CustomerBadge: React.FC<{ customer: AdminDraftOrder['customer'] }> = ({ customer }) => {
  const updateDraftOrder = useUpdateDraftOrderCustomer();
  const defaultCustomer = useCustomers({ email: DRAFT_ORDER_DEFAULT_CUSTOMER_EMAIL }, 1);

  if (!customer || customer.email === DRAFT_ORDER_DEFAULT_CUSTOMER_EMAIL) {
    return (
      <Button
        onPress={() => router.push('/customer-lookup')}
        variant="outline"
        icon={<UserRoundPlus size={20} />}
        className="mb-3 justify-between"
      >
        Add Customer
      </Button>
    );
  }

  const customerName =
    customer.company_name || [customer.first_name, customer.last_name].filter(Boolean).join(' ') || customer.email;

  return (
    <SwipeableListItem
      rightClassName="bg-white"
      rightWidth={64}
      rightContent={
        <View className="h-full w-full flex-1 items-center justify-center p-1">
          <Pressable
            className="h-full w-full flex-1 items-center justify-center rounded-xl bg-error-500"
            onPress={() => updateDraftOrder.mutate(defaultCustomer.data?.pages[0].customers?.[0])}
          >
            <X size={20} color="white" />
          </Pressable>
        </View>
      }
    >
      <TouchableOpacity
        onPress={() => router.push({ pathname: '/customer-lookup', params: { customerId: customer.id } })}
        className="mb-3 flex-row items-center gap-3 bg-white py-2"
      >
        <View className="flex h-10 w-10 items-center justify-center rounded-xl bg-gray-100">
          <UserRoundPlus size={20} color="#888888" />
        </View>
        <View className="flex-1">
          <Text className="text-sm font-medium">{customerName}</Text>
          {customerName !== customer.email && (
            <Text className="text-xs text-gray-400">{customer.email}</Text>
          )}
        </View>
        <ChevronDown size={16} color="#888888" />
      </TouchableOpacity>
    </SwipeableListItem>
  );
};

// ─── Promotion badge + item (right panel) ────────────────────────────────────

const addPromotionFormSchema = z.object({
  promotionCode: z.string().min(1, 'Promotion code is required'),
});

interface PromotionBadgeProps {
  onAddPromotion: (code: string) => void;
  isAddingPromotion: boolean;
  disabled: boolean;
}

const PromotionBadge: React.FC<PromotionBadgeProps> = ({ onAddPromotion, isAddingPromotion, disabled }) => {
  const [isDialogOpen, setIsDialogOpen] = React.useState(false);

  return (
    <>
      <Button
        disabled={disabled}
        onPress={() => setIsDialogOpen(true)}
        variant="outline"
        icon={<Tag size={16} />}
        className="mb-3 justify-between"
      >
        Add Promotion
      </Button>
      <Dialog visible={isDialogOpen} onClose={() => setIsDialogOpen(false)} title="Add Promotion Code">
        <Form
          schema={addPromotionFormSchema}
          onSubmit={(data, form) => {
            if (disabled) return;
            onAddPromotion(data.promotionCode);
            form.reset();
            setIsDialogOpen(false);
          }}
          className="gap-4"
        >
          <TextField
            placeholder="Enter promotion code"
            name="promotionCode"
            autoComplete="off"
            autoCorrect={false}
            autoCapitalize="characters"
            enterKeyHint="send"
            autoFocus
          />
          <View className="flex-row gap-2">
            <Button variant="outline" className="flex-1" onPress={() => setIsDialogOpen(false)}>
              Cancel
            </Button>
            <FormButton className="flex-1" isPending={isAddingPromotion} disabled={disabled}>
              Apply
            </FormButton>
          </View>
        </Form>
      </Dialog>
    </>
  );
};

interface TPromotionItem extends AdminPromotion {
  discount_amount: number;
}

const PromotionItem: React.FC<{
  item: TPromotionItem;
  onRemove?: (item: TPromotionItem) => Promise<void>;
  currencyCode: string | undefined;
}> = ({ item, onRemove, currencyCode }) => {
  const isAutomatic = item.is_automatic === true;

  return (
    <SwipeableListItem
      rightClassName="bg-white"
      rightWidth={isAutomatic ? undefined : 64}
      rightContent={
        isAutomatic ? undefined : (
          <View className="h-full w-full flex-1 items-center justify-center p-1">
            <Pressable
              className="h-full w-full flex-1 items-center justify-center rounded-xl bg-error-500"
              onPress={async () => onRemove?.(item)}
            >
              <Trash2 size={20} color="white" />
            </Pressable>
          </View>
        )
      }
    >
      <View className="flex-row items-center gap-3 bg-white py-3">
        <View className="flex h-10 w-10 items-center justify-center rounded-xl bg-success-200">
          <Tag size={20} color="#469B3B" />
        </View>
        <View className="flex-1">
          <Text className="text-sm font-medium">{item.code || 'Promotion'}</Text>
          <Text className="text-xs text-gray-400">{isAutomatic ? 'Automatic' : 'Code'}</Text>
        </View>
        <Text className="font-mono text-sm text-success-500">
          {(item.discount_amount * -1).toLocaleString('en-US', {
            style: 'currency',
            currency: currencyCode,
            currencyDisplay: 'narrowSymbol',
          })}
        </Text>
      </View>
    </SwipeableListItem>
  );
};

// ─── Charging overlay (right panel takeover) ─────────────────────────────────

const ChargingOverlay: React.FC<{
  amount: string;
  onCancel: () => void;
}> = ({ amount, onCancel }) => (
  <View className="flex-1 items-center justify-center gap-6 px-6">
    <ActivityIndicator size="large" color="#282828" />
    <View className="items-center gap-2">
      <Text className="text-4xl font-bold">{amount}</Text>
      <Text className="text-lg">Waiting for payment</Text>
      <Text className="text-sm text-gray-400 text-center">Present card on terminal</Text>
    </View>
    <Button variant="outline" className="w-full" onPress={onCancel}>
      Cancel
    </Button>
  </View>
);

// ─── Failed overlay ───────────────────────────────────────────────────────────

const FailedOverlay: React.FC<{
  error: PaymentError;
  onRetry: () => void;
  onCancel: () => void;
}> = ({ error, onRetry, onCancel }) => (
  <View className="flex-1 items-center justify-center gap-6 px-6">
    <View className="h-20 w-20 items-center justify-center rounded-full bg-error-200">
      <Text className="text-4xl">✕</Text>
    </View>
    <View className="items-center gap-2">
      <Text className="text-2xl font-bold text-error-500">Payment declined</Text>
      {error.message && (
        <Text className="text-sm text-gray-400 text-center">{error.message}</Text>
      )}
      {error.code && (
        <Text className="text-xs text-gray-400">{error.code}</Text>
      )}
    </View>
    <View className="w-full gap-3">
      <Button onPress={onRetry} className="w-full">
        Try Again
      </Button>
      <Button variant="outline" onPress={onCancel} className="w-full">
        Cancel
      </Button>
    </View>
  </View>
);

// ─── Main screen ─────────────────────────────────────────────────────────────

export default function CheckoutScreen() {
  if (__DEV__ && process.env.EXPO_PUBLIC_TIP_PREVIEW === 'true') {
    return <TipPreview />;
  }
  return <LiveCheckout />;
}

function TipPreview() {
  const { draftOrderId } = useLocalSearchParams<{ draftOrderId: string }>();
  return <SampleSale key={draftOrderId} />;
}

function SampleSale() {
  const [input, setInput] = React.useState('');
  const [confirmed, setConfirmed] = React.useState(false);
  const sale = 10000;
  const amounts = previewTip(sale, input);
  const ils = (value: number) => '₪' + (value / 100).toFixed(2);

  return (
    <Layout>
      <View className="gap-4 p-4">
        <Text className="text-2xl font-bold">Tip demo · Sample sale</Text>
        <Text>No payment or order will be created.</Text>
        <Text>Sale {ils(sale)}</Text>
        {!confirmed && (
          <>
            <Text>Optional tip (₪)</Text>
            <TextInput
              accessibilityLabel="Optional tip in shekels"
              keyboardType="decimal-pad"
              placeholder="0.00"
              value={input}
              onChangeText={setInput}
              className="rounded-lg border border-gray-400 bg-white p-3 text-black"
            />
            <Button variant="outline" onPress={() => setInput('')}>Remove tip</Button>
          </>
        )}
        {amounts ? (
          <>
            <Text>Tip {ils(amounts.tipAgorot)}</Text>
            <Text className="text-xl font-bold">Total {ils(amounts.totalAgorot)}</Text>
          </>
        ) : (
          <Text>Enter a valid amount such as 12.50 or clear the tip.</Text>
        )}
        {confirmed ? (
          <>
            <Text>Preview confirmed. No charge made.</Text>
            <Button onPress={() => { setInput(''); setConfirmed(false); }}>New demo</Button>
          </>
        ) : (
          <Button disabled={!amounts} onPress={() => { if (amounts) setConfirmed(true); }}>
            Confirm preview
          </Button>
        )}
        <Button variant="outline" onPress={() => router.back()}>Exit demo</Button>
      </View>
    </Layout>
  );
}

function LiveCheckout() {
  const pathName = usePathname();
  const { draftOrderId } = useLocalSearchParams<{ draftOrderId: string }>();
  const settings = useSettings();
  const draftOrder = useDraftOrderOrOrder(draftOrderId);
  const currentDraftOrder = useCurrentDraftOrder();
  const completeOrder = useCompleteDraftOrder(draftOrderId);

  const addPromotion = useAddPromotion();
  const removePromotion = useRemovePromotion();

  const draftOrderPromotionCodes = React.useMemo(() => {
    const allCodes =
      draftOrder.data?.items
        .flatMap((item) => item.adjustments?.map((adj) => adj.code))
        .filter((code) => typeof code === 'string') ?? [];
    return Array.from(new Set(allCodes));
  }, [draftOrder.data]);

  const addedPromotions = useDraftOrderPromotions(draftOrderPromotionCodes);

  // Medusa stores monetary fields as decimal numbers in major currency units
  // (e.g. `8.5` for 8.5 NIS). All hardware + tender bookkeeping below operates
  // in the smallest unit (agorot/cents) for integer precision — convert at the
  // edges only.
  const orderTotalAgorot = Math.round((draftOrder.data?.total ?? 0) * 100);
  const tenderState = useTenders(orderTotalAgorot);
  const { tenders, paid, remaining, isSettled, add: addTender, remove: removeTender } = tenderState;

  const [selectedMethod, setSelectedMethod] = React.useState<TenderMethod>('card');
  const [amountInput, setAmountInput] = React.useState<string>('');
  const [addState, setAddState] = React.useState<AddTenderState>('idle');
  const [addError, setAddError] = React.useState<PaymentError>({});
  const [chargingAmount, setChargingAmount] = React.useState<number>(0);

  // Shipping option picker — optional. POS sales default to in-store pickup
  // (no shipping_option_id), so we don't auto-pick. The cashier opens the
  // sheet only when an item needs to be shipped, and the chosen option is
  // saved to order metadata for the later fulfillment call.
  const shippingOptions = useShippingOptions(settings.data?.stock_location?.id);
  const [shippingOptionId, setShippingOptionId] = React.useState<string | undefined>();
  const [shippingPickerOpen, setShippingPickerOpen] = React.useState(false);

  const selectedShippingOption = React.useMemo(
    () => shippingOptions.data?.find((o) => o.id === shippingOptionId),
    [shippingOptions.data, shippingOptionId],
  );

  const currencyCode =
    draftOrder.data?.currency_code || draftOrder.data?.region?.currency_code || settings.data?.region?.currency_code;

  /** Format an agorot/cents integer as a localized currency string. */
  const fmt = React.useCallback(
    (agorot: number) =>
      (agorot / 100).toLocaleString('en-US', {
        style: 'currency',
        currency: currencyCode,
        currencyDisplay: 'narrowSymbol',
      }),
    [currencyCode],
  );

  const formattedTotal = React.useMemo(() => fmt(orderTotalAgorot), [fmt, orderTotalAgorot]);

  // Auto-fill the input with whatever is left to pay. When `remaining` changes
  // (after a tender is added or removed) the input snaps back to the new
  // remaining — overridable by the cashier for partial tenders.
  React.useEffect(() => {
    setAmountInput((remaining / 100).toFixed(2));
  }, [remaining]);

  const buildReceiptData = React.useCallback(
    (finalTenders: Tender[]) => ({
      orderNumber: draftOrder.data?.display_id,
      items: (draftOrder.data?.items ?? []).map((item) => ({
        title: item.product_title ?? '',
        quantity: item.quantity,
        unitPrice: Math.round((item.unit_price ?? 0) * 100),
      })),
      subtotal: Math.round((draftOrder.data?.subtotal ?? 0) * 100),
      taxTotal: Math.round((draftOrder.data?.tax_total ?? 0) * 100),
      discountTotal: Math.round((draftOrder.data?.discount_total ?? 0) * 100),
      total: orderTotalAgorot,
      currencyCode: currencyCode ?? 'ils',
      tenders: finalTenders.map((t) => ({
        method: t.method,
        amount: t.amount,
        pan: t.pan,
        cardName: t.cardName,
      })),
    }),
    [draftOrder.data, currencyCode, orderTotalAgorot],
  );

  /** Parses the amount input as agorot. Returns 0 for invalid input. */
  const parseAmountInput = React.useCallback((): number => {
    const parsed = parseFloat(amountInput);
    if (!Number.isFinite(parsed) || parsed <= 0) return 0;
    return Math.round(parsed * 100);
  }, [amountInput]);

  const charging = React.useRef(false);
  const review = React.useRef(false);
  const removing = React.useRef(false);
  const requireReview = () => {
    review.current = true;
    Alert.alert('Payment status unknown', 'Check the terminal and reconcile before any further payment. Do not retry.');
  };

  const handleAddTender = React.useCallback(async () => {
    if (!draftOrderId) return;
    if (review.current) return requireReview();
    if (charging.current || removing.current || remaining <= 0) return;
    const requested = parseAmountInput();
    if (requested <= 0) {
      setAddError({ message: 'Enter an amount greater than zero' });
      setAddState('failed');
      return;
    }
    // Clamp to remaining so a single tender never overpays the order. Cash
    // overpayment is a cashier-side concern (count back change manually) — we
    // record only what was applied to the sale.
    const amount = Math.min(requested, remaining);

    if (selectedMethod === 'cash') {
      await hardwareService.openCashDrawer();
      addTender({ method: 'cash', amount });
      return;
    }

    charging.current = true;
    setChargingAmount(amount);
    setAddState('charging');
    setAddError({});

    try {
      const result = await paymentService.charge({
        amount,
        orderId: shortenXfield(draftOrderId),
      });
      if (needsReview(result)) {
        setAddState('idle');
        return requireReview();
      }
      if (result.success) {
        addTender({
          method: 'card',
          amount,
          caspit_uid: result.uid,
          pan: result.pan,
          cardName: result.cardName,
        });
        setAddState('idle');
      } else {
        setAddError({
          code: result.errorCode,
          message: result.errorMessage,
          category: result.errorCategory,
        });
        setAddState('failed');
      }
    } catch {
      setAddState('idle');
      requireReview();
    } finally {
      charging.current = false;
    }
  }, [draftOrderId, parseAmountInput, remaining, selectedMethod, addTender]);

  const handleRemoveTender = React.useCallback(
    async (tender: Tender) => {
      if (review.current) return requireReview();
      if (charging.current || removing.current || completeOrder.isPending) return;
      removing.current = true;
      try {
        if (tender.method === 'card') {
          await confirmRemoval(tender.caspit_uid, (originalUid) =>
            paymentService.void({
              originalUid,
              xfield: shortenXfield(`${draftOrderId}-v-${tender.id}`),
              amount: tender.amount,
              creditTerms: '1',
              tranType: '1',
            }),
          );
        }
        removeTender(tender.id);
      } catch {
        review.current = true;
        Alert.alert('Void not confirmed', 'Payment retained. Check the terminal before proceeding.');
      } finally {
        removing.current = false;
      }
    },
    [draftOrderId, removeTender, completeOrder.isPending],
  );

  const dismissAddFailure = React.useCallback(() => {
    setAddState('idle');
    setAddError({});
  }, []);

  const handleCompleteSale = React.useCallback(() => {
    if (review.current) return requireReview();
    if (!isSettled || charging.current || removing.current) return;
    const tenderPayload = tenders.map(({ id: _id, ...rest }) => rest);
    completeOrder.mutate(
      { tenders: tenderPayload, shippingOptionId },
      { onSuccess: () => hardwareService.printReceipt(buildReceiptData(tenders)) },
    );
  }, [isSettled, tenders, shippingOptionId, completeOrder, buildReceiptData]);

  const mutations = useIsMutating({ mutationKey: ['draft-order'] });
  const updating = mutations > 0 || draftOrder.isFetching || currentDraftOrder.isFetching;
  const pricesMatch = React.useMemo(
    () =>
      !currentDraftOrder.isError &&
      !currentDraftOrder.isPaused &&
      !draftOrder.isPaused &&
      sameDraftPrice(draftOrder.data, currentDraftOrder.data?.draft_order),
    [draftOrder.data, draftOrder.isPaused, currentDraftOrder.data, currentDraftOrder.isError, currentDraftOrder.isPaused],
  );
  const pricesReady = !updating && pricesMatch;
  const renderItem = React.useCallback<ListRenderItem<AdminOrderLineItem>>(
    ({ item }) => <DraftOrderItem item={item} currency={currencyCode} updating={updating} />,
    [currencyCode, updating],
  );

  const isDraftOrder = draftOrder.data?.status === 'draft';

  if (draftOrder.isLoading || settings.isLoading) return <CheckoutSkeleton />;

  if (draftOrder.isError || settings.isError) {
    return (
      <Layout>
        <Text className="text-4xl">Checkout</Text>
        <View className="flex-1 items-center justify-center gap-2">
          <InfoBanner variant="ghost" colorScheme="error" className="w-40">
            Failed to load cart
          </InfoBanner>
          <Button
            onPress={() => { draftOrder.refetch(); settings.refetch(); }}
            isPending={draftOrder.isRefetching || settings.isRefetching}
            variant="outline"
          >
            Try Again
          </Button>
        </View>
      </Layout>
    );
  }

  if (!draftOrder.data?.items.length) {
    return (
      <Layout>
        <Text className="text-4xl">Checkout</Text>
        <View className="flex-1 items-center justify-center gap-2">
          <ShoppingCart size={24} />
          <Text className="text-xl">Your cart is empty</Text>
          <Text className="text-center text-gray-400">Add items to your cart before checking out.</Text>
        </View>
        <View className="flex-row gap-2">
          <Button variant="outline" className="flex-1" onPress={() => router.back()}>
            Back to Cart
          </Button>
          <Button className="flex-1" disabled>Pay</Button>
        </View>
      </Layout>
    );
  }

  const promotionItems: (TPromotionItem)[] = (addedPromotions.data?.promotions ?? []).map((p) => ({
    ...p,
    discount_amount:
      draftOrder.data?.items
        .flatMap((item) => item.adjustments?.filter((adj) => adj.promotion_id === p.id))
        .reduce((acc, adj) => acc + (adj?.amount || 0), 0) || 0,
  }));

  return (
    <>
      {/* Two-panel landscape layout */}
      <View className="flex-1 flex-row bg-gray-100 gap-4 p-4">

        {/* ── Left panel: cart items ── */}
        <View className="flex-1 rounded-2xl bg-white overflow-hidden">
          <View className="px-5 pt-5 pb-3">
            <Text className="text-2xl">Order Items</Text>
          </View>
          <FlashList
            data={draftOrder.data.items}
            extraData={updating}
            renderItem={renderItem}
            ItemSeparatorComponent={() => <View className="h-px mx-5 bg-gray-200" />}
            contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 20 }}
          />
        </View>

        {/* ── Right panel: invoice + payment ── */}
        <View className="w-[42%] rounded-2xl bg-white overflow-hidden">
          {addState === 'charging' ? (
            <ChargingOverlay amount={fmt(chargingAmount)} onCancel={() => Alert.alert('Waiting for terminal confirmation')} />
          ) : addState === 'failed' ? (
            <FailedOverlay
              error={addError}
              onRetry={pricesReady ? handleAddTender : dismissAddFailure}
              onCancel={dismissAddFailure}
            />
          ) : (
            <View className="flex-1 p-5">
              {/* Customer */}
              <View pointerEvents={pricesReady ? 'auto' : 'none'}>
                <CustomerBadge customer={draftOrder.data.customer ?? undefined} />
              </View>

              {/* Shipping method — optional. POS sales are usually pickup, so
                  this stays unselected by default; pick one only when the
                  item needs to be fulfilled later. */}
              {(shippingOptions.data?.length ?? 0) > 0 && (
                <Pressable
                  onPress={() => setShippingPickerOpen(true)}
                  className="mb-4 flex-row items-center justify-between rounded-xl border border-gray-200 px-4 py-3"
                  disabled={completeOrder.isPending}
                >
                  <View className="flex-row items-center gap-3">
                    <Text className="text-xl">{selectedShippingOption ? '🚚' : '🏬'}</Text>
                    <View>
                      <Text className="text-xs text-gray-400">
                        Fulfillment {selectedShippingOption ? '' : '(optional)'}
                      </Text>
                      <Text className="text-sm">
                        {selectedShippingOption?.name ?? 'In-store pickup'}
                      </Text>
                    </View>
                  </View>
                  <ChevronDown size={18} />
                </Pressable>
              )}

              {/* Promotions */}
              <PromotionBadge
                onAddPromotion={(code) => addPromotion.mutate(code)}
                disabled={!pricesReady}
                isAddingPromotion={addPromotion.isPending}
              />
              {pricesReady && promotionItems.map((p) => (
                <PromotionItem
                  key={p.id}
                  item={p}
                  onRemove={async (item) => {
                    if (item.code) await removePromotion.mutateAsync(item.code).catch(() => {});
                  }}
                  currencyCode={currencyCode}
                />
              ))}

              <View className="mt-4 gap-2 border-t border-gray-200 pt-4">
                {!updating && !pricesMatch && isDraftOrder ? (
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      draftOrder.refetch();
                      currentDraftOrder.refetch();
                    }}
                  >
                    <Text className="text-sm text-red-500">Cart details differ. Tap to refresh prices.</Text>
                  </Pressable>
                ) : (
                  <PriceBreakdown order={draftOrder.data} currency={currencyCode} updating={updating} />
                )}
              </View>

              {/* Grand total + running balance */}
              <View className="mt-3 border-t border-gray-200 pt-3">
                <View className="flex-row justify-between">
                  <Text className="text-xl">Total</Text>
                  <Text className="text-xl font-bold">{pricesReady ? formattedTotal : '—'}</Text>
                </View>
                {tenders.length > 0 && (
                  <View className="mt-2 gap-1">
                    <View className="flex-row justify-between">
                      <Text className="text-sm text-gray-400">Paid</Text>
                      <Text className="text-sm text-gray-400">{fmt(paid)}</Text>
                    </View>
                    <View className="flex-row justify-between">
                      <Text className="text-sm">Remaining</Text>
                      <Text className={`text-sm font-bold ${isSettled ? 'text-success-500' : ''}`}>
                        {pricesReady ? fmt(remaining) : '—'}
                      </Text>
                    </View>
                  </View>
                )}
              </View>

              {/* Tender list */}
              {tenders.length > 0 && (
                <View className="mt-4 gap-2">
                  {tenders.map((tender) => (
                    <View
                      key={tender.id}
                      className="flex-row items-center justify-between rounded-xl border border-gray-200 px-4 py-3"
                    >
                      <View className="flex-row items-center gap-3">
                        <Text className="text-xl">{tender.method === 'cash' ? '💵' : '💳'}</Text>
                        <View>
                          <Text className="text-sm capitalize">{tender.method}</Text>
                          {tender.method === 'card' && tender.pan && (
                            <Text className="text-xs text-gray-400">{tender.pan}</Text>
                          )}
                        </View>
                      </View>
                      <View className="flex-row items-center gap-3">
                        <Text className="text-sm font-medium">{fmt(tender.amount)}</Text>
                        <TouchableOpacity
                          onPress={() => handleRemoveTender(tender)}
                          disabled={completeOrder.isPending}
                          hitSlop={8}
                        >
                          <Trash2 size={18} />
                        </TouchableOpacity>
                      </View>
                    </View>
                  ))}
                </View>
              )}

              {/* Add-tender form — hidden once the sale is settled */}
              {!isSettled && (
                <>
                  <View className="mt-5 flex-row gap-3">
                    <Pressable
                      onPress={() => setSelectedMethod('card')}
                      className={`flex-1 items-center justify-center rounded-xl border py-4 gap-1 ${
                        selectedMethod === 'card' ? 'border-black bg-gray-100' : 'border-gray-200'
                      }`}
                    >
                      <Text className="text-2xl">💳</Text>
                      <Text className={`text-sm ${selectedMethod === 'card' ? '' : 'text-gray-400'}`}>Card</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setSelectedMethod('cash')}
                      className={`flex-1 items-center justify-center rounded-xl border py-4 gap-1 ${
                        selectedMethod === 'cash' ? 'border-black bg-gray-100' : 'border-gray-200'
                      }`}
                    >
                      <Text className="text-2xl">💵</Text>
                      <Text className={`text-sm ${selectedMethod === 'cash' ? '' : 'text-gray-400'}`}>Cash</Text>
                    </Pressable>
                  </View>

                  <View className="mt-3">
                    <Text className="mb-1 text-sm text-gray-400">Amount</Text>
                    <TextInput
                      value={amountInput}
                      onChangeText={setAmountInput}
                      keyboardType="decimal-pad"
                      placeholder="0.00"
                      className="rounded-xl border border-gray-200 px-4 py-3 text-base"
                    />
                  </View>
                </>
              )}

              {/* CTA: Add tender (while settling) → Complete sale (once settled) */}
              <View className="mt-4 flex-row gap-3">
                <Button
                  variant="outline"
                  className="flex-1"
                  onPress={() => router.back()}
                  disabled={!isDraftOrder || completeOrder.isPending}
                >
                  Back
                </Button>
                {isSettled ? (
                  <Button
                    className="flex-1"
                    onPress={handleCompleteSale}
                    disabled={!isDraftOrder || !pricesReady || completeOrder.isPending}
                    isPending={completeOrder.isPending}
                  >
                    Complete sale
                  </Button>
                ) : (
                  <Button
                    className="flex-1"
                    onPress={handleAddTender}
                    disabled={!isDraftOrder || !pricesReady || completeOrder.isPending || parseAmountInput() <= 0}
                  >
                    Add {selectedMethod === 'cash' ? 'cash' : 'card'}
                  </Button>
                )}
              </View>
            </View>
          )}
        </View>
      </View>

      {/* Shipping option picker — centered Dialog avoids being clipped by the
          Android system nav bar that the bottom-sheet variant ran into on
          landscape P3 Mix. */}
      <Dialog
        visible={shippingPickerOpen}
        onClose={() => setShippingPickerOpen(false)}
        title="Shipping method"
        contentClassName="max-w-md w-full"
      >
        <View className="gap-2">
          <Pressable
            onPress={() => {
              setShippingOptionId(undefined);
              setShippingPickerOpen(false);
            }}
            className={`flex-row items-center justify-between rounded-xl border px-4 py-3 ${
              !shippingOptionId ? 'border-black bg-gray-100' : 'border-gray-200'
            }`}
          >
            <View className="flex-row items-center gap-3">
              <Text className="text-xl">🏬</Text>
              <View>
                <Text className={`text-sm ${!shippingOptionId ? 'font-medium' : ''}`}>
                  In-store pickup
                </Text>
                <Text className="text-xs text-gray-400">Customer takes items now</Text>
              </View>
            </View>
            {!shippingOptionId && <Text>✓</Text>}
          </Pressable>

          {(shippingOptions.data ?? []).map((option) => {
            const isSelected = option.id === shippingOptionId;
            return (
              <Pressable
                key={option.id}
                onPress={() => {
                  setShippingOptionId(option.id);
                  setShippingPickerOpen(false);
                }}
                className={`flex-row items-center justify-between rounded-xl border px-4 py-3 ${
                  isSelected ? 'border-black bg-gray-100' : 'border-gray-200'
                }`}
              >
                <View className="flex-row items-center gap-3">
                  <Text className="text-xl">🚚</Text>
                  <Text className={`text-sm ${isSelected ? 'font-medium' : ''}`}>{option.name}</Text>
                </View>
                {isSelected && <Text>✓</Text>}
              </Pressable>
            );
          })}
        </View>
      </Dialog>

      {/* Order confirmed dialog (existing logic) */}
      <Dialog
        visible={!isDraftOrder && pathName === `/checkout/${draftOrderId}`}
        showCloseButton={false}
        dismissOnOverlayPress={false}
        onRequestClose={(event) => event.preventDefault()}
        onOverlayPress={(event) => event.preventDefault()}
        onCloseIconPress={(event) => event.preventDefault()}
        title="Order confirmed!"
        contentClassName="flex-shrink"
      >
        <InfoBanner colorScheme="success" className="mb-4">
          The order has been placed successfully. You can track the order status on Orders screen.
        </InfoBanner>
        <Button
          className="mb-2"
          onPress={() => {
            router.replace('/orders');
            router.push({
              pathname: '/orders/[orderId]',
              params: {
                orderId: draftOrderId,
                orderNumber: draftOrder.data.display_id,
                orderDate: formatDate(draftOrder.data.created_at),
              },
            });
          }}
        >
          View Order
        </Button>
        <Button variant="outline" onPress={() => router.replace('/products')}>
          Back to shop
        </Button>
      </Dialog>
    </>
  );
}
