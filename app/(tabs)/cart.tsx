import { DemoCheckoutGate } from '@/components/DemoShiftPanel';
import { useAuthenticated } from '@/contexts/auth';
import { demoReview } from '@/utils/payment/demo-review';
import { kv } from '@/utils/storage/kv';
import { draftOrderStorage } from '@/utils/storage';
import { simulatedTerminal } from '@/utils/payment/terminal-setup';
import { allowDemoDelivery } from '@/utils/fulfillment/demo-delivery';
import {
  useCancelDraftOrder,
  useCurrentDraftOrder,
  useUpdateDraftOrderItem,
} from '@/api/hooks/draft-orders';
import { ShoppingCart } from '@/components/icons/shopping-cart';
import { Trash2 } from '@/components/icons/trash-2';
import { InfoBanner } from '@/components/InfoBanner';
import { CartSkeleton } from '@/components/skeletons/CartSkeleton';
import { LinePrice, PriceBreakdown } from '@/components/SourcePrice';
import { SwipeableListItem } from '@/components/SwipeableListItem';
import { Button } from '@/components/ui/Button';
import { Layout } from '@/components/ui/Layout';
import { Prompt } from '@/components/ui/Prompt';
import { QuantityPicker } from '@/components/ui/QuantityPicker';
import { Text } from '@/components/ui/Text';
import { useSettings } from '@/contexts/settings';
import { currentCheckoutRecoveryQuery } from '@/utils/payment/order-completion-query';
import { AdminOrderLineItem } from '@medusajs/types';
import type { FlashListRef } from '@shopify/flash-list';
import { FlashList, ListRenderItem } from '@shopify/flash-list';
import { useIsMutating, useQuery } from '@tanstack/react-query';
import { router, useFocusEffect } from 'expo-router';
import * as React from 'react';
import { Image, Pressable, View } from 'react-native';
import Animated, { SequencedTransition, SlideOutLeft } from 'react-native-reanimated';

const ItemCell = React.forwardRef<Animated.View>((props, ref) => (
  <Animated.View {...props} layout={SequencedTransition} exiting={SlideOutLeft} ref={ref} />
));
ItemCell.displayName = 'ItemCell';

const ItemSeparatorComponent = React.forwardRef<Animated.View>((props, ref) => (
  <Animated.View className="h-hairline bg-gray-200" ref={ref} />
));
ItemSeparatorComponent.displayName = 'ItemSeparatorComponent';

const DraftOrderItem: React.FC<{
  item: AdminOrderLineItem;
  onRemove?: (item: AdminOrderLineItem) => void;
  currency?: string;
  updating: boolean;
}> = ({ item, onRemove, currency, updating }) => {
  const updateDraftOrderItem = useUpdateDraftOrderItem();
  const thumbnail = item.thumbnail || item.product?.thumbnail || item.product?.images?.[0]?.url;

  return (
    <SwipeableListItem
      rightClassName="bg-white"
      rightWidth={80}
      rightContent={
        <View className="h-full w-full flex-1 items-center justify-center p-2">
          <Pressable
            className="h-full w-full flex-1 items-center justify-center rounded-xl bg-error-500"
            onPress={() => onRemove?.(item)}
          >
            <Trash2 size={24} color="white" />
          </Pressable>
        </View>
      }
    >
      <View className="flex-row gap-4 bg-white py-6">
        <View className="h-[5.25rem] w-[5.25rem] overflow-hidden rounded-xl bg-gray-200">
          {thumbnail && <Image source={{ uri: thumbnail }} className="h-full w-full object-cover" />}
        </View>
        <View className="flex-1 flex-col gap-2">
          <Text>{item.product_title}</Text>
          {item.variant?.options && item.variant.options.length > 0 && (
            <View className="flex-row flex-wrap items-center gap-x-2 gap-y-1">
              {item.variant.options.map((option) => (
                <View className="flex-row gap-1" key={option.id}>
                  <Text className="text-sm text-gray-400">{option.option?.title || option.option_id}:</Text>
                  <Text className="text-sm">{option.value}</Text>
                </View>
              ))}
            </View>
          )}
          <QuantityPicker
            quantity={item.quantity}
            max={item.variant?.inventory_quantity}
            onQuantityChange={(quantity) =>
              updateDraftOrderItem.mutate({ id: item.id, update: { quantity } })
            }
            className="self-start"
          />
        </View>
        <LinePrice item={item} currency={currency} updating={updating} />
      </View>
    </SwipeableListItem>
  );
};

