import type {
  AdminProduct,
  AdminProductListParams,
  AdminProductVariant,
  AdminProductVariantParams,
} from '@medusajs/types';

export type VariantLookup = { input: string; source: 'camera' | 'text'; salesChannelId: string };

export type VariantMatch = {
  product: Pick<AdminProduct, 'id' | 'title'>;
  variant: AdminProductVariant;
  exactCode: boolean;
};

export class CatalogLookupError extends Error {}

const PAGE_SIZE = 50;
const MAX_PAGES = 10;

type ProductPage = { products: AdminProduct[]; count: number };
type VariantPage = { variants: AdminProductVariant[]; count: number };

async function readPages<T>(loadPage: (offset: number) => Promise<{ items: T[]; count: number }>): Promise<T[]> {
  const results: T[] = [];
  for (let page = 0; page < MAX_PAGES; page++) {
    const { items, count } = await loadPage(results.length);
    results.push(...items);
    if (results.length >= count) {
      return results;
    }
    if (!items.length) {
      throw new CatalogLookupError('The catalog returned incomplete results. Try the search again.');
    }
  }
  throw new CatalogLookupError('Too many catalog results. Enter a more specific name or code.');
}

const normalize = (value: string) => value.trim().toLowerCase();

function getCodes(variant: AdminProductVariant) {
  return [variant.sku, variant.barcode, variant.ean, variant.upc].flatMap((value) => (value ? [normalize(value)] : []));
}

export async function findCatalogVariants(
  lookup: VariantLookup,
  listProducts: (query: AdminProductListParams) => Promise<ProductPage>,
  listVariants: (query: AdminProductVariantParams) => Promise<VariantPage>,
): Promise<VariantMatch[]> {
  const input = lookup.input.trim();
  const term = normalize(input);
  if (!term) {
    return [];
  }

  const loadProducts = (query: AdminProductListParams) =>
    readPages(async (offset) => {
      const { products, count } = await listProducts({
        ...query,
        sales_channel_id: lookup.salesChannelId,
        limit: PAGE_SIZE,
        offset,
      });
      return { items: products, count };
    });

  const [codeProducts, matchingVariants, namedProducts] = await Promise.all([
    loadProducts({
      variants: { $or: [{ ean: input }, { upc: input }, { barcode: input }] },
      fields: 'id,title,*variants',
    }),
    readPages(async (offset) => {
      const { variants, count } = await listVariants({
        q: input,
        fields: 'id,title,sku,barcode,ean,upc,product_id,*options',
        limit: PAGE_SIZE,
        offset,
      });
      return { items: variants, count };
    }),
    lookup.source === 'text' ? loadProducts({ q: input, fields: 'id,title,*variants' }) : [],
  ]);

  const matches = new Map<string, VariantMatch>();

  function addMatch(product: Pick<AdminProduct, 'id' | 'title'>, variant: AdminProductVariant) {
    matches.set(variant.id, { product, variant, exactCode: getCodes(variant).includes(term) });
  }

  for (const product of codeProducts) {
    for (const variant of product.variants ?? []) {
      if (getCodes(variant).includes(term)) {
        addMatch(product, variant);
      }
    }
  }

  const codeCandidates = matchingVariants.filter((variant) => getCodes(variant).some((code) => code.startsWith(term)));
  const parentIds = [...new Set(codeCandidates.flatMap((variant) => (variant.product_id ? [variant.product_id] : [])))];
  const scopedProductsById = new Map<string, Pick<AdminProduct, 'id' | 'title'>>();
  for (let start = 0; start < parentIds.length; start += PAGE_SIZE) {
    const scopedProducts = await loadProducts({ id: parentIds.slice(start, start + PAGE_SIZE), fields: 'id,title' });
    for (const product of scopedProducts) {
      scopedProductsById.set(product.id, product);
    }
  }
  for (const variant of codeCandidates) {
    const product = variant.product_id ? scopedProductsById.get(variant.product_id) : undefined;
    if (product && !matches.has(variant.id)) {
      addMatch(product, variant);
    }
  }

  for (const product of namedProducts) {
    const nameMatches = normalize(product.title).includes(term);
    for (const variant of product.variants ?? []) {
      const variantNameMatches = !!variant.title && normalize(variant.title).includes(term);
      if (
        !matches.has(variant.id) &&
        (nameMatches || variantNameMatches || getCodes(variant).some((code) => code.startsWith(term)))
      ) {
        addMatch(product, variant);
      }
    }
  }

  return [...matches.values()];
}

export function getInitialScanSelection(matches: VariantMatch[]): string | null {
  return matches.length === 1 && matches[0].exactCode ? matches[0].variant.id : null;
}

export function getScanMatchLabel({ product, variant }: VariantMatch): string {
  const details = [
    variant.title,
    ...(variant.options ?? []).map((option) => option.value),
    variant.sku,
    variant.barcode,
    variant.ean,
    variant.upc,
  ].filter(Boolean);
  return [product.title, ...new Set(details)].join(' · ');
}
