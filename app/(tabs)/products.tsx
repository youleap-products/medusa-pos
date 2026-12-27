import { useProducts } from '@/api/hooks/products';
import { CircleAlert } from '@/components/icons/circle-alert';
import { Package } from '@/components/icons/package';
import { ScanBarcode } from '@/components/icons/scan-barcode';
import { CartPanel } from '@/components/pos/CartPanel';
import { PosAction } from '@/components/pos/PosAction';
import { PosSearch } from '@/components/pos/PosSearch';
import { Layout } from '@/components/ui/Layout';
import { Text } from '@/components/ui/Text';
import { useSettings } from '@/contexts/settings';
import { usePosLayout } from '@/hooks/usePosLayout';
import { showErrorToast } from '@/utils/errors';
import { AdminProduct } from '@medusajs/types';
import { useNavigationState } from '@react-navigation/native';
import { FlashList, ListRenderItemInfo } from '@shopify/flash-list';
import { router } from 'expo-router';
import * as React from 'react';
import { Image, TouchableOpacity, View } from 'react-native';

const isPlaceholderProduct = (
  product: AdminProduct | { id: `placeholder_${string}` },
): product is { id: `placeholder_${string}` } => {
  return typeof product.id === 'string' && product.id.startsWith('placeholder_');
};

function ProductPlaceholder() {
  return (
    <View className="m-1.5 gap-3 rounded-2xl border border-pos-border bg-white p-3">
      <View className="aspect-[4/3] rounded-xl bg-pos-canvas" />
      <View className="h-4 rounded-md bg-pos-canvas" />
      <View className="h-5 w-1/2 rounded-md bg-pos-canvas" />
    </View>
  );
}