export default function CartScreen() {
  const settings = useSettings();
  const draftOrder = useCurrentDraftOrder();
  const checkoutRecovery = useQuery(currentCheckoutRecoveryQuery);
  const { medusaUrl, user } = useAuthenticated();
  const localLab = allowDemoDelivery(simulatedTerminal, process.env.EXPO_PUBLIC_POS_PICKUP_LAB, medusaUrl);
  const site = settings.data?.stock_location?.id;
  const [savedDraft, setSavedDraft] = React.useState<string | null>();
  useFocusEffect(
    React.useCallback(() => {
      if (!localLab) return;
      let current = true;
      setSavedDraft(undefined);
      void draftOrderStorage
        .get()
        .then(async (draft) => {
          const blocked =
            draft &&
            (await demoReview(kv, {
              origin: medusaUrl,
              draft,
              clerk: user.id,
              location: site ?? '',
            }).blocked());
          if (current) setSavedDraft(blocked ? draft : null);
        })
        .catch(() => {
          if (current) setSavedDraft(null);
        });
      return () => {
        current = false;
      };
    }, [localLab, medusaUrl, user.id, site]),
  );
  const cancelDraftOrder = useCancelDraftOrder();
  const updateDraftOrderItem = useUpdateDraftOrderItem();
  const isUpdatingDraftOrder = useIsMutating({ mutationKey: ['draft-order'], exact: false });
  const itemsListRef = React.useRef<FlashListRef<AdminOrderLineItem>>(null);
  const [isDialogVisible, setIsDialogVisible] = React.useState(false);

  const onItemRemove = React.useCallback(
    (item: AdminOrderLineItem) => {
      updateDraftOrderItem.mutate({ id: item.id, update: { quantity: 0 } });
      itemsListRef.current?.prepareForLayoutAnimationRender();
    },
    [updateDraftOrderItem],
  );

  const currencyCode =
    draftOrder.data?.draft_order.currency_code ||
    draftOrder.data?.draft_order.region?.currency_code ||
    settings.data?.region?.currency_code;
  const updating = draftOrder.isFetching || isUpdatingDraftOrder > 0;
  const renderItem = React.useCallback<ListRenderItem<AdminOrderLineItem>>(
    ({ item }) => <DraftOrderItem item={item} onRemove={onItemRemove} currency={currencyCode} updating={updating} />,
    [onItemRemove, currencyCode, updating],
  );

  const keyExtractor = React.useCallback((item: AdminOrderLineItem) => item.id, []);

  if ((localLab && savedDraft === undefined) || checkoutRecovery.isPending || checkoutRecovery.isFetching)
    return <CartSkeleton />;

  const recoveryDraftId = checkoutRecovery.data ?? (localLab ? savedDraft : null);
  if (recoveryDraftId) {
    return (
      <Layout className="pb-6">
        <Text className="text-4xl">Cart</Text>
        <View className="flex-1 items-center justify-center gap-2">
          <InfoBanner colorScheme="error">Check the previous payment before taking another payment.</InfoBanner>
          <Button variant="outline" onPress={() => router.push(`/checkout/${recoveryDraftId}`)}>
            Check payment status
          </Button>
        </View>
      </Layout>
    );
  }

  if (draftOrder.isLoading || settings.isLoading) return <CartSkeleton />;

  if (checkoutRecovery.isError || draftOrder.isError || settings.isError) {
    return (
      <Layout className="pb-6">
        <Text className="text-4xl">Cart</Text>
        <View className="flex-1 items-center justify-center gap-2">
          <InfoBanner variant="ghost" colorScheme="error" className="w-40">
            Failed to load cart
          </InfoBanner>
          <Button
            onPress={() => { checkoutRecovery.refetch(); draftOrder.refetch(); settings.refetch(); }}
            isPending={draftOrder.isRefetching || settings.isRefetching}
            variant="outline"
          >
            Try Again
          </Button>
        </View>
      </Layout>
    );
  }

  if (!draftOrder.data?.draft_order?.items.length) {
    return (
      <Layout className="pb-6">
        <Text className="text-4xl">Cart</Text>
        <View className="flex-1 items-center justify-center gap-1">
          <ShoppingCart size={24} />
          <Text className="text-xl">Your cart is empty</Text>
          <Text className="text-gray-300">Add products to begin</Text>
        </View>
        <View className="flex-row gap-2">
          <Button
            variant="outline"
            className="flex-1"
            onPress={() => cancelDraftOrder.mutate()}
            isPending={cancelDraftOrder.isPending}
            disabled={!draftOrder.data?.draft_order}
          >
            Cancel Cart
          </Button>
          <Button className="flex-1" disabled>Checkout</Button>
        </View>
      </Layout>
    );
  }

  const checkout = (
    <Button
      className="flex-1"
      disabled={!draftOrder.data.draft_order.items.length || draftOrder.isFetching || isUpdatingDraftOrder > 0}
      onPress={() => {
        if (!draftOrder.data?.draft_order.id) return;
        router.push(`/checkout/${draftOrder.data.draft_order.id}`);
      }}
    >
      Checkout
    </Button>
  );

  return (
    <>
      <Layout className="pb-6">
        <Text className="mb-6 text-4xl">Cart</Text>
        <FlashList
          ref={itemsListRef}
          data={draftOrder.data.draft_order.items}
          extraData={updating}
          keyExtractor={keyExtractor}
          renderItem={renderItem}
          ItemSeparatorComponent={ItemSeparatorComponent}
          CellRendererComponent={ItemCell}
          showsVerticalScrollIndicator={false}
          keyboardDismissMode="on-drag"
        />
        <View>
          <View className="mb-4 h-hairline bg-gray-200" />
          <PriceBreakdown order={draftOrder.data.draft_order} currency={currencyCode} updating={updating} />
          <View className="mb-6 mt-2 flex-row justify-between">
            <Text className="text-lg">Total</Text>
            {updating ? (
              <View className="h-7 w-1/4 rounded-md bg-gray-200" />
            ) : (
              <Text className="text-lg">
                {draftOrder.data.draft_order.total?.toLocaleString('en-US', {
                  style: 'currency',
                  currency: currencyCode,
                  currencyDisplay: 'narrowSymbol',
                })}
              </Text>
            )}
          </View>
          <View className="flex-row gap-2">
            <Button
              variant="outline"
              className="flex-1"
              onPress={() => setIsDialogVisible(true)}
              isPending={cancelDraftOrder.isPending}
              disabled={draftOrder.isFetching || isUpdatingDraftOrder > 0}
            >
              Cancel Cart
            </Button>
            {localLab && process.env.EXPO_PUBLIC_POS_SHIFT_LAB === '1' ? (
              <DemoCheckoutGate
                key={JSON.stringify([medusaUrl, user.id, site])}
                clerk={user.id}
                location={site ?? ''}
              >
                {checkout}
              </DemoCheckoutGate>
            ) : (
              checkout
            )}
          </View>
        </View>
      </Layout>

      <Prompt
        onSubmit={() => cancelDraftOrder.mutate(undefined, { onSettled: () => setIsDialogVisible(false) })}
        onClose={() => setIsDialogVisible(false)}
        title="Are you sure you want to cancel the cart?"
        visible={isDialogVisible}
        showCloseButton={false}
        dismissOnOverlayPress={false}
      />
    </>
  );
}
