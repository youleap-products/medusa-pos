import type { AdminInventoryLevel, AdminProductListParams, AdminProductVariant } from '@medusajs/types';
import type { UseQueryResult } from '@tanstack/react-query';

export type LocationStock = { status: 'reported'; units: number } | { status: 'unconfirmed' };

type StockQuery<T> = Pick<
  UseQueryResult<T>,
  'isFetchedAfterMount' | 'isFetching' | 'isPaused' | 'isSuccess' | 'data'
>;

function isCurrentStockQuery(query: StockQuery<unknown>, isRestoring: boolean) {
  return !isRestoring && query.isFetchedAfterMount && !query.isFetching && !query.isPaused && query.isSuccess;
}

function isStockId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

// A cached product can map the same choices to a variant that has since changed.
export function isCurrentStockProduct(
  query: StockQuery<{ product: { id: string } }>,
  productId: string,
  isRestoring: boolean,
) {
  return (
    isCurrentStockQuery(query, isRestoring) &&
    isStockId(productId) &&
    query.data?.product?.id === productId
  );
}

type StockProduct = { id: string; title?: string };
type StockChannel = { id: string; is_disabled: boolean };

type RegisterSettings = {
  configured_sales_channel_id?: string | null;
  sales_channel?: StockChannel | null;
  configured_stock_location_id?: string | null;
  stock_location?: { id: string; name: string } | null;
} | null;

export function getStockLocation(settings: StockQuery<RegisterSettings>, isRestoring: boolean) {
  // A fresh inventory response for a cached register location can still describe the wrong branch.
  if (!isCurrentStockQuery(settings, isRestoring)) {
    return undefined;
  }

  const configuredId = settings.data?.configured_stock_location_id;
  const location = settings.data?.stock_location;
  if (!isStockId(configuredId)) {
    return undefined;
  }

  const salesChannelId = settings.data?.configured_sales_channel_id;
  const channel = settings.data?.sales_channel;
  if (!isStockId(salesChannelId) || channel?.id !== salesChannelId || channel.is_disabled !== false) {
    return undefined;
  }

  if (location?.id !== configuredId || typeof location.name !== 'string' || !location.name.trim()) {
    return undefined;
  }

  return { id: location.id, name: location.name, salesChannelId };
}

// Setup selects channel and location separately. Their link alone cannot confirm RMS pickup eligibility.
export function isLocationLinkedToChannel(
  location: { id: string; name: string; sales_channels?: StockChannel[] } | null | undefined,
  locationId: string,
  salesChannelId: string,
  locationName: string,
) {
  // The register settings and the live warehouse read can straddle a location rename.
  if (location?.id !== locationId || location.name !== locationName || !Array.isArray(location.sales_channels)) {
    return false;
  }

  const links = location.sales_channels.filter((channel) => channel?.id === salesChannelId);
  return links.length === 1 && links[0].is_disabled === false;
}

export async function isStockProductInChannel(
  productId: string,
  salesChannelId: string,
  listProducts: (query: AdminProductListParams) => Promise<{ products: StockProduct[]; count: number }>,
  productTitle: string,
) {
  if (typeof productTitle !== 'string' || !productTitle.trim()) {
    return false;
  }

  const { products, count } = await listProducts({
    id: [productId],
    sales_channel_id: salesChannelId,
    fields: 'id,title',
    limit: 2,
  });
  // Do not label a live count with a stale product name after a catalog edit.
  return (
    count === 1 && products.length === 1 && products[0]?.id === productId && products[0].title === productTitle
  );
}

type StockDraft = {
  draft_order: {
    sales_channel_id?: string | null;
    items?: { variant_id?: string | null; quantity: number }[] | null;
  };
} | null;

// A draft can survive a register channel change and contain several lines for one variant.
export function getStockDemand(
  query: StockQuery<StockDraft>,
  isRestoring: boolean,
  salesChannelId: string,
  variantId: string,
  quantity: number,
  pendingDraftEdits = 0,
) {
  // Optimistic edits change the cached quantity while the draft query can still report success.
  if (pendingDraftEdits !== 0) {
    return undefined;
  }

  if (!isCurrentStockQuery(query, isRestoring) || !Number.isSafeInteger(quantity) || quantity <= 0) {
    return undefined;
  }

  // Only an explicit null from useCurrentDraftOrder means there is no active draft.
  if (query.data === null) {
    return quantity;
  }

  const draft = query.data?.draft_order;
  if (!draft || draft.sales_channel_id !== salesChannelId || !Array.isArray(draft.items)) {
    return undefined;
  }

  let total = quantity;
  for (const item of draft.items) {
    if (!isStockId(item?.variant_id)) {
      return undefined;
    }
    if (item.variant_id === variantId) {
      if (!Number.isSafeInteger(item.quantity) || item.quantity <= 0) {
        return undefined;
      }
      total += item.quantity;
    }
  }
  return Number.isSafeInteger(total) ? total : undefined;
}

type LocationStockDisplay =
  | { status: 'checking' }
  | { status: 'unconfirmed' }
  | { status: 'reported'; units: number; exceedsStock: boolean };

