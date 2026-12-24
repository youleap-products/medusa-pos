import { ManagerRemoval } from '@/components/lab/ManagerRemoval';
import { DemoPrinter } from '@/components/lab/DemoPrinter';
import { reservedTerminal, simulator } from '@/utils/payment/providers/register/register-link';
import { attemptGuard } from '@/utils/payment/attempts';
import { DemoReviewPanel } from '@/components/DemoReviewPanel';
import { demoReview, type DemoReview } from '@/utils/payment/demo-review';
import { kv } from '@/utils/storage/kv';
import { StagingVerification } from '@/components/hyp/StagingVerification';
import { previewTip } from '@/utils/payment/tipPreview';
import { confirmRemoval, finishCheckoutReceiptPrint, submitWithCashDrawer } from '@/utils/payment/safety';
import { useCustomers } from '@/api/hooks/customers';
import { useReconciliationOrderStatus } from '@/api/hooks/orders';
import {
  DRAFT_ORDER_DEFAULT_CUSTOMER_EMAIL,
  DRAFT_PRICE_FIELDS,
  useAddPromotion,
  useCompleteDraftOrder,
  useCurrentDraftOrder,
  useDraftOrderOrOrder,
  useDraftOrderPromotions,
  useIsCompletingDraftOrder,
  usePendingOrderCompletion,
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
import { useAuthenticated, useMedusaSdk } from '@/contexts/auth';
import { uuid } from 'expo-modules-core';
import { simulatedTerminal } from '@/utils/payment/terminal-setup';
import { allowDemoDelivery } from '@/utils/fulfillment/demo-delivery';
import { requestDemoClaim } from '@/utils/payment/demo-claim';
import {
  applyTenderChange,
  chargeDraftCard,
  createCheckoutSubmitter,
  getOrderCompletionPresentation,
  OrderReconciliationRequired,
  voidDraftCard,
} from '@/utils/payment/order-completion';
import { cardJournal } from '@/utils/payment/card-journal';
import { paymentService } from '@/utils/payment/PaymentService';
import { getCaspitChargeCurrencyError } from '@/utils/payment/providers/caspit/caspit-xml';
import {
  checkTenderDraft,
  getTenderCurrencyError,
  matchesTenderCart,
  parseTenderAmount,
  type TenderCart,
} from '@/utils/payment/tender-total';
import { orderCompletionStorage } from '@/utils/storage';
import { sameDraftPrice } from '@/utils/payment/source-price';
import { shortenXfield } from '@/utils/payment/xfield';
import { hardwareService } from '@/utils/hardware/HardwareService';
import { formatDate } from '@/utils/date';
import { useTenders, type Tender, type TenderMethod } from '@/hooks/useTenders';
import { useShippingOptions } from '@/api/hooks/shipping-options';
import { AdminDraftOrder, AdminOrderLineItem, AdminPromotion } from '@medusajs/types';
import { FlashList, ListRenderItem } from '@shopify/flash-list';
import { useIsMutating } from '@tanstack/react-query';
import { router, useFocusEffect, useLocalSearchParams, usePathname } from 'expo-router';
import React from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Pressable,
  ScrollView,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as z from 'zod/v4';

type AddTenderState = 'idle' | 'verifying' | 'charging' | 'failed';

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
          {customerName !== customer.email && <Text className="text-xs text-gray-400">{customer.email}</Text>}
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
      <Text className="text-center text-sm text-gray-400">Present card on terminal</Text>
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
      {error.message && <Text className="text-center text-sm text-gray-400">{error.message}</Text>}
      {error.code && <Text className="text-xs text-gray-400">{error.code}</Text>}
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
            <Button variant="outline" onPress={() => setInput('')}>
              Remove tip
            </Button>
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
            <Button
              onPress={() => {
                setInput('');
                setConfirmed(false);
              }}
            >
              New demo
            </Button>
          </>
        ) : (
          <Button
            disabled={!amounts}
            onPress={() => {
              if (amounts) setConfirmed(true);
            }}
          >
            Confirm preview
          </Button>
        )}
        <Button variant="outline" onPress={() => router.back()}>
          Exit demo
        </Button>
      </View>
    </Layout>
  );
}

