import { pilotProducts } from '../../utils/inventory/pilotCatalog';

type Product = (typeof pilotProducts)[number];
export type Quantities = Readonly<Record<string, number>>;

const productsById = new Map(pilotProducts.map(product => [product.id, product] as const));
const normalize = (value: string) => value.trim().toLowerCase();

export function lookup(input: string) {
  const term = normalize(input);
  if (!term) return { products: pilotProducts, exact: false };
  const matches = pilotProducts.filter(item => [item.sku, item.barcode].some(code => normalize(code) === term));
  if (matches.length) return { products: matches, exact: true };
  const products = pilotProducts.filter(item =>
    [item.name, item.category, item.sku, item.barcode].some(field => normalize(field).includes(term)),
  );
  return { products, exact: false };
}

export function changeQuantity(current: Quantities, product: Product, delta: 1 | -1, available: number): Quantities {
  const quantity = (current[product.id] ?? 0) + delta;
  if (quantity < 0 || (delta > 0 && (!Number.isSafeInteger(available) || quantity > available))) return current;
  const next = { ...current };
  if (quantity === 0) delete next[product.id];
  else next[product.id] = quantity;
  return next;
}

export function quote(customerId: string, quantities: Quantities) {
  const lines = Object.keys(quantities).sort().map(id => {
    const product = productsById.get(id);
    if (!product) throw new Error('Unknown pilot product');
    return { id, quantity: quantities[id], unitAgorot: product.unitAgorot };
  });
  return {
    lines,
    cartKey: JSON.stringify([customerId, lines]),
    totalAgorot: lines.reduce((sum, item) => sum + item.quantity * item.unitAgorot, 0),
    units: lines.reduce((sum, item) => sum + item.quantity, 0),
    products: lines.map(item => productsById.get(item.id)!),
  };
}
