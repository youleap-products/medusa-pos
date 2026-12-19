import { useAuthenticated, useMedusaSdk } from '@/contexts/auth';
import { readMedusaLocationStock } from '@/utils/inventory/location-stock';
import { useQuery } from '@tanstack/react-query';

export function useLocationStock(productId: string, variantId?: string, locationId?: string) {
  const sdk = useMedusaSdk();
  const { medusaUrl, user } = useAuthenticated();

  return useQuery({
    queryKey: ['location-stock', medusaUrl, user.id, productId, variantId, locationId],
    enabled: !!productId && !!variantId && !!locationId,
    retry: false,
    queryFn: async () => {
      if (!productId || !variantId || !locationId) {
        return { status: 'unconfirmed' } as const;
      }

      return readMedusaLocationStock(
        productId,
        variantId,
        locationId,
        async (id) => {
          const { variants, count } = await sdk.admin.productVariant.list({
            id,
            fields:
              'id,product_id,manage_inventory,inventory_items.variant_id,inventory_items.inventory_item_id,inventory_items.required_quantity',
            limit: 2,
          });
          return count === 1 ? variants : [];
        },
        async (inventoryItemId, configuredLocationId) => {
          const { inventory_levels, count } = await sdk.admin.inventoryItem.listLevels(inventoryItemId, {
            location_id: configuredLocationId,
            fields: 'inventory_item_id,location_id,available_quantity',
            limit: 2,
          });
          return count === 1 ? inventory_levels : [];
        },
      );
    },
  });
}
