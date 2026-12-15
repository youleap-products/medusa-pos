import type { AdminOrder, AdminOrderLineItem } from '@medusajs/types';

type PriceFields = Pick<AdminOrder, 'total' | 'tax_total' | 'discount_total'>;

// The final total already includes all approved adjustments. Subtotal semantics
// vary between lines and orders. Show the tax breakdown of that exact total.
export function sourcePrice(price: PriceFields) {
  const { total, tax_total: tax, discount_total: savings } = price;
  if (!Number.isFinite(total) || total < 0 || !Number.isFinite(tax) || tax < 0 || tax > total) return null;
  return { total, tax, beforeTax: total - tax, savings: Number.isFinite(savings) && savings > 0 ? savings : null };
}

type Line = PriceFields & Pick<AdminOrderLineItem, 'id' | 'quantity' | 'unit_price'>;
type Snapshot = PriceFields & Pick<AdminOrder, 'id' | 'customer_id' | 'currency_code'> & { items: Line[] };

function matchesPrice(a: PriceFields, b: PriceFields) {
  return (
    sourcePrice(a) !== null &&
    a.total === b.total &&
    a.tax_total === b.tax_total &&
    a.discount_total === b.discount_total
  );
}

// Customer changes are optimistic in the active cart. Checkout uses a separate
// query keyed by draft ID. Do not tender against a mismatched or stale snapshot.
export function sameDraftPrice(route: Snapshot | undefined, cart: Snapshot | undefined) {
  if (
    !route ||
    !cart ||
    !route.id ||
    route.id !== cart.id ||
    route.customer_id === undefined ||
    route.customer_id !== cart.customer_id ||
    !route.currency_code ||
    route.currency_code !== cart.currency_code ||
    !matchesPrice(route, cart) ||
    !route.items?.length ||
    route.items.length !== cart.items?.length
  )
    return false;

  const remaining = new Map(cart.items.map((item) => [item.id, item]));
  return route.items.every((line) => {
    const active = remaining.get(line.id);
    remaining.delete(line.id);
    return (
      !!active &&
      !!line.id &&
      active.quantity === line.quantity &&
      line.unit_price === active.unit_price &&
      matchesPrice(line, active)
    );
  });
}
