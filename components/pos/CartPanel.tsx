import {
  DRAFT_ORDER_DEFAULT_CUSTOMER_EMAIL,
  useCancelDraftOrder,
  useCurrentDraftOrder,
  useUpdateDraftOrderItem,
} from '@/api/hooks/draft-orders';
import { ShoppingCart } from '@/components/icons/shopping-cart';
import { Trash2 } from '@/components/icons/trash-2';
import { UserRound } from '@/components/icons/user-round';
import { PosAction } from '@/components/pos/PosAction';
import { LinePrice, PriceBreakdown } from '@/components/SourcePrice';
import { Prompt } from '@/components/ui/Prompt';
import { QuantityPicker } from '@/components/ui/QuantityPicker';
import { Text } from '@/components/ui/Text';
import { useSettings } from '@/contexts/settings';
import { AdminOrderLineItem } from '@medusajs/types';
import { FlashList, ListRenderItem } from '@shopify/flash-list';
import { useIsMutating } from '@tanstack/react-query';
import { router } from 'expo-router';
import * as React from 'react';
import { ActivityIndicator, Image, Pressable, View } from 'react-native';

type DraftOrderItemProps = {
  item: AdminOrderLineItem;
  onRemove: (item: AdminOrderLineItem) => void;
  currency?: string;
  updating: boolean;
};

function DraftOrderItem({ item, onRemove, currency, updating }: DraftOrderItemProps) {
  const updateDraftOrderItem = useUpdateDraftOrderItem();
  const thumbnail = item.thumbnail || item.product?.thumbnail || item.product?.images?.[0]?.url;

  return (
    <View className="gap-3 border-b border-pos-border py-3">
      <View className="flex-row items-start gap-3">
        <View className="h-14 w-14 items-center justify-center overflow-hidden rounded-xl bg-pos-canvas">
          {thumbnail ? (
            <Image source={{ uri: thumbnail }} className="h-full w-full" resizeMode="cover" />
          ) : (
            <ShoppingCart size={20} color="#697586" />
          )}
        </View>
        <View className="flex-1 gap-1">
          <Text className="text-right font-semibold text-pos-ink">{item.product_title}</Text>
          {item.variant?.options?.map((option) => (
            <Text key={option.id} className="text-right text-xs text-pos-muted">
              {option.option?.title || option.option_id}: {option.value}
            </Text>
          ))}
        </View>
        <LinePrice item={item} currency={currency} updating={updating} locale="he" />
      </View>
      <View className="flex-row items-center justify-between">
        <QuantityPicker
          touch
          locale="he"
          quantity={item.quantity}
          max={item.variant?.inventory_quantity}
          onQuantityChange={(quantity) =>
            updateDraftOrderItem.mutate({ id: item.id, update: { quantity } })
          }
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`הסרת ${item.product_title}`}
          className="h-12 w-12 items-center justify-center rounded-xl border border-pos-border"
          onPress={() => onRemove(item)}
        >
          <Trash2 size={18} color="#B42318" />
        </Pressable>
      </View>
    </View>
  );
}

/**
 * The same cart UI is used by the wide workstation and the small-screen tab.
 * Reads/mutations and checkout route intentionally remain the existing draft-order hooks.
 * Do not derive a sale amount from catalog prices; the source order owns the totals.
 */
