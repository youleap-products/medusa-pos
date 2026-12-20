import { useAuthenticated, useMedusaSdk } from '@/contexts/auth';
import {
  isLocationLinkedToChannel,
  isStockProductInChannel,
  readMedusaLocationStock,
} from '@/utils/inventory/location-stock';
import { useQuery } from '@tanstack/react-query';

export function useLocationStock(
  productId: string,
  productTitle: string,
  selection: Record<string, string>,
  variantId?: string,
  location?: { id: string; name: string; salesChannelId: string },
) {
  const sdk = useMedusaSdk();
  const { medusaUrl, user } = useAuthenticated();

  const { id: locationId, name: locationName, salesChannelId } = location ?? {};

  return useQuery({
    queryKey: [
      'location-stock',
      medusaUrl,
      user.id,
      productId,
      productTitle,
      variantId,
      selection,
      locationId,
      salesChannelId,
      locationName,
    ],
    enabled: !!productId && !!productTitle && !!variantId && !!locationId && !!salesChannelId && !!locationName,
    retry: false,
    queryFn: async () => {
      if (!productId || !variantId || !locationId || !salesChannelId || !locationName) {
        return { status: 'unconfirmed' } as const;
      }

      // An admin product page can still be open after the product leaves the register channel.
      const [{ stock_location }, inChannel] = await Promise.all([
        sdk.admin.stockLocation.retrieve(locationId, {
          fields: 'id,name,sales_channels.id,sales_channels.is_disabled',
        }),
        isStockProductInChannel(productId, salesChannelId, (query) => sdk.admin.product.list(query), productTitle),
      ]);
      if (!inChannel || !isLocationLinkedToChannel(stock_location, locationId, salesChannelId, locationName)) {
        return { status: 'unconfirmed' } as const;
      }

      return readMedusaLocationStock(
        productId,
        variantId,
        locationId,
        selection,
        async (id) => {
          const { variants, count } = await sdk.admin.productVariant.list({
            id,
            fields:
              'id,product_id,options.option_id,options.value,manage_inventory,' +
              'inventory_items.variant_id,inventory_items.inventory_item_id,inventory_items.required_quantity',
            limit: 2,
          });
          return count === 1 ? variants : [];
        },
        async (inventoryItemId, configuredLocationId) => {
          const { inventory_levels, count } = await sdk.admin.inventoryItem.listLevels(inventoryItemId, {
            location_id: configuredLocationId,
            fields: 'inventory_item_id,location_id,stocked_quantity,reserved_quantity,available_quantity',
            limit: 2,
          });
          return count === 1 ? inventory_levels : [];
        },
      );
    },
  });
}