export function getLocationStockDisplay(
  query: StockQuery<LocationStock>,
  isRestoring: boolean,
  quantity: number | undefined,
): LocationStockDisplay {
  if (isRestoring || query.isFetching) {
    return { status: 'checking' };
  }

  if (quantity === undefined || !Number.isSafeInteger(quantity) || quantity <= 0) {
    return unconfirmed;
  }

  if (isCurrentStockQuery(query, isRestoring) && query.data?.status === 'reported') {
    return { ...query.data, exceedsStock: quantity > query.data.units };
  }

  return unconfirmed;
}

type StockVariantSelection =
  | { status: 'incomplete' }
  | { status: 'unconfirmed' }
  | { status: 'matched'; variantId: string };

type StockVariantOption = { option_id?: string | null; value: string };

export function resolveStockVariant(
  options: readonly { id: string }[],
  variants: readonly { id: string; options?: StockVariantOption[] | null }[],
  selection: Record<string, string>,
): StockVariantSelection {
  if (!options.every((option) => isStockId(option?.id))) {
    return { status: 'unconfirmed' };
  }

  if (!options.every((option) => Object.prototype.hasOwnProperty.call(selection, option.id))) {
    return { status: 'incomplete' };
  }

  if (
    !options.every((option) => typeof selection[option.id] === 'string' && selection[option.id].trim()) ||
    Object.keys(selection).length !== options.length ||
    new Set(options.map((option) => option.id)).size !== options.length
  ) {
    return { status: 'unconfirmed' };
  }

  const [match, secondMatch] = variants.filter((variant) =>
    options.every((option) =>
      variant.options?.some(
        (candidate) => candidate.option_id === option.id && candidate.value === selection[option.id],
      ),
    ),
  );
  return match &&
    isStockId(match.id) &&
    !secondMatch &&
    (match.options?.length ?? 0) === options.length &&
    !variants.some((variant) => variant !== match && variant.id === match.id)
    ? { status: 'matched', variantId: match.id }
    : { status: 'unconfirmed' };
}

type InventoryVariant = Pick<AdminProductVariant, 'id' | 'product_id' | 'manage_inventory' | 'inventory_items'> & {
  options?: StockVariantOption[] | null;
};
type LocationLevel = Pick<
  AdminInventoryLevel,
  'inventory_item_id' | 'location_id' | 'available_quantity' | 'stocked_quantity' | 'reserved_quantity'
>;

const unconfirmed = { status: 'unconfirmed' } as const;

// Scale the decimal values before dividing. Binary division can round a complete unit down (0.3 / 0.1).
function decimalParts(value: number) {
  const [mantissa, exponent = '0'] = value.toString().split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return { digits: whole + fraction, scale: fraction.length - Number(exponent) };
}

function scaledQuantities(...values: number[]) {
  const parts = values.map(decimalParts);
  const scale = Math.max(0, ...parts.map((part) => part.scale));
  return parts.map((part) => Number(part.digits + '0'.repeat(scale - part.scale)));
}

function completeUnits(level: LocationLevel, required: number): number | null {
  const { stocked_quantity: stocked, reserved_quantity: reserved, available_quantity: available } = level;
  if (available === null || ![stocked, reserved, available].every(Number.isFinite) || reserved < 0) {
    return null;
  }

  // Cross-check the location balance used by RMS. Medusa's available quantity already excludes reservations.
  const [onHand, held, net] = scaledQuantities(stocked, reserved, available);
  if (![onHand, held, net].every(Number.isSafeInteger) || onHand - held !== net) {
    return null;
  }

  const [stockUnits, componentUnits] = scaledQuantities(Math.max(0, available), required);
  if (!Number.isSafeInteger(stockUnits) || !Number.isSafeInteger(componentUnits)) {
    return null;
  }

  return Math.floor(stockUnits / componentUnits);
}

export async function readMedusaLocationStock(
  productId: string,
  variantId: string,
  locationId: string,
  selection: Record<string, string>,
  listVariants: (variantId: string) => Promise<InventoryVariant[]>,
  listLevels: (inventoryItemId: string, locationId: string) => Promise<LocationLevel[]>,
): Promise<LocationStock> {
  if (!isStockId(productId) || !isStockId(variantId) || !isStockId(locationId)) {
    return unconfirmed;
  }

  const [variant, ...otherVariants] = await listVariants(variantId);
  const items = variant?.inventory_items;
  if (
    otherVariants.length ||
    variant?.id !== variantId ||
    variant.product_id !== productId ||
    variant.manage_inventory !== true ||
    !Array.isArray(items) ||
    !items.length
  ) {
    return unconfirmed;
  }

  // A catalog edit can keep the same variant ID but change its size or color while the page is open.
  const options = Object.keys(selection).map((id) => ({ id }));
  if (!Array.isArray(variant.options) || resolveStockVariant(options, [variant], selection).status !== 'matched') {
    return unconfirmed;
  }

  const requirements = new Map<string, number>();
  for (const item of items) {
    const quantity = item?.required_quantity;
    if (
      !isStockId(item?.inventory_item_id) ||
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
      if (otherLevels.length || level?.location_id !== locationId || level.inventory_item_id !== inventoryItemId) {
        return null;
      }

      return completeUnits(level, quantity);
    }),
  );

  const confirmedUnits = units.filter((available): available is number => available !== null);
  return confirmedUnits.length === units.length
    ? { status: 'reported', units: Math.min(...confirmedUnits) }
    : unconfirmed;
}
