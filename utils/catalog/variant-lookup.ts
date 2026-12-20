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

function validId(id: unknown): id is string {
  return typeof id === 'string' && id.length > 0 && id.trim() === id;
}

async function readPages<T extends { id: string }>(
  loadPage: (offset: number) => Promise<{ items: T[]; count: number }>,
): Promise<T[]> {
  const results: T[] = [];
  const seen = new Set<string>();
  let expectedCount: number | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const { items, count } = await loadPage(results.length);
    if (
      !Number.isSafeInteger(count) ||
      count < results.length + items.length ||
      (expectedCount !== undefined && count !== expectedCount)
    ) {
      throw new CatalogLookupError('The catalog changed during search. Try the search again.');
    }
    expectedCount = count;
    for (const item of items) {
      if (!validId(item.id) || seen.has(item.id)) {
        throw new CatalogLookupError('The catalog returned incomplete results. Try the search again.');
      }
      seen.add(item.id);
    }
    results.push(...items);
    if (results.length === count) {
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

function inconsistentVariant(): never {
  throw new CatalogLookupError('The catalog returned conflicting variant details. Try the search again.');
}

function optionValues(variant: AdminProductVariant) {
  return (variant.options ?? []).map(({ option_id, value }) => JSON.stringify([option_id, value])).sort();
}

function mergeVariant(first: AdminProductVariant, next: AdminProductVariant): AdminProductVariant {
  for (const field of ['title', 'sku', 'barcode', 'ean', 'upc'] as const) {
    if (first[field] && next[field] && first[field] !== next[field]) {
      inconsistentVariant();
    }
  }

  const before = optionValues(first);
  const after = optionValues(next);
  if (before.length && after.length && (before.length !== after.length || before.some((v, i) => v !== after[i]))) {
    inconsistentVariant();
  }

  // The product query may omit options that the variant query includes.
  return {
    ...first,
    title: first.title || next.title,
    sku: first.sku || next.sku,
    barcode: first.barcode || next.barcode,
    ean: first.ean || next.ean,
    upc: first.upc || next.upc,
    options: before.length ? first.options : next.options,
  };
}

export async function findCatalogVariants(
  lookup: VariantLookup,
  listProducts: (query: AdminProductListParams) => Promise<ProductPage>,
  listVariants: (query: AdminProductVariantParams) => Promise<VariantPage>,
): Promise<VariantMatch[]> {
  const input = lookup.input.trim();
  if (lookup.source === 'camera' && /[\r\n\t]/.test(input)) {
    throw new CatalogLookupError('Scan one code at a time. Try the scan again.');
  }
  const term = normalize(input);
  if (!term) {
    return [];
  }

  if (!validId(lookup.salesChannelId)) {
    throw new CatalogLookupError('Set up the register sales channel before searching.');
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
    if (!validId(variant.id) || (variant.product_id && variant.product_id !== product.id)) {
      inconsistentVariant();
    }
    const prior = matches.get(variant.id);
    if (prior && (prior.product.id !== product.id || prior.product.title !== product.title)) {
      inconsistentVariant();
    }
    const resolved = prior ? mergeVariant(prior.variant, variant) : variant;
    matches.set(variant.id, { product, variant: resolved, exactCode: getCodes(resolved).includes(term) });
  }

  const matchesVariant = (variant: AdminProductVariant) =>
    getCodes(variant).some((code) => code.startsWith(term)) ||
    (lookup.source === 'text' && !!variant.title && normalize(variant.title).includes(term));

  // The barcode response can be the only source of a matching sibling variant.
  const barcodeTitles = new Map(codeProducts.map(({ id, title }) => [id, title]));
  const initialProducts = [...codeProducts, ...namedProducts];
  const nameMatchedProductIds = new Set<string>();
  const unmatched: { product: AdminProduct; variant: AdminProductVariant }[] = [];
  for (const product of initialProducts) {
    // Different sizes may have no shared variant ID to expose a renamed product.
    if (barcodeTitles.has(product.id) && barcodeTitles.get(product.id) !== product.title) {
      inconsistentVariant();
    }
    const nameMatches = lookup.source === 'text' && normalize(product.title).includes(term);
    if (nameMatches) {
      nameMatchedProductIds.add(product.id);
    }
    for (const variant of product.variants ?? []) {
      if (nameMatches || matchesVariant(variant)) {
        addMatch(product, variant);
      } else {
        unmatched.push({ product, variant });
      }
    }
  }

  // Recheck product search matches even if the variant response no longer matches the query.
  // A typed product name also covers sizes returned only by the variant query.
  const candidates = matchingVariants.filter(
    (variant) =>
      matches.has(variant.id) ||
      matchesVariant(variant) ||
      (variant.product_id && nameMatchedProductIds.has(variant.product_id)),
  );
  const parents = new Set<string>();
  for (const variant of candidates) {
    if (!validId(variant.product_id)) {
      throw new CatalogLookupError('The catalog returned incomplete results. Try the search again.');
    }
    const prior = matches.get(variant.id);
    if (prior && prior.product.id !== variant.product_id) {
      inconsistentVariant();
    }
    parents.add(variant.product_id);
  }
  const parentIds = [...parents];
  const scopedProductsById = new Map<string, Pick<AdminProduct, 'id' | 'title'>>();
  for (let start = 0; start < parentIds.length; start += PAGE_SIZE) {
    const batch = parentIds.slice(start, start + PAGE_SIZE);
    const scopedProducts = await loadProducts({ id: batch, fields: 'id,title' });
    for (const product of scopedProducts) {
      if (!batch.includes(product.id)) {
        throw new CatalogLookupError('The catalog returned an unexpected product. Try the search again.');
      }
      scopedProductsById.set(product.id, product);
    }
  }
  // A variant query can recover a code missing from the original product page.
  // Check the parent even when none of its original variants matched.
  for (const product of initialProducts) {
    if (parents.has(product.id)) {
      const scoped = scopedProductsById.get(product.id);
      if (!scoped || scoped.title !== product.title) {
        inconsistentVariant();
      }
    }
  }
  for (const variant of candidates) {
    const product = variant.product_id ? scopedProductsById.get(variant.product_id) : undefined;
    if (product) {
      addMatch(product, variant);
    }
  }

  // A later query may supply a missing code or contradict an earlier one.
  // Reconcile only confirmed matches, never unrelated siblings.
  for (const { product, variant } of unmatched) {
    if (matches.has(variant.id)) {
      addMatch(product, variant);
    }
  }

  // A barcode query can return only a sibling of the scanned variant.
  // Require an exact match for each returned product after the channel check.
  const results = [...matches.values()];
  // The filter above queries barcode, EAN and UPC only. A sibling's SKU can
  // match the input without accounting for the barcode that returned this product.
  const barcodeProductIds = new Set(
    results
      .filter(({ variant }) =>
        [variant.barcode, variant.ean, variant.upc].some((code) => code && normalize(code) === term),
      )
      .map(({ product }) => product.id),
  );
  if (codeProducts.some((product) => !barcodeProductIds.has(product.id))) {
    throw new CatalogLookupError('The catalog returned incomplete results. Try the search again.');
  }
  return results;
}

export function getInitialScanSelection(matches: VariantMatch[]): string | null {
  return matches.length === 1 && matches[0].exactCode ? matches[0].variant.id : null;
}

export function getScanMatchLabel({ product, variant }: VariantMatch): string {
  // The scanner disables duplicate labels. Neither padding nor option order identifies a model.
  const options = (variant.options ?? []).map((option) => option.value?.trim()).sort();
  const details = [variant.title, ...options, variant.sku, variant.barcode, variant.ean, variant.upc]
    .map((value) => value?.trim())
    .filter(Boolean);
  return [product.title?.trim(), ...new Set(details)].join(' · ');
}