function LiveCheckout() {
  const pathName = usePathname();
  const { draftOrderId } = useLocalSearchParams<{ draftOrderId: string }>();
  const settings = useSettings();
  const sdk = useMedusaSdk();
  const { medusaUrl, user } = useAuthenticated();
  const localLab = allowDemoDelivery(simulatedTerminal, process.env.EXPO_PUBLIC_POS_PICKUP_LAB, medusaUrl);
  const linkRequested = process.env.EXPO_PUBLIC_POS_REGISTER_LINK === '1';
  const linkedLab = localLab && linkRequested;
  const managerLab = linkedLab && process.env.EXPO_PUBLIC_POS_MANAGER_LAB === '1';
  const site = settings.data?.stock_location?.id;
  const reviewStore = React.useMemo(
    () =>
      localLab && draftOrderId && site
        ? demoReview(kv, { origin: medusaUrl, draft: draftOrderId, clerk: user.id, location: site })
        : undefined,
    [localLab, medusaUrl, draftOrderId, user.id, site],
  );
  const demoSession = React.useMemo(() => (reviewStore ? uuid.v4() : undefined), [reviewStore]);
  const [gate, setGate] = React.useState<{ store: DemoReview; blocked: boolean }>();
  React.useEffect(() => {
    if (!reviewStore) return;
    let current = true;
    void reviewStore.blocked().then((blocked) => {
      if (current) setGate({ store: reviewStore, blocked });
    });
    return () => {
      current = false;
    };
  }, [reviewStore]);
  const [claimBlocked, setClaimBlocked] = React.useState(false);
  const draftOrder = useDraftOrderOrOrder(draftOrderId);
  const currentDraftOrder = useCurrentDraftOrder();
  const completeOrder = useCompleteDraftOrder(draftOrderId);
  // The submit lock must be fresh for each draft, including a route replacement.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const checkoutSubmitter = React.useMemo(() => createCheckoutSubmitter(), [draftOrderId]);
  const completingDraft = useIsCompletingDraftOrder(draftOrderId);
  const pendingCompletion = usePendingOrderCompletion(draftOrderId);
  const refreshPendingCompletion = pendingCompletion.refetch;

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
  const [receiptPrintState, setReceiptPrintState] = React.useState<'idle' | 'printing' | 'failed'>('idle');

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

  const draftCurrencyCode = draftOrder.data?.currency_code?.trim();
  const displayDraftCurrencyCode = /^[a-z]{3}$/i.test(draftCurrencyCode ?? '') ? draftCurrencyCode : undefined;
  const currencyCode =
    displayDraftCurrencyCode || draftOrder.data?.region?.currency_code || settings.data?.region?.currency_code;
  const tenderCurrencyError = getTenderCurrencyError(tenders, draftCurrencyCode);
  const cardCurrencyError = selectedMethod === 'card' ? getCaspitChargeCurrencyError(draftCurrencyCode) : undefined;
  const addTenderCurrencyError = tenderCurrencyError ?? cardCurrencyError;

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

  // Keep partial payments tied to the first verified cart across query refreshes.
  const [firstTenderCart, setFirstTenderCart] = React.useState<TenderCart>();
  const cart = tenders.length ? firstTenderCart : draftOrder.data;
  const cartChanged = !!tenders.length && (!cart || !draftOrder.data || !matchesTenderCart(cart, draftOrder.data));
  const mutations = useIsMutating({ mutationKey: ['draft-order'] });
  const updating = mutations > 0 || draftOrder.isFetching || currentDraftOrder.isFetching;
  const pricesMatch = React.useMemo(
    () =>
      !currentDraftOrder.isError &&
      !currentDraftOrder.isPaused &&
      !draftOrder.isPaused &&
      sameDraftPrice(draftOrder.data, currentDraftOrder.data?.draft_order),
    [
      draftOrder.data,
      draftOrder.isPaused,
      currentDraftOrder.data,
      currentDraftOrder.isError,
      currentDraftOrder.isPaused,
    ],
  );
  const pricesReady = !updating && pricesMatch && !cartChanged;

  const requestedAmount = parseTenderAmount(amountInput);

  const charging = React.useRef(false);
  const review = React.useRef(false);
  const removing = React.useRef(false);
  const checkoutFocus = React.useRef<symbol | undefined>(undefined);
  const [managerTarget, setManagerTarget] = React.useState<{
    tender: Tender;
    focus: symbol;
    session: string;
  }>();
  useFocusEffect(
    React.useCallback(() => {
      checkoutFocus.current = Symbol(draftOrderId);
      return () => {
        checkoutFocus.current = undefined;
        setManagerTarget(undefined);
      };
    }, [draftOrderId]),
  );
  const requireReview = () => {
    review.current = true;
    Alert.alert('Payment status unknown', 'Check the terminal and reconcile before any further payment. Do not retry.');
  };

  const claim = React.useCallback(
    async (
      operation: 'take' | 'remove',
      tender: Pick<Tender, 'method' | 'amount' | 'demoRef' | 'caspit_uid'>,
      manager?: string,
    ) => {
      if (!demoSession || !reviewStore) throw new OrderReconciliationRequired();
      const attempt = uuid.v4();
      const lookup = uuid.v4();
      try {
        await reviewStore.remember(attempt, lookup, operation, tender.method, tender.amount);
      } catch {
        setGate({ store: reviewStore, blocked: true });
        throw new OrderReconciliationRequired();
      }
      const linked = linkedLab && tender.method === 'card';
      const customer = cart?.customer_id;
      if (linked && (!site || !customer)) throw new OrderReconciliationRequired();
      let shift = '';
      const reserved = await requestDemoClaim(
        async (body) => {
          const reserving = body.phase === 'reserve';
          const response = await sdk.client.fetch<{
            recoverable?: boolean;
            manager?: string;
            terminal?: string;
            clerk?: string;
            customer?: string;
            shift?: string;
          }>('/admin/orders/' + draftOrderId + '/pos-demo-claim', {
            method: 'POST',
            body: reserving
              ? { ...body, lookup, ...(linked ? { terminal: simulator } : {}), ...(manager ? { manager } : {}) }
              : body,
          });
          if (reserving && (response?.recoverable !== true || response.manager !== manager))
            throw new OrderReconciliationRequired();
          if (reserving && linked) {
            if (
              response.terminal !== simulator ||
              response.clerk !== user.id ||
              response.customer !== customer ||
              !response.shift
            ) {
              throw new OrderReconciliationRequired();
            }
            shift = response.shift;
          }
          return response;
        },
        { draft: draftOrderId, session: demoSession, location: site },
        attempt,
        tenders,
        operation,
        tender,
      );
      if (!reserved) {
        setClaimBlocked(true);
        throw new OrderReconciliationRequired();
      }
      const url = '/admin/orders/' + draftOrderId + '/pos-demo-terminal';
      const headers = { 'X-Pos-Demo-Session': demoSession, 'X-Pos-Terminal-Attempt': attempt };
      const terminal = linked
        ? reservedTerminal(
            {
              terminal: simulator,
              draft: draftOrderId,
              shift,
              attempt,
              operation,
              clerk: user.id,
              location: site!,
              customer: customer!,
              amount: tender.amount,
              currency: 'ils',
              ref: operation === 'take' ? attempt : tender.demoRef!,
              original: tender.caspit_uid ?? null,
            },
            {
              send: (command) => sdk.client.fetch(url, { method: 'POST', headers, body: { ...command } }),
              read: () => sdk.client.fetch(url, { method: 'GET', headers, cache: 'no-store' }),
            },
          )
        : undefined;
      return {
        terminal,
        ref: reserved.ref,
        confirm: async (result: Parameters<typeof reserved.report>[0]) => {
          if (!(await reserved.report(result))) {
            setClaimBlocked(true);
            setGate({ store: reviewStore, blocked: true });
            throw new OrderReconciliationRequired();
          }
          const empty = result.success ? operation === 'remove' && tenders.length === 1 : tenders.length === 0;
          if (empty) await reviewStore.clear();
        },
      };
    },
    [demoSession, draftOrderId, sdk, site, reviewStore, tenders, user.id, linkedLab, cart?.customer_id],
  );

  const handleAddTender = React.useCallback(async () => {
    const focus = checkoutFocus.current;
    if (!draftOrderId || !focus) return;
    if (review.current) return requireReview();
    if (
      checkoutSubmitter.blocksTenderChanges() ||
      completingDraft ||
      charging.current ||
      removing.current ||
      remaining <= 0
    )
      return;
    if (!cart || !pricesReady || !draftCurrencyCode || addTenderCurrencyError || requestedAmount <= 0) return;
    // Clamp to remaining so a single tender never overpays the order. Cash
    // overpayment is a cashier-side concern (count back change manually) — we
    // record only what was applied to the sale.
    const amount = Math.min(requestedAmount, remaining);

    charging.current = true;
    setAddState('verifying');
    try {
      const recoveryMarker = orderCompletionStorage(draftOrderId);
      await applyTenderChange(
        draftOrderId,
        cardJournal.guardMarker(draftOrderId, recoveryMarker, tenders),
        tenders,
        async (commit) => {
          const check = await checkTenderDraft(
            { id: draftOrderId, totalMinorUnits: orderTotalAgorot, currencyCode: draftCurrencyCode, cart },
            async () => {
              const response = await sdk.admin.draftOrder
                .retrieve(draftOrderId, {
                  fields: DRAFT_PRICE_FIELDS,
                })
                .catch(() => {
                  throw new Error('Could not verify the current cart. Check your connection and refresh the cart.');
                });
              return response?.draft_order;
            },
            () => checkoutFocus.current === focus,
          );
          if (check === 'abandoned' || checkoutFocus.current !== focus) return;
          if (check === 'changed') {
            void draftOrder.refetch();
            void currentDraftOrder.refetch();
            Alert.alert('Cart changed', 'Review the updated cart and payment amount before continuing.');
            return;
          }

          const reservation = demoSession ? await claim('take', { method: selectedMethod, amount }) : undefined;
          if (checkoutFocus.current !== focus) throw new OrderReconciliationRequired();
          const demoRef = reservation ? { demoRef: reservation.ref } : {};
          if (!tenders.length) setFirstTenderCart(cart);
          if (selectedMethod === 'cash') {
            if (reservation) await reservation.confirm({ success: true });
            if (checkoutFocus.current !== focus) throw new OrderReconciliationRequired();
            commit(() => addTender({ method: 'cash', amount, currencyCode: draftCurrencyCode, ...demoRef }));
            return;
          }

          setChargingAmount(amount);
          setAddState('charging');
          setAddError({});
          const result = await chargeDraftCard(
            recoveryMarker,
            async () => {
              if (checkoutFocus.current !== focus) {
                if (reservation) throw new OrderReconciliationRequired();
                return null;
              }
              const journal = reservation?.terminal
                ? attemptGuard(kv, reservation.terminal, () => reservation.ref.replace(/-/g, '').slice(-19))
                : cardJournal;
              const answer = await journal.tender(
                draftOrderId,
                tenders.flatMap((t) => (t.caspit_uid ? [t.caspit_uid] : [])),
                amount,
                'card',
                () => checkoutFocus.current === focus,
              );
              if (reservation) await reservation.confirm(answer);
              return answer;
            },
            (approved) => {
              if (checkoutFocus.current !== focus) throw new OrderReconciliationRequired();
              commit(() =>
                addTender({
                  method: 'card',
                  amount,
                  currencyCode: draftCurrencyCode,
                  ...demoRef,
                  caspit_uid: approved.uid,
                  pan: approved.pan,
                  cardName: approved.cardName,
                }),
              );
            },
          );
          if (!result || result.success) {
            setAddState('idle');
          } else {
            setAddError({
              code: result.errorCode,
              message: result.errorMessage,
              category: result.errorCategory,
            });
            setAddState('failed');
          }
        },
      );
    } catch (error) {
      void refreshPendingCompletion();
      setAddState('idle');
      if (checkoutFocus.current === focus) {
        if (error instanceof OrderReconciliationRequired) requireReview();
        else
          Alert.alert(
            'Payment unavailable',
            error instanceof Error ? error.message : 'Check the cart before taking payment.',
          );
      }
    } finally {
      setAddState((state) => (state === 'verifying' ? 'idle' : state));
      charging.current = false;
    }
  }, [
    claim,
    demoSession,
    draftOrderId,
    cart,
    pricesReady,
    draftOrder,
    currentDraftOrder,
    sdk,
    orderTotalAgorot,
    draftCurrencyCode,
    addTenderCurrencyError,
    requestedAmount,
    remaining,
    selectedMethod,
    addTender,
    completingDraft,
    checkoutSubmitter,
    tenders,
    refreshPendingCompletion,
  ]);

  const handleRemoveTender = React.useCallback(
    async (tender: Tender, manager?: string) => {
      const focus = checkoutFocus.current;
      if (!draftOrderId || !focus) return;
      if (review.current) return requireReview();
      if (checkoutSubmitter.blocksTenderChanges() || charging.current || removing.current || completingDraft) return;
      if (managerLab && tender.method === 'card' && !manager) {
        if (!demoSession || !site || !cart?.customer_id || !tender.demoRef) return requireReview();
        setManagerTarget({ tender, focus, session: demoSession });
        return;
      }
      removing.current = true;
      try {
        const recoveryMarker = orderCompletionStorage(draftOrderId);
        await applyTenderChange(
          draftOrderId,
          cardJournal.guardMarker(draftOrderId, recoveryMarker, tenders),
          tenders,
          async (commit) => {
            if (checkoutFocus.current !== focus) return;
            const reservation = demoSession ? await claim('remove', tender, manager) : undefined;
            if (checkoutFocus.current !== focus) throw new OrderReconciliationRequired();
            if (tender.method === 'cash') {
              if (reservation) await reservation.confirm({ success: true });
              if (checkoutFocus.current !== focus) throw new OrderReconciliationRequired();
              commit(() => removeTender(tender.id));
              return;
            }

            await voidDraftCard(
              recoveryMarker,
              async () => {
                if (checkoutFocus.current !== focus) throw new OrderReconciliationRequired();
                await confirmRemoval(tender.caspit_uid, async (originalUid) => {
                  const answer = reservation?.terminal
                    ? await reservation.terminal.cancel(originalUid, tender.amount)
                    : await paymentService.void({
                        originalUid,
                        xfield: shortenXfield(`${draftOrderId}-v-${tender.id}`),
                        amount: tender.amount,
                        creditTerms: '1',
                        tranType: '1',
                      });
                  if (reservation) await reservation.confirm(answer);
                  return answer;
                });
                if (tender.caspit_uid) await cardJournal.clearedVoid(draftOrderId, tender.caspit_uid);
              },
              () => {
                if (checkoutFocus.current !== focus) throw new OrderReconciliationRequired();
                commit(() => removeTender(tender.id));
              },
            );
          },
        );
      } catch (error) {
        void refreshPendingCompletion();
        if (checkoutFocus.current !== focus) return;
        if (error instanceof OrderReconciliationRequired) {
          review.current = true;
          Alert.alert('Void not confirmed', 'Check the order and terminal before taking another payment.');
        } else {
          Alert.alert(
            'Payment removal unavailable',
            error instanceof Error ? error.message : 'Check the cart and try again.',
          );
        }
      } finally {
        removing.current = false;
      }
    },
    [
      claim,
      demoSession,
      draftOrderId,
      tenders,
      removeTender,
      managerLab,
      site,
      cart?.customer_id,
      checkoutSubmitter,
      completingDraft,
      refreshPendingCompletion,
    ],
  );

  const dismissAddFailure = React.useCallback(() => {
    setAddState('idle');
    setAddError({});
  }, []);

  const handleCompleteSale = React.useCallback(async () => {
    if (review.current) return requireReview();
    const focus = checkoutFocus.current;
    if (!focus || !pricesReady || !cart || !isSettled || tenderCurrencyError || charging.current || removing.current)
      return;
    const tenderPayload = tenders.map(({ id: _id, ...rest }) => rest);
    const result = await submitWithCashDrawer(
      () =>
        checkoutSubmitter.submit(
          () => completeOrder.mutateAsync({ cart, tenders: tenderPayload, shippingOptionId, demoSession }),
          tenders,
        ),
      tenders,
      () => checkoutFocus.current === focus,
      () => hardwareService.openCashDrawer(() => checkoutFocus.current === focus),
    );
    if (result === 'skipped') return;
    if (reviewStore) await reviewStore.clear().catch(() => {});
    if (checkoutFocus.current !== focus) return;
    if (result === 'drawer-unconfirmed') {
      Alert.alert('Sale confirmed', 'Check the cash drawer. Do not take payment again.');
    }

    setReceiptPrintState('printing');
    await finishCheckoutReceiptPrint(() =>
      linkedLab
        ? Promise.reject(new Error('Simulated printer offline'))
        : hardwareService.printReceipt(buildReceiptData(tenders)),
    ).then(setReceiptPrintState);
  }, [
    linkedLab,
    reviewStore,
    demoSession,
    pricesReady,
    cart,
    isSettled,
    tenderCurrencyError,
    tenders,
    shippingOptionId,
    checkoutSubmitter,
    completeOrder,
    buildReceiptData,
  ]);

  const renderItem = React.useCallback<ListRenderItem<AdminOrderLineItem>>(
    ({ item }) => <DraftOrderItem item={item} currency={currencyCode} updating={updating} />,
    [currencyCode, updating],
  );

  const isDraftOrder = draftOrder.data?.status === 'draft';
  const checkingReview =
    localLab && ((!reviewStore && settings.isLoading) || (reviewStore && gate?.store !== reviewStore));
  const reviewBlocked = (linkRequested && !linkedLab) || (localLab && (!reviewStore || gate?.blocked));
  const recovery =
    draftOrderId && (checkingReview || completingDraft || pendingCompletion.isPending || pendingCompletion.isFetching)
      ? 'checking'
      : reviewBlocked || pendingCompletion.data || pendingCompletion.isError
        ? 'blocked'
        : 'clear';
  const completionPresentation = getOrderCompletionPresentation(
    draftOrder.data && isDraftOrder,
    completeOrder.status,
    completeOrder.error,
    recovery,
  );
  const reportedOrderId =
    completeOrder.error instanceof OrderReconciliationRequired ? completeOrder.error.orderId : undefined;
  const reconciliationOrderId =
    reportedOrderId ?? pendingCompletion.data?.orderId ?? (isDraftOrder ? undefined : draftOrder.data?.id);
  const serverOrderStatus = useReconciliationOrderStatus(
    completionPresentation === 'reconcile' ? reconciliationOrderId : undefined,
  );
  const tendersPosted =
    pendingCompletion.data?.tendersPosted ||
    (completeOrder.error instanceof OrderReconciliationRequired && completeOrder.error.tendersPosted);
  const reconciliationMessage = tendersPosted
    ? 'Payment recording was acknowledged, but order completion is unconfirmed. Check the order before taking another payment.'
    : 'Checkout has no confirmed payment outcome. Check the order and terminal before taking another payment.';

  if (completionPresentation === 'checking') return <CheckoutSkeleton />;

  if (completionPresentation === 'reconcile') {
    return (
      <Layout>
        <Text className="text-4xl">Check payment status</Text>
        <ScrollView
          contentContainerStyle={{
            flexGrow: 1,
            alignItems: 'center',
            justifyContent: 'center',
            gap: 14,
            paddingVertical: 12,
          }}
        >
          <InfoBanner colorScheme="error">{reconciliationMessage}</InfoBanner>
          {reviewStore && <DemoReviewPanel review={reviewStore} />}
          {reconciliationOrderId ? (
            <View className="items-center gap-2">
              <Text selectable>Order ID: {reconciliationOrderId}</Text>
              {serverOrderStatus.isPaused ? (
                <Text>Connect to check the order and payment status.</Text>
              ) : serverOrderStatus.isFetching ? (
                <Text>Checking order and payment status…</Text>
              ) : serverOrderStatus.isFetchedAfterMount && !serverOrderStatus.isError && serverOrderStatus.data ? (
                <>
                  <Text>Order status in Medusa: {serverOrderStatus.data.orderStatus ?? 'Unavailable'}</Text>
                  <Text>Payment status in Medusa: {serverOrderStatus.data.paymentStatus ?? 'Unavailable'}</Text>
                </>
              ) : (
                <Text>Order and payment status unavailable.</Text>
              )}
              <Button
                variant="outline"
                disabled={serverOrderStatus.isFetching || serverOrderStatus.isPaused}
                onPress={() => {
                  serverOrderStatus.refetch();
                }}
              >
                Refresh Medusa status
              </Button>
            </View>
          ) : draftOrderId ? (
            <Text selectable>Draft ID: {draftOrderId}</Text>
          ) : null}
          <Button variant="outline" onPress={() => router.replace('/orders')}>
            View orders
          </Button>
        </ScrollView>
      </Layout>
    );
  }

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
            onPress={() => {
              draftOrder.refetch();
              settings.refetch();
            }}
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
          <Button className="flex-1" disabled>
            Pay
          </Button>
        </View>
      </Layout>
    );
  }

  // A dedicated read-only development screen. Never fall through to card or cash
  // dispatch if a staging URL, token or draft is missing or does not match.
  if (__DEV__ && process.env.EXPO_PUBLIC_HYP_VERIFY === 'true') {
    const source = draftOrder.data;
    const draft = {
      draftId: source.id,
      totalAgorot: orderTotalAgorot,
      currency: 'ILS' as const,
      customerId: source.customer_id ?? source.customer?.id ?? null,
      lines: source.items.map(item => ({
        id: item.id, quantity: item.quantity, unitAgorot: Math.round(item.unit_price * 100),
      })),
    };
    const ready = isDraftOrder && draftCurrencyCode?.toUpperCase() === 'ILS' &&
      !updating && !tenders.length && recovery === 'clear' && pricesReady;
    return (
      <Layout>
        <StagingVerification key={JSON.stringify([draft, ready])} draft={draft} ready={!!ready} />
        <Button variant="outline" onPress={() => router.back()}>חזרה לסל</Button>
      </Layout>
    );
  }

  const promotionItems: TPromotionItem[] = (addedPromotions.data?.promotions ?? []).map((p) => ({
    ...p,
    discount_amount:
      draftOrder.data?.items
        .flatMap((item) => item.adjustments?.filter((adj) => adj.promotion_id === p.id))
        .reduce((acc, adj) => acc + (adj?.amount || 0), 0) || 0,
  }));

  return (
    <>
      {/* Two-panel landscape layout */}
      <View className="flex-1 flex-row gap-4 bg-gray-100 p-4">
        {/* ── Left panel: cart items ── */}
        <View className="flex-1 overflow-hidden rounded-2xl bg-white">
          <View className="px-5 pb-3 pt-5">
            <Text className="text-2xl">Order Items</Text>
          </View>
          <FlashList
            data={draftOrder.data.items}
            extraData={updating}
            renderItem={renderItem}
            ItemSeparatorComponent={() => <View className="mx-5 h-px bg-gray-200" />}
            contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 20 }}
          />
        </View>

        {/* ── Right panel: invoice + payment ── */}
        <View className="w-[42%] overflow-hidden rounded-2xl bg-white">
          {addState === 'verifying' ? (
            <View className="flex-1 items-center justify-center gap-4 px-6">
              <ActivityIndicator size="large" />
              <Text className="text-lg font-semibold" accessibilityLiveRegion="polite">
                Checking the cart…
              </Text>
            </View>
          ) : addState === 'charging' ? (
            <ChargingOverlay
              amount={fmt(chargingAmount)}
              onCancel={() => Alert.alert('Waiting for terminal confirmation')}
            />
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
                {linkedLab && <Text className="text-xs">External terminal · simulation</Text>}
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
                      <Text className="text-sm">{selectedShippingOption?.name ?? 'In-store pickup'}</Text>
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
              {pricesReady &&
                promotionItems.map((p) => (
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
                {cartChanged && isDraftOrder ? (
                  <InfoBanner colorScheme="error">
                    Cart changed after payment started. Review existing payments before taking more or completing the
                    sale.
                  </InfoBanner>
                ) : !updating && !pricesMatch && isDraftOrder ? (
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
                          accessibilityRole="button"
                          accessibilityLabel={`Remove ${tender.method} payment ${fmt(tender.amount)}`}
                          onPress={() => handleRemoveTender(tender)}
                          disabled={completeOrder.isPending || claimBlocked}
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
                      className={`flex-1 items-center justify-center gap-1 rounded-xl border py-4 ${
                        selectedMethod === 'card' ? 'border-black bg-gray-100' : 'border-gray-200'
                      }`}
                    >
                      <Text className="text-2xl">💳</Text>
                      <Text className={`text-sm ${selectedMethod === 'card' ? '' : 'text-gray-400'}`}>Card</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => setSelectedMethod('cash')}
                      className={`flex-1 items-center justify-center gap-1 rounded-xl border py-4 ${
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
                    {amountInput.trim() && remaining > 0 && requestedAmount <= 0 ? (
                      <Text className="mt-1 text-error-500">
                        Enter a positive amount with up to two decimal places.
                      </Text>
                    ) : null}
                    {addTenderCurrencyError ? (
                      <Text className="mt-1 text-error-500">{addTenderCurrencyError}</Text>
                    ) : null}
                  </View>
                </>
              )}

              {claimBlocked && (
                <Text accessibilityLiveRegion="polite" className="mt-2 text-red-600">
                  Payment blocked. Check this sale with the other register before continuing.
                </Text>
              )}
              {/* CTA: Add tender (while settling) → Complete sale (once settled) */}
              {isSettled && tenderCurrencyError ? (
                <Text className="mt-2 text-error-500">{tenderCurrencyError}</Text>
              ) : null}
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
                    disabled={
                      claimBlocked || !isDraftOrder || !pricesReady || completeOrder.isPending || !!tenderCurrencyError
                    }
                    isPending={completeOrder.isPending}
                  >
                    Complete sale
                  </Button>
                ) : (
                  <Button
                    className="flex-1"
                    onPress={handleAddTender}
                    disabled={
                      claimBlocked ||
                      !isDraftOrder ||
                      !pricesReady ||
                      completeOrder.isPending ||
                      !!addTenderCurrencyError ||
                      requestedAmount <= 0
                    }
                  >
                    Add {selectedMethod === 'cash' ? 'cash' : 'card'}
                  </Button>
                )}
              </View>
            </View>
          )}
        </View>
      </View>

      {managerLab &&
        managerTarget &&
        managerTarget.focus === checkoutFocus.current &&
        managerTarget.session === demoSession &&
        managerTarget.tender.demoRef &&
        site &&
        cart?.customer_id && (
          <ManagerRemoval
            key={managerTarget.tender.id}
            context={{
              draft: draftOrderId,
              location: site,
              clerk: user.id,
              customer: cart.customer_id,
              ref: managerTarget.tender.demoRef,
              amount: managerTarget.tender.amount,
            }}
            send={(body) =>
              sdk.client.fetch('/admin/orders/' + draftOrderId + '/pos-demo-manager', {
                method: 'POST',
                headers: { 'X-Pos-Demo-Session': managerTarget.session },
                body,
              })
            }
            onClose={() => setManagerTarget(undefined)}
            onApproved={(id) => {
              setManagerTarget(undefined);
              if (checkoutFocus.current === managerTarget.focus) void handleRemoveTender(managerTarget.tender, id);
            }}
          />
        )}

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
                <Text className={`text-sm ${!shippingOptionId ? 'font-medium' : ''}`}>In-store pickup</Text>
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

      <Dialog
        visible={completionPresentation === 'confirmed' && pathName === `/checkout/${draftOrderId}`}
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
        {receiptPrintState === 'printing' ? (
          <Text className="mb-4" accessibilityLiveRegion="polite">
            Waiting for the receipt printer…
          </Text>
        ) : null}
        {receiptPrintState === 'failed' && linkedLab ? (
          <DemoPrinter
            key={draftOrderId}
            source={{
              sale: draftOrderId,
              clerk: user.id,
              location: site ?? '',
              customer: draftOrder.data.customer_id ?? '',
              amount: orderTotalAgorot,
            }}
          />
        ) : receiptPrintState === 'failed' ? (
          <InfoBanner colorScheme="error" className="mb-4">
            Receipt printing could not be confirmed. Check the printer and use Orders to find the completed sale. Do not
            take payment again.
          </InfoBanner>
        ) : null}
        {!isDraftOrder && (
          <Button
            className="mb-2"
            onPress={() => {
              router.replace('/orders');
              router.push({
                pathname: '/orders/[orderId]',
                params: {
                  orderId: draftOrder.data.id,
                  orderNumber: draftOrder.data.display_id,
                  orderDate: formatDate(draftOrder.data.created_at),
                },
              });
            }}
          >
            View Order
          </Button>
        )}
        <Button variant="outline" onPress={() => router.replace('/products')}>
          Back to shop
        </Button>
      </Dialog>
    </>
  );
}