export function CartPanel() {
  const settings = useSettings();
  const draftOrder = useCurrentDraftOrder();
  const cancelDraftOrder = useCancelDraftOrder();
  const updateDraftOrderItem = useUpdateDraftOrderItem();
  const isUpdatingDraftOrder = useIsMutating({ mutationKey: ['draft-order'], exact: false });
  const [isDialogVisible, setIsDialogVisible] = React.useState(false);

  const onItemRemove = React.useCallback(
    (item: AdminOrderLineItem) => {
      updateDraftOrderItem.mutate({ id: item.id, update: { quantity: 0 } });
    },
    [updateDraftOrderItem],
  );

  const currencyCode =
    draftOrder.data?.draft_order.currency_code ||
    draftOrder.data?.draft_order.region?.currency_code ||
    settings.data?.region?.currency_code;
  const updating = draftOrder.isFetching || isUpdatingDraftOrder > 0;
  const order = draftOrder.data?.draft_order;
  const items = order?.items ?? [];
  const renderItem = React.useCallback<ListRenderItem<AdminOrderLineItem>>(
    ({ item }) => (
      <DraftOrderItem item={item} onRemove={onItemRemove} currency={currencyCode} updating={updating} />
    ),
    [onItemRemove, currencyCode, updating],
  );
  const keyExtractor = React.useCallback((item: AdminOrderLineItem) => item.id, []);
  const customer = order?.customer;
  const customerName = customer?.email === DRAFT_ORDER_DEFAULT_CUSTOMER_EMAIL
    ? 'לקוח מזדמן'
    : customer?.company_name || [customer?.first_name, customer?.last_name].filter(Boolean).join(' ') || customer?.email;
  const paused = draftOrder.fetchStatus === 'paused' || settings.fetchStatus === 'paused';

  return (
    <View className="min-h-0 flex-1 gap-4 rounded-2xl border border-pos-border bg-white p-4" style={{ direction: 'rtl' }}>
      <View className="flex-row items-center justify-between gap-2">
        <Text accessibilityRole="header" className="text-2xl font-bold text-pos-ink">סל המכירה</Text>
        <View className="rounded-full bg-pos-canvas px-3 py-2">
          <Text className="text-xs text-pos-muted">{items.reduce((count, item) => count + item.quantity, 0)} פריטים</Text>
        </View>
      </View>
      {paused && (
        <View className="rounded-xl bg-amber-50 p-3">
          <Text accessibilityLiveRegion="polite" className="text-right text-sm text-pos-warning">
            עדכון הנתונים מושהה. יש לבדוק את החיבור.
          </Text>
        </View>
      )}
      {draftOrder.isLoading || settings.isLoading ? (
        <View className="flex-1 items-center justify-center gap-3">
          <ActivityIndicator color="#2663EB" />
          <Text className="text-sm text-pos-muted">טוען את סל המכירה…</Text>
        </View>
      ) : draftOrder.isError || settings.isError ? (
        <View className="flex-1 items-center justify-center gap-3">
          <Text className="text-center text-pos-danger">לא ניתן לטעון את סל המכירה</Text>
          <PosAction
            tone="secondary"
            onPress={() => { draftOrder.refetch(); settings.refetch(); }}
            isPending={draftOrder.isRefetching || settings.isRefetching}
          >
            ניסיון נוסף
          </PosAction>
        </View>
      ) : !order || !items.length ? (
        <>
          <View className="flex-1 items-center justify-center gap-3">
            <View className="h-16 w-16 items-center justify-center rounded-2xl bg-pos-selected">
              <ShoppingCart size={28} color="#2663EB" />
            </View>
            <Text className="text-lg font-semibold text-pos-ink">הסל ריק</Text>
            <Text className="text-center text-sm text-pos-muted">בחרו מוצר מהקטלוג או סרקו ברקוד</Text>
          </View>
          <View className="gap-3 border-t border-pos-border pt-4">
            <View className="flex-row items-center justify-between">
              <Text className="text-sm text-pos-muted">סה״כ לתשלום</Text>
              <Text className="text-2xl font-bold text-pos-ink">—</Text>
            </View>
            <PosAction disabled>המשך לתשלום</PosAction>
            <PosAction
              tone="secondary"
              onPress={() => cancelDraftOrder.mutate()}
              isPending={cancelDraftOrder.isPending}
              disabled={!order}
            >
              ביטול סל
            </PosAction>
          </View>
        </>
      ) : (
        <>
          <View className="flex-row items-center gap-3 rounded-xl border border-pos-border bg-pos-canvas p-3">
            <UserRound size={20} color="#697586" />
            <View className="flex-1">
              <Text className="text-right text-xs text-pos-muted">לקוח משויך</Text>
              <Text className="text-right font-semibold text-pos-ink">{customerName || 'לא זמין'}</Text>
            </View>
          </View>
          <View className="min-h-0 flex-1">
            <FlashList
              data={items}
              extraData={updating}
              keyExtractor={keyExtractor}
              renderItem={renderItem}
              showsVerticalScrollIndicator={false}
              keyboardDismissMode="on-drag"
            />
          </View>
          <View className="gap-3 border-t border-pos-border pt-4">
            <PriceBreakdown order={order} currency={currencyCode} updating={updating} locale="he" />
            <View className="flex-row items-center justify-between gap-2">
              <Text className="text-base font-semibold text-pos-ink">סה״כ לתשלום</Text>
              {updating ? (
                <View className="h-7 w-1/4 rounded-md bg-pos-canvas" />
              ) : (
                <Text className="text-right text-2xl font-bold text-pos-ink">
                  {currencyCode && typeof order.total === 'number'
                    ? order.total.toLocaleString('he-IL', {
                        style: 'currency',
                        currency: currencyCode,
                        currencyDisplay: 'narrowSymbol',
                      })
                    : '—'}
                </Text>
              )}
            </View>
            <PosAction
              disabled={!order.items.length || draftOrder.isFetching || isUpdatingDraftOrder > 0}
              onPress={() => {
                if (!draftOrder.data?.draft_order.id) return;
                router.push(`/checkout/${draftOrder.data.draft_order.id}`);
              }}
            >
              המשך לתשלום
            </PosAction>
            <PosAction
              tone="danger"
              onPress={() => setIsDialogVisible(true)}
              isPending={cancelDraftOrder.isPending}
              disabled={draftOrder.isFetching || isUpdatingDraftOrder > 0}
            >
              ביטול סל
            </PosAction>
          </View>
        </>
      )}
      <Prompt
        onSubmit={() => cancelDraftOrder.mutate(undefined, { onSettled: () => setIsDialogVisible(false) })}
        onClose={() => setIsDialogVisible(false)}
        title="האם לבטל את סל המכירה?"
        submitText="כן, ביטול סל"
        cancelText="חזרה לסל"
        visible={isDialogVisible}
        showCloseButton={false}
        dismissOnOverlayPress={false}
      />
    </View>
  );
}