export default function ProductsScreen() {
  const settings = useSettings();
  const layout = usePosLayout();
  const isProductsTab = useNavigationState((state) => state.routes[state.index]?.name === 'products');
  const numColumns = layout.columns;
  const [searchQuery, setSearchQuery] = React.useState('');
  const productsQuery = useProducts({
    q: searchQuery ? searchQuery : undefined,
    sales_channel_id: settings.data?.sales_channel?.id ?? undefined,
    fields: '+variants.prices.*',
  });

  const handleProductPress = React.useCallback((product: AdminProduct) => {
    router.push({
      pathname: '/product-details',
      params: { productId: product.id, productName: product.title },
    });
  }, []);

  const renderProduct = React.useCallback(
    ({ item }: ListRenderItemInfo<AdminProduct | { id: `placeholder_${string}` }>) => {
      if (isPlaceholderProduct(item)) return <ProductPlaceholder />;

      const thumbnail = item.thumbnail || item.images?.[0]?.url;
      const variantPrices = (item.variants ?? [])
        .flatMap((variant) =>
          variant.prices?.filter((price) => price.currency_code === settings.data?.region?.currency_code),
        )
        .filter((price) => typeof price !== 'undefined');
      const currencyCode = variantPrices[0]?.currency_code ?? undefined;
      const amounts = variantPrices.map((price) => price.amount);
      const minPrice = amounts.length ? Math.min(...amounts) : undefined;
      const maxPrice = amounts.length ? Math.max(...amounts) : undefined;

      return (
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel={item.title}
          accessibilityHint="פתיחת פרטי מוצר ובחירת וריאציה"
          className="m-1.5 min-h-12 gap-3 rounded-2xl border border-pos-border bg-white p-3"
          onPress={() => handleProductPress(item)}
          activeOpacity={0.7}
        >
          <View
            className="aspect-[4/3] items-center justify-center overflow-hidden rounded-xl bg-pos-canvas"
            testID={`product-handle_${item.handle}_image`}
          >
            {thumbnail ? (
              <Image source={{ uri: thumbnail }} className="h-full w-full" resizeMode="contain" />
            ) : (
              <Package size={30} color="#697586" />
            )}
          </View>
          <View className="gap-2">
            <Text className="text-right font-semibold text-pos-ink" numberOfLines={2}>
              {item.title}
            </Text>
            <Text className="text-right font-bold text-pos-primary">
              {amounts.length === 0 || (typeof minPrice !== 'number' && typeof maxPrice !== 'number')
                ? 'מחיר לא זמין'
                : minPrice === maxPrice
                  ? minPrice?.toLocaleString('he-IL', {
                      style: 'currency',
                      currency: currencyCode,
                      currencyDisplay: 'narrowSymbol',
                    })
                  : `${minPrice?.toLocaleString('he-IL', {
                      style: 'currency',
                      currency: currencyCode,
                      currencyDisplay: 'narrowSymbol',
                    })} — ${maxPrice?.toLocaleString('he-IL', {
                      style: 'currency',
                      currency: currencyCode,
                      currencyDisplay: 'narrowSymbol',
                    })}`}
            </Text>
          </View>
        </TouchableOpacity>
      );
    },
    [handleProductPress, settings.data?.region?.currency_code],
  );

  const data = React.useMemo(() => {
    if (productsQuery.isLoading) {
      return Array.from({ length: 8 }, (_, index) => ({
        id: `placeholder_${index + 1}` as const,
      }));
    }

    return productsQuery.data?.pages.flatMap((page) => page.products) || [];
  }, [productsQuery]);

  React.useEffect(() => {
    if (productsQuery.isError) {
      showErrorToast(productsQuery.error);
    }
  }, [productsQuery.error, productsQuery.isError]);

  const storeName = settings.data?.sales_channel?.name;
  const location = settings.data?.stock_location?.name;
  const paused = productsQuery.fetchStatus === 'paused' || settings.fetchStatus === 'paused';

  return (
    <Layout className="bg-pos-canvas pb-4">
      <View style={{ flex: 1, direction: 'ltr', flexDirection: layout.split ? 'row-reverse' : 'column', gap: layout.gutter }}>
        <View className="min-w-0 flex-1 gap-4" style={{ direction: 'rtl' }}>
          <View className="flex-row items-center justify-between gap-3">
            <View className="flex-1 gap-1">
              <Text className="text-right text-sm text-pos-muted">
                {[storeName, location].filter(Boolean).join(' · ') || 'Youleap POS'}
              </Text>
              <Text accessibilityRole="header" className="text-right text-3xl font-bold text-pos-ink">
                מכירה חדשה
              </Text>
            </View>
          </View>
          <View className="flex-row items-center gap-2">
            <PosSearch value={searchQuery} onChangeText={setSearchQuery} placeholder="חיפוש מוצרים…" />
            <PosAction
              tone="secondary"
              accessibilityLabel="פתיחת מסך סריקת ברקוד"
              icon={<ScanBarcode size={20} color="#2663EB" />}
              onPress={() => router.push('/scan')}
            >
              סריקה
            </PosAction>
          </View>
          {paused && (
            <View className="rounded-xl bg-amber-50 p-3">
              <Text accessibilityLiveRegion="polite" className="text-right text-sm text-pos-warning">
                עדכון הקטלוג מושהה. יש לבדוק את החיבור.
              </Text>
            </View>
          )}
          <View className="flex-row items-center justify-between px-1">
            <Text className="text-right text-lg font-semibold text-pos-ink">קטלוג מוצרים</Text>
            {!productsQuery.isLoading && !productsQuery.isError && (
              <Text className="text-sm text-pos-muted">{productsQuery.data?.pages[0]?.count ?? data.length} מוצרים</Text>
            )}
          </View>
          <View className="min-h-0 flex-1">
            <FlashList
              key={`catalog-${numColumns}`}
              data={data}
              numColumns={numColumns}
              renderItem={renderProduct}
              keyExtractor={(item) => item.id}
              refreshing={productsQuery.isRefetching}
              automaticallyAdjustKeyboardInsets
              ListEmptyComponent={
                <View className="items-center justify-center gap-3 py-12">
                  <CircleAlert size={28} color="#697586" />
                  <Text className="text-center text-lg text-pos-ink">
                    {productsQuery.isError ? 'לא ניתן לטעון מוצרים' : 'לא נמצאו מוצרים מתאימים'}
                  </Text>
                  {productsQuery.isError && (
                    <PosAction tone="secondary" onPress={() => productsQuery.refetch()}>
                      ניסיון נוסף
                    </PosAction>
                  )}
                </View>
              }
              ListFooterComponent={
                productsQuery.isFetchingNextPage ? (
                  <View className="flex-row">
                    {Array.from({ length: numColumns }, (_, index) => (
                      <View key={index} className="flex-1"><ProductPlaceholder /></View>
                    ))}
                  </View>
                ) : null
              }
              onRefresh={() => {
                productsQuery.refetch();
              }}
              onEndReached={() => {
                if (productsQuery.hasNextPage && !productsQuery.isFetchingNextPage) {
                  productsQuery.fetchNextPage();
                }
              }}
              showsVerticalScrollIndicator={false}
              keyboardDismissMode="on-drag"
            />
          </View>
        </View>
        {layout.split && (
          <View style={{ width: layout.cartWidth }}>
            {isProductsTab && <CartPanel />}
          </View>
        )}
      </View>
    </Layout>
  );
}
