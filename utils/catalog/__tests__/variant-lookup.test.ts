import type { AdminProduct, AdminProductVariant } from '@medusajs/types';
import { findCatalogVariants, getInitialScanSelection, getScanMatchLabel, VariantLookup } from '../variant-lookup';

const exactLookup: VariantLookup = { input: 'ABC', source: 'camera', salesChannelId: 'channel_1' };

function variant(id: string, productId: string, overrides: Partial<AdminProductVariant> = {}): AdminProductVariant {
  return { id, product_id: productId, ...overrides } as AdminProductVariant;
}

function product(id: string, variants: AdminProductVariant[], title = 'Product'): AdminProduct {
  return { id, title, variants } as AdminProduct;
}

const emptyProducts = async () => ({ products: [], count: 0 });
const emptyVariants = async () => ({ variants: [], count: 0 });

it('retains the exact variant instead of selecting the first variant of the product', async () => {
  const first = variant('v1', 'p1', { barcode: 'other' });
  const scanned = variant('v2', 'p1', { barcode: 'ABC' });

  const matches = await findCatalogVariants(
    exactLookup,
    async () => ({ products: [product('p1', [first, scanned])], count: 1 }),
    emptyVariants,
  );

  expect(matches.map((match) => match.variant.id)).toEqual(['v2']);
  expect(getInitialScanSelection(matches)).toBe('v2');
});

it('gathers matches on later pages and does not preselect a duplicate barcode', async () => {
  const first = variant('v1', 'p1', { barcode: 'ABC' });
  const second = variant('v2', 'p2', { barcode: 'ABC' });

  const matches = await findCatalogVariants(
    exactLookup,
    async ({ offset }) => ({
      products: [offset === 0 ? product('p1', [first]) : product('p2', [second])],
      count: 2,
    }),
    emptyVariants,
  );

  expect(matches.map((match) => match.variant.id)).toEqual(['v1', 'v2']);
  expect(getInitialScanSelection(matches)).toBeNull();
});

it('scopes SKU and prefix matches to the register sales channel without preselecting a prefix', async () => {
  const allowed = variant('v1', 'p1', { sku: 'ABC-10' });
  const otherChannel = variant('v2', 'p2', { sku: 'ABC-20' });
  const lookUpProducts: Parameters<typeof findCatalogVariants>[1] = async (query) => {
    expect(query.sales_channel_id).toBe('channel_1');
    return query.id ? { products: [product('p1', [])], count: 1 } : emptyProducts();
  };

  const matches = await findCatalogVariants(exactLookup, lookUpProducts, async () => ({
    variants: [allowed, otherChannel],
    count: 2,
  }));

  expect(matches.map((match) => match.variant.id)).toEqual(['v1']);
  expect(getInitialScanSelection(matches)).toBeNull();

  const exact = await findCatalogVariants({ ...exactLookup, input: 'ABC-10' }, lookUpProducts, async () => ({
    variants: [allowed, otherChannel],
    count: 2,
  }));
  expect(getInitialScanSelection(exact)).toBe('v1');
});

it('lists named variants for typed input without preselecting one', async () => {
  const ring = variant('v1', 'p1', { title: 'Size 10' });
  const matches = await findCatalogVariants(
    { ...exactLookup, input: ' ring ', source: 'text' },
    async ({ q }) => (q ? { products: [product('p1', [ring], 'Silver Ring')], count: 1 } : emptyProducts()),
    emptyVariants,
  );

  expect(matches.map((match) => match.variant.id)).toEqual(['v1']);
  expect(getInitialScanSelection(matches)).toBeNull();
  expect(getScanMatchLabel(matches[0])).toBe('Silver Ring · Size 10');
});

it('deduplicates matches from exact code and SKU search and allows a later lookup of the same code', async () => {
  const scanned = variant('v1', 'p1', { barcode: 'ABC', sku: 'ABC' });
  const listProducts = async () => ({ products: [product('p1', [scanned])], count: 1 });
  const listVariants = async () => ({ variants: [scanned], count: 1 });

  const first = await findCatalogVariants(exactLookup, listProducts, listVariants);
  const repeated = await findCatalogVariants(exactLookup, listProducts, listVariants);

  expect(first.map((match) => match.variant.id)).toEqual(['v1']);
  expect(repeated).toEqual(first);
});

it('returns no selection or matches for an unknown code', async () => {
  const matches = await findCatalogVariants(exactLookup, emptyProducts, emptyVariants);

  expect(matches).toEqual([]);
  expect(getInitialScanSelection(matches)).toBeNull();
});

it('fails closed when a later page is missing', async () => {
  const first = variant('v1', 'p1', { barcode: 'ABC' });

  await expect(
    findCatalogVariants(
      exactLookup,
      async ({ offset }) => ({ products: offset === 0 ? [product('p1', [first])] : [], count: 2 }),
      emptyVariants,
    ),
  ).rejects.toThrow('catalog returned incomplete results');
});
