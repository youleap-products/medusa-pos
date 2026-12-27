import { useAddToDraftOrder, useCurrentDraftOrder } from '@/api/hooks/draft-orders';
import { useLocationStock } from '@/api/hooks/location-stock';
import { useProduct } from '@/api/hooks/products';
import { ProductDetailsSkeleton } from '@/components/skeletons/ProductDetailsSkeleton';
import { BottomSheet } from '@/components/ui/BottomSheet';
import { PosAction } from '@/components/pos/PosAction';
import { OptionPicker } from '@/components/ui/OptionPicker';
import { QuantityPicker } from '@/components/ui/QuantityPicker';
import { Text } from '@/components/ui/Text';
import { useSettings } from '@/contexts/settings';
import {
  getLocationStockDisplay,
  getStockDemand,
  getStockLocation,
  isCurrentStockProduct,
  resolveStockVariant,
} from '@/utils/inventory/location-stock';
import { AdminProductImage } from '@medusajs/types';
import { useIsMutating, useIsRestoring } from '@tanstack/react-query';
import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import * as React from 'react';
import { Image, ScrollView, View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';
import Carousel, { CarouselRenderItem, ICarouselInstance, Pagination } from 'react-native-reanimated-carousel';
import { useSafeAreaFrame } from 'react-native-safe-area-context';

const ProductImagesCarousel: React.FC<{ images: AdminProductImage[] }> = ({ images }) => {
  const windowDimensions = useSafeAreaFrame();
  const carouselRef = React.useRef<ICarouselInstance>(null);
  const progress = useSharedValue<number>(0);
  const scrollOffsetValue = useSharedValue<number>(0);
  const [width, setWidth] = React.useState<number>(windowDimensions.width);

  // Calculate height based on width with 4:3 aspect ratio
  const height = Math.round(width * 0.75);

  const renderItem = React.useCallback<CarouselRenderItem<AdminProductImage>>(({ item }) => {
    return <Image source={{ uri: item.url }} className="h-full w-full object-cover" />;
  }, []);

  const onPressPagination = React.useCallback(
    (index: number) => {
      carouselRef.current?.scrollTo({
        count: index - progress.value,
        animated: true,
      });
    },
    [progress],
  );

  return (
    <View
      className="w-full"
      onLayout={(event) => {
        event.target.measure((x, y, width) => {
          setWidth(width);
        });
      }}
    >
      <Carousel
        ref={carouselRef}
        loop={true}
        width={width}
        height={height}
        snapEnabled={true}
        pagingEnabled={true}
        autoPlayInterval={2000}
        data={images}
        defaultScrollOffsetValue={scrollOffsetValue}
        style={{ width: '100%' }}
        onConfigurePanGesture={(gestureChain) => {
          gestureChain.activeOffsetY([-5, 5]);
        }}
        renderItem={renderItem}
        onProgressChange={progress}
      />

      <Pagination.Basic
        progress={progress}
        data={images.map((item) => item.url)}
        dotStyle={{
          width: (width - 32) / images.length,
          height: 1.5,
          backgroundColor: '#B5B5B5',
        }}
        activeDotStyle={{
          overflow: 'hidden',
          backgroundColor: '#1B1B1B',
        }}
        containerStyle={{
          position: 'absolute',
          bottom: 16,
          left: 16,
          right: 16,
        }}
        horizontal
        onPress={onPressPagination}
      />
    </View>
  );
};

const ProductDetails: React.FC<{ animateOut: (callback?: () => void) => void }> = ({ animateOut }) => {
  const settings = useSettings();
  const [quantity, setQuantity] = React.useState(1);
  const [selectedOptions, setSelectedOptions] = React.useState<Record<string, string>>({});

  const params = useLocalSearchParams<{
    productId: string;
    productName: string;
  }>();
  const { productId, productName } = params;
  const productQuery = useProduct(productId);
  const product = productQuery.data?.product;
  const selectedVariant = product?.variants?.find((variant) => {
    return Object.entries(selectedOptions).every(([optionId, value]) =>
      variant.options?.some((option) => option.option_id === optionId && option.value === value),
    );
  });
  const isRestoring = useIsRestoring();
  const stockSelection = isCurrentStockProduct(productQuery, productId, isRestoring)
    ? resolveStockVariant(product?.options ?? [], product?.variants ?? [], selectedOptions)
    : ({ status: 'unconfirmed' } as const);
  const stockLocation = getStockLocation(settings, isRestoring);
  const draft = useCurrentDraftOrder();
  const pendingDraftEdits = useIsMutating({ mutationKey: ['draft-order'] });
  const variantId = stockSelection.status === 'matched' ? stockSelection.variantId : undefined;
  const demand =
    variantId && stockLocation
      ? getStockDemand(draft, isRestoring, stockLocation.salesChannelId, variantId, quantity, pendingDraftEdits)
      : undefined;
  const locationStock = useLocationStock(
    productId,
    product?.title ?? '',
    selectedOptions,
    demand === undefined ? undefined : variantId,
    stockLocation,
  );
  const stockDisplay =
    isRestoring || settings.isFetching || productQuery.isFetching || draft.isFetching
      ? ({ status: 'checking' } as const)
      : getLocationStockDisplay(locationStock, isRestoring, demand);
  const addToDraftOrder = useAddToDraftOrder({
    onError: (error) => {
      console.error('Error adding items to draft order:', error);
    },
  });

  React.useEffect(() => {
    if (productQuery.data) {
      const firstVariant = productQuery.data.product.variants?.[0];

      if (firstVariant) {
        const initialOptions =
          firstVariant.options?.reduce(
            (acc, option) => {
              if (option.value && option.option_id) {
                acc[option.option_id] = option.value;
              }
              return acc;
            },
            {} as Record<string, string>,
          ) ?? {};

        setSelectedOptions(initialOptions);
      }
    }
  }, [productQuery.data]);

  if (productQuery.isLoading) {
    return <ProductDetailsSkeleton />;
  }

  if (productQuery.isError) {
    return (
      <View className="flex-1 items-center justify-center p-6">
        <Text className="text-center text-lg">לא ניתן לטעון פרטי מוצר</Text>
      </View>
    );
  }

  if (!productQuery.data) {
    return (
      <View className="flex-1 items-center justify-center p-6">
        <Text className="text-center text-lg">המוצר לא נמצא</Text>
      </View>
    );
  }

  const currencyCode = settings.data?.region?.currency_code || 'eur';
  const price = selectedVariant?.prices?.find((price) => price.currency_code === currencyCode);

  return (
    <ScrollView showsVerticalScrollIndicator={false} contentContainerClassName="pb-safe-offset-6">
      {/* Responsive layout: single column on mobile, two columns on tablet */}
      <View className="md:flex-row md:gap-6" style={{ direction: 'rtl' }}>
        {/* Image carousel - full width on mobile, half width on tablet */}
        <View className="mb-6 w-full max-w-xl overflow-hidden rounded-2xl bg-pos-canvas md:flex-1">
          {productQuery.data.product.images && productQuery.data.product.images.length ? (
            <ProductImagesCarousel images={productQuery.data.product.images} />
          ) : (
            <View className="flex-1 items-center justify-center bg-gray-300">
              <Text className="text-gray-500">אין תמונה</Text>
            </View>
          )}
        </View>

        {/* Product info - full width on mobile, half width on tablet */}
        <View className="md:flex-1">
          <View className="mb-4 flex-row items-center justify-between">
            <Text className="flex-1 text-right text-xl font-bold text-pos-ink">{product?.title || productName}</Text>
            {price && (
              <View className="flex-row">
                {/* TODO: show discounted price */}
                {/* <Text className="text-[#888] line-through mt-1.5">€50</Text> */}
                <View className="items-end">
                  <Text className="text-xl">
                    {price.amount.toLocaleString(undefined, {
                      style: 'currency',
                      currency: price.currency_code,
                      currencyDisplay: 'narrowSymbol',
                    })}
                  </Text>
                  {/* TODO: show taxes if needed */}
                  {/* <Text className="text-xs text-gray-400 font-light">
                      Taxes: €0.99
                    </Text> */}
                </View>
              </View>
            )}
          </View>

          <Text className="mb-6 text-right text-sm text-pos-muted">{productQuery.data.product.description}</Text>

          {/* Product options - moved to second column on tablet */}
          {productQuery.data.product.options && (
            <View className="mb-4 gap-6">
              {productQuery.data.product.options.map((option) => (
                <OptionPicker
                  key={option.id}
                  label={option.title}
                  values={(option.values ?? []).map((value) => ({
                    id: value.id,
                    value: value.value,
                    className: productQuery.data.product.variants?.some((variant) => {
                      const newSelectedOptions = {
                        ...selectedOptions,
                        [option.id]: value.value,
                      };

                      return Object.entries(newSelectedOptions).every(([optionId, optionValue]) =>
                        variant.options?.some(
                          (variantOption) =>
                            variantOption.option_id === optionId && variantOption.value === optionValue,
                        ),
                      );
                    })
                      ? undefined
                      : 'opacity-50',
                  }))}
                  onValueChange={(value) => {
                    setSelectedOptions((prev) => ({
                      ...prev,
                      [option.id]: value.value,
                    }));
                  }}
                  selectedValue={selectedOptions[option.id]}
                />
              ))}
            </View>
          )}

          {/* TODO: add support for fashion starter colors */}
          {/* <ColorPicker
              selectedColor={selectedColor}
              onColorChange={setSelectedColor}
              colors={[
                { name: 'Black', value: '#000000' },
                { name: 'White', value: '#FFFFFF' },
                { name: 'Navy', value: '#1E3A8A' },
                { name: 'Gray', value: '#6B7280' },
                { name: 'Red', value: '#DC2626' },
              ]}
              className="mb-6"
            />

            <SizePicker
              selectedSize={selectedSize}
              onSizeChange={setSelectedSize}
              sizes={['XS', 'S', 'M', 'L', 'XL']}
              className="mb-4"
            /> */}

          {stockSelection.status !== 'incomplete' && (
            <View className="mb-4 rounded-xl border border-pos-border bg-pos-canvas p-3">
              <Text accessibilityLiveRegion="polite">
                {stockDisplay.status === 'checking'
                  ? 'Checking stock at the register location…'
                  : stockDisplay.status === 'reported'
                    ? `Medusa reports ${stockDisplay.units} ${stockDisplay.units === 1 ? 'unit' : 'units'} at ${stockLocation?.name || 'the register location'}.`
                    : 'Stock at the register location could not be confirmed.'}
              </Text>
              {stockDisplay.status === 'reported' && stockDisplay.exceedsStock && (
                <Text accessibilityLiveRegion="polite" className="text-sm text-error-500">
                  This would bring the cart total for this variant to {demand} {demand === 1 ? 'unit' : 'units'},
                  exceeding the reported stock. Review the quantity before adding.
                </Text>
              )}
              <Text className="text-sm text-gray-500">Pickup availability is unconfirmed.</Text>
            </View>
          )}

          {/* Quantity and Add to Cart - moved to second column on tablet */}
          <View className="flex-row items-center gap-4">
            <QuantityPicker touch locale="he" quantity={quantity} onQuantityChange={setQuantity} min={1} variant="ghost" />

            <PosAction
              className="flex-1"
              disabled={!selectedVariant}
              isPending={addToDraftOrder.isPending}
              onPress={() => {
                if (!selectedVariant) {
                  return;
                }

                addToDraftOrder.mutate(
                  {
                    items: [
                      {
                        quantity,
                        variant_id: selectedVariant.id,
                      },
                    ],
                  },
                  {
                    onSuccess: () => {
                      animateOut();
                      router.dismissTo('/(tabs)/cart');
                    },
                  },
                );
              }}
            >
              הוספה לסל
            </PosAction>
          </View>
        </View>
      </View>
    </ScrollView>
  );
};

export default function ProductDetailsScreen() {
  const [visible, setVisible] = React.useState(false);

  useFocusEffect(
    React.useCallback(() => {
      setVisible(false);

      const timeoutId = setTimeout(() => {
        requestAnimationFrame(() => {
          setVisible(true);
        });
      }, 100);

      return () => {
        clearTimeout(timeoutId);
      };
    }, []),
  );

  const renderContent = React.useCallback(({ animateOut }: { animateOut: (callback?: () => void) => void }) => {
    return <ProductDetails animateOut={animateOut} />;
  }, []);

  return (
    <BottomSheet visible={visible} onClose={() => router.back()} showCloseButton={false} dismissOnOverlayPress>
      {renderContent}
    </BottomSheet>
  );
}
