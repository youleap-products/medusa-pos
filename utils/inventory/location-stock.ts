import type { AdminInventoryLevel, AdminProductVariant } from '@medusajs/types';

export type LocationStock = { status: 'reported'; units: number } | { status: 'unconfirmed' };

type InventoryVariant = Pick<AdminProductVariant, 'id' | 'manage_inventory' | 'inventory_items'>;
type LocationLevel = Pick<AdminInventoryLevel, 'inventory_item_id' | 'location_id' | 'available_quantity'>;

const unconfirmed: LocationStock = { status: 'unconfirmed' };

export async function readMedusaLocationStock(
  variantId: string,
  locationId: string,
  listVariants: (variantId: string) => Promise<InventoryVariant[]>,
  listLevels: (inventoryItemId: string, locationId: string) => Promise<LocationLevel[]>,
): Promise<LocationStock> {
  const [variant, ...otherVariants] = await listVariants(variantId);
  const items = variant?.inventory_items;
  if (otherVariants.length || variant?.id !== variantId || !variant.manage_inventory || !items?.length) {
    return unconfirmed;
  }

  const requirements = new Map<string, number>();
  for (const item of items) {
    const quantity = item.required_quantity;
    if (
      !item.inventory_item_id ||
      item.variant_id !== variantId ||
      typeof quantity !== 'number' ||
      !Number.isFinite(quantity) ||
      quantity <= 0 ||
      requirements.has(item.inventory_item_id)
    ) {
      return unconfirmed;
    }
    requirements.set(item.inventory_item_id, quantity);
  }

  const units = await Promise.all(
    Array.from(requirements, async ([inventoryItemId, quantity]) => {
      const [level, ...otherLevels] = await listLevels(inventoryItemId, locationId);
      if (
        otherLevels.length ||
        level?.location_id !== locationId ||
        level.inventory_item_id !== inventoryItemId ||
        typeof level.available_quantity !== 'number' ||
        !Number.isFinite(level.available_quantity)
      ) {
        return null;
      }

      const available = Math.floor(Math.max(0, level.available_quantity) / quantity);
      return Number.isSafeInteger(available) ? available : null;
    }),
  );

  const confirmedUnits = units.filter((available): available is number => available !== null);
  return confirmedUnits.length === units.length
    ? { status: 'reported', units: Math.min(...confirmedUnits) }
    : unconfirmed;
}
