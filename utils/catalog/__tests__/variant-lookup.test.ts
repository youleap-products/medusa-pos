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

it('does not mistake a repeated product page for a single exact match', async () => {
  const repeated = product('p1', [variant('v1', 'p1', { barcode: 'ABC' })]);
  await expect(
    findCatalogVariants(exactLookup, async () => ({ products: [repeated], count: 2 }), emptyVariants),
  ).rejects.toThrow('catalog returned incomplete results');
});

it('rejects a variant count that changes on a later page', async () => {
  await expect(
    findCatalogVariants(exactLookup, emptyProducts, async ({ offset }) => ({
      variants: [variant(offset === 0 ? 'v1' : 'v2', 'p1', { sku: 'ABC' })],
      count: offset === 0 ? 3 : 2,
    })),
  ).rejects.toThrow('catalog changed during search');
});

it('rejects an unexpected parent in the sales channel response', async () => {
  await expect(
    findCatalogVariants(
      exactLookup,
      async ({ id }) => (id ? { products: [product('other', [])], count: 1 } : emptyProducts()),
      async () => ({ variants: [variant('v1', 'p1', { sku: 'ABC' })], count: 1 }),
    ),
  ).rejects.toThrow('catalog returned an unexpected product');
});

it('refuses multiple camera codes before contacting the catalog', async () => {
  const products = jest.fn(emptyProducts);
  const variants = jest.fn(emptyVariants);
  for (const input of ['ABC\nDEF', 'ABC\rDEF', 'ABC\tDEF']) {
    await expect(findCatalogVariants({ ...exactLookup, input }, products, variants)).rejects.toThrow('Scan one code');
  }
  expect(products).not.toHaveBeenCalled();
  expect(variants).not.toHaveBeenCalled();
});

it('accepts a single camera code with a trailing scanner terminator', async () => {
  const scanned = variant('v1', 'p1', { barcode: 'ABC' });
  const matches = await findCatalogVariants(
    { ...exactLookup, input: 'ABC\r\n' },
    async () => ({ products: [product('p1', [scanned])], count: 1 }),
    emptyVariants,
  );
  expect(getInitialScanSelection(matches)).toBe('v1');
});

function size(value: string) {
  return [{ option_id: 'size', value }] as AdminProductVariant['options'];
}

function lookupCopies(first: AdminProductVariant, next: AdminProductVariant, parentTitle = 'Ring') {
  return findCatalogVariants(
    exactLookup,
    async ({ id }) => ({
      products: [id ? product('p1', [], parentTitle) : product('p1', [first], 'Ring')],
      count: 1,
    }),
    async () => ({ variants: [next], count: 1 }),
  );
}

it('keeps the size and exact code when only one response includes each detail', async () => {
  const plain = variant('v1', 'p1', { barcode: 'ABC' });
  const sized = variant('v1', 'p1', { sku: 'ABC-10', options: size('10') });
  const matches = await lookupCopies(plain, sized);
  expect(matches.map(getScanMatchLabel)).toEqual(['Ring · 10 · ABC-10 · ABC']);
  expect(getInitialScanSelection(matches)).toBe('v1');
});

it('keeps the original size when a later result lacks options', async () => {
  const sized = variant('v1', 'p1', { barcode: 'ABC', options: size('10') });
  const plain = variant('v1', 'p1', { barcode: 'ABC', options: [] });
  expect((await lookupCopies(sized, plain)).map(getScanMatchLabel)).toEqual(['Ring · 10 · ABC']);
});

it('stops before selection if matching records disagree on the size', async () => {
  const first = variant('v1', 'p1', { barcode: 'ABC', options: size('10') });
  const second = variant('v1', 'p1', { barcode: 'ABC', options: size('12') });
  await expect(lookupCopies(first, second)).rejects.toThrow('conflicting variant details');
});

it('rejects a different product title for the same variant', async () => {
  const scanned = variant('v1', 'p1', { barcode: 'ABC' });
  await expect(lookupCopies(scanned, scanned, 'Bracelet')).rejects.toThrow('conflicting variant details');
});

it('rejects conflicting SKUs from barcode and typed product search', async () => {
  await expect(
    findCatalogVariants(
      { ...exactLookup, source: 'text' },
      async ({ q }) => ({
        products: [product('p1', [variant('v1', 'p1', { barcode: 'ABC', sku: q ? 'other' : 'original' })])],
        count: 1,
      }),
      emptyVariants,
    ),
  ).rejects.toThrow('conflicting variant details');
});

it('rejects a variant nested under the wrong product', async () => {
  const wrong = variant('v1', 'p2', { barcode: 'ABC' });
  await expect(
    findCatalogVariants(exactLookup, async () => ({ products: [product('p1', [wrong])], count: 1 }), emptyVariants),
  ).rejects.toThrow('conflicting variant details');
});

it('stops if a second matching code has no parent to verify against the register channel', async () => {
  const scanned = variant('v1', 'p1', { barcode: 'ABC' });
  const missingParent = variant('v2', '', { barcode: 'ABC' });
  await expect(lookupCopies(scanned, missingParent)).rejects.toThrow('catalog returned incomplete results');
});

it('rejects a changed parent even when the new product is outside the register channel', async () => {
  const scanned = variant('v1', 'p1', { barcode: 'ABC' });
  const moved = variant('v1', 'p2', { barcode: 'ABC' });
  await expect(
    findCatalogVariants(
      exactLookup,
      async ({ id }) => (id ? emptyProducts() : { products: [product('p1', [scanned])], count: 1 }),
      async () => ({ variants: [moved], count: 1 }),
    ),
  ).rejects.toThrow('conflicting variant details');
});

it('rejects a previously scoped match if its parent disappears from the register channel', async () => {
  const scanned = variant('v1', 'p1', { barcode: 'ABC' });
  await expect(
    findCatalogVariants(
      exactLookup,
      async ({ id }) => (id ? emptyProducts() : { products: [product('p1', [scanned])], count: 1 }),
      async () => ({ variants: [scanned], count: 1 }),
    ),
  ).rejects.toThrow('conflicting variant details');
});

it('detects a changed barcode even when the new value no longer matches the search', async () => {
  const scanned = variant('v1', 'p1', { barcode: 'ABC' });
  const changed = variant('v1', 'p1', { barcode: 'DEF' });
  await expect(lookupCopies(scanned, changed)).rejects.toThrow('conflicting variant details');
});

it('includes a typed variant name returned only by variant search within the register channel', async () => {
  const inChannel = variant('v1', 'p1', { title: 'Silver Band' });
  const elsewhere = variant('v2', 'p2', { title: 'Silver Pendant' });
  const matches = await findCatalogVariants(
    { ...exactLookup, input: ' silver ', source: 'text' },
    async ({ id, sales_channel_id }) => {
      expect(sales_channel_id).toBe('channel_1');
      return id ? { products: [product('p1', [], 'Ring')], count: 1 } : emptyProducts();
    },
    async () => ({ variants: [inChannel, elsewhere], count: 2 }),
  );

  expect(matches.map(getScanMatchLabel)).toEqual(['Ring · Silver Band']);
  expect(getInitialScanSelection(matches)).toBeNull();
});

it('requires a choice when a typed SKU also matches another variant name', async () => {
  const bySku = variant('v1', 'p1', { sku: 'ABC' });
  const byName = variant('v2', 'p1', { title: 'ABC Edition' });
  const matches = await findCatalogVariants(
    { ...exactLookup, source: 'text' },
    async ({ id }) => (id ? { products: [product('p1', [])], count: 1 } : emptyProducts()),
    async () => ({ variants: [bySku, byName], count: 2 }),
  );

  expect(matches.map((match) => match.variant.id)).toEqual(['v1', 'v2']);
  expect(getInitialScanSelection(matches)).toBeNull();
});

it('does not interpret a camera code as a variant name', async () => {
  const byName = variant('v1', 'p1', { title: 'ABC Edition' });
  const matches = await findCatalogVariants(
    exactLookup,
    async ({ id }) => (id ? { products: [product('p1', [])], count: 1 } : emptyProducts()),
    async () => ({ variants: [byName], count: 1 }),
  );

  expect(matches).toEqual([]);
});

it('stops a typed SKU match if its product disappears during the channel check', async () => {
  const ring = variant('v1', 'p1', { sku: 'ABC' });
  await expect(
    findCatalogVariants(
      { ...exactLookup, source: 'text' },
      async ({ q }) => (q ? { products: [product('p1', [ring])], count: 1 } : emptyProducts()),
      async () => ({ variants: [ring], count: 1 }),
    ),
  ).rejects.toThrow('conflicting variant details');
});

it('rejects a typed SKU that changed between product and variant results', async () => {
  const original = variant('v1', 'p1', { sku: 'ABC' });
  const changed = variant('v1', 'p1', { sku: 'DEF' });
  await expect(
    findCatalogVariants(
      { ...exactLookup, source: 'text' },
      async ({ q, id }) => (q || id ? { products: [product('p1', [original])], count: 1 } : emptyProducts()),
      async () => ({ variants: [changed], count: 1 }),
    ),
  ).rejects.toThrow('conflicting variant details');
});

it('keeps one verified match and its size for a typed SKU found by both searches', async () => {
  const ring = variant('v1', 'p1', { sku: 'ABC' });
  const matches = await findCatalogVariants(
    { ...exactLookup, source: 'text' },
    async ({ q, id }) => (q || id ? { products: [product('p1', [ring], 'Ring')], count: 1 } : emptyProducts()),
    async () => ({ variants: [{ ...ring, options: size('10') }], count: 1 }),
  );

  expect(matches.map(getScanMatchLabel)).toEqual(['Ring · 10 · ABC']);
  expect(getInitialScanSelection(matches)).toBe('v1');
});

it('keeps two same-size models ambiguous when the legacy code differs only by trailing space', async () => {
  const input = 'RP10000107';
  const first = variant('v1', 'p1', { barcode: input, options: size('10') });
  const second = variant('v2', 'p2', { barcode: input + ' ', options: size('10') });
  const matches = await findCatalogVariants(
    { ...exactLookup, input },
    async () => ({
      products: [product('p1', [first], 'Ring'), product('p2', [second], 'Ring')],
      count: 2,
    }),
    emptyVariants,
  );

  expect(matches.map(getScanMatchLabel)).toEqual(['Ring · 10 · RP10000107', 'Ring · 10 · RP10000107']);
  expect(getInitialScanSelection(matches)).toBeNull();
});

it('keeps identical models ambiguous when the catalog returns options in a different order', async () => {
  const color = { option_id: 'color', value: 'Silver' };
  const small = { option_id: 'size', value: '10' };
  const original = [color, small] as AdminProductVariant['options'];
  const first = variant('v1', 'p1', { barcode: 'ABC', options: original });
  const second = variant('v2', 'p1', {
    barcode: 'ABC',
    options: [small, { ...color, value: ' Silver ' }] as AdminProductVariant['options'],
  });

  const matches = await findCatalogVariants(
    exactLookup,
    async () => ({ products: [product('p1', [first, second], 'Ring')], count: 1 }),
    emptyVariants,
  );

  expect(matches.map(getScanMatchLabel)).toEqual(['Ring · 10 · Silver · ABC', 'Ring · 10 · Silver · ABC']);
  expect(getInitialScanSelection(matches)).toBeNull();
  expect(original).toEqual([color, small]);
});

it('keeps distinct sizes visible for variants sharing the same color and barcode', async () => {
  const ring = (id: string, value: string) =>
    variant(id, 'p1', {
      barcode: 'ABC',
      options: [
        { option_id: 'size', value },
        { option_id: 'color', value: 'Silver' },
      ] as AdminProductVariant['options'],
    });
  const matches = await findCatalogVariants(
    exactLookup,
    async () => ({ products: [product('p1', [ring('v1', '10'), ring('v2', '12')], 'Ring')], count: 1 }),
    emptyVariants,
  );

  expect(matches.map(getScanMatchLabel)).toEqual(['Ring · 10 · Silver · ABC', 'Ring · 12 · Silver · ABC']);
  expect(getInitialScanSelection(matches)).toBeNull();
});

it('ignores empty fields and padding before removing repeated label details', async () => {
  const ring = variant('v1', 'p1', { title: ' 10 ', options: size('10'), sku: '  ', barcode: 'ABC' });
  const matches = await findCatalogVariants(
    exactLookup,
    async () => ({ products: [product('p1', [ring], ' Ring ')], count: 1 }),
    emptyVariants,
  );

  expect(matches.map(getScanMatchLabel)).toEqual(['Ring · 10 · ABC']);
});

it('keeps different model codes visible when the size and barcode match', async () => {
  const first = variant('v1', 'p1', { barcode: 'ABC', sku: 'A 01', options: size('10') });
  const second = variant('v2', 'p1', { barcode: 'ABC', sku: 'A01', options: size('10') });
  const matches = await findCatalogVariants(
    exactLookup,
    async () => ({ products: [product('p1', [first, second], 'Ring')], count: 1 }),
    emptyVariants,
  );

  expect(matches.map(getScanMatchLabel)).toEqual(['Ring · 10 · A 01 · ABC', 'Ring · 10 · A01 · ABC']);
  expect(getInitialScanSelection(matches)).toBeNull();
});

it('does not preselect one barcode when a second matching product has no variants', async () => {
  const first = variant('v1', 'p1', { barcode: 'ABC' });
  await expect(
    findCatalogVariants(
      exactLookup,
      async () => ({ products: [product('p1', [first]), product('p2', [])], count: 2 }),
      emptyVariants,
    ),
  ).rejects.toThrow('catalog returned incomplete results');
});

it('does not fill a missing barcode variant with a SKU prefix alone', async () => {
  const partial = variant('v2', 'p2', { sku: 'ABC-10' });
  await expect(
    findCatalogVariants(
      exactLookup,
      async () => ({ products: [product('p2', [])], count: 1 }),
      async () => ({ variants: [partial], count: 1 }),
    ),
  ).rejects.toThrow('catalog returned incomplete results');
});

it('offers both choices when scoped variant search recovers the missing barcode', async () => {
  const first = variant('v1', 'p1', { barcode: 'ABC' });
  const second = variant('v2', 'p2', { barcode: 'ABC' });
  const matches = await findCatalogVariants(
    exactLookup,
    async ({ id }) => ({
      products: id ? [product('p2', [])] : [product('p1', [first]), product('p2', [])],
      count: id ? 1 : 2,
    }),
    async () => ({ variants: [second], count: 1 }),
  );

  expect(matches.map((match) => match.variant.id)).toEqual(['v1', 'v2']);
  expect(getInitialScanSelection(matches)).toBeNull();
});

it('does not offer a single match if the other barcode product only contains a sibling', async () => {
  const first = variant('v1', 'p1', { barcode: 'ABC' });
  const sibling = variant('v2', 'p2', { barcode: 'DEF' });
  await expect(
    findCatalogVariants(
      exactLookup,
      async () => ({ products: [product('p1', [first]), product('p2', [sibling])], count: 2 }),
      emptyVariants,
    ),
  ).rejects.toThrow('catalog returned incomplete results');
});

it('does not treat a typed name or SKU prefix as the missing exact barcode match', async () => {
  const sibling = variant('v2', 'p2', { title: 'ABC Edition', sku: 'ABC-12' });
  await expect(
    findCatalogVariants(
      { ...exactLookup, source: 'text' },
      async () => ({ products: [product('p2', [sibling])], count: 1 }),
      emptyVariants,
    ),
  ).rejects.toThrow('catalog returned incomplete results');
});

it('offers both products when the scoped lookup recovers a barcode missing among siblings', async () => {
  const first = variant('v1', 'p1', { barcode: 'ABC' });
  const sibling = variant('v2', 'p2', { barcode: 'DEF' });
  const recovered = variant('v3', 'p2', { barcode: 'ABC' });
  const matches = await findCatalogVariants(
    exactLookup,
    async ({ id }) => ({
      products: id ? [product('p2', [])] : [product('p1', [first]), product('p2', [sibling])],
      count: id ? 1 : 2,
    }),
    async () => ({ variants: [recovered], count: 1 }),
  );

  expect(matches.map((match) => match.variant.id)).toEqual(['v1', 'v3']);
  expect(getInitialScanSelection(matches)).toBeNull();
});

it('does not preselect a sibling SKU when the barcode that matched the product is missing', async () => {
  const sibling = variant('v1', 'p1', { sku: 'ABC', barcode: 'DEF' });
  await expect(
    findCatalogVariants(exactLookup, async () => ({ products: [product('p1', [sibling])], count: 1 }), emptyVariants),
  ).rejects.toThrow('catalog returned incomplete results');
});

it('does not let a scoped exact SKU stand in for a missing barcode during text search', async () => {
  const sibling = variant('v1', 'p1', { sku: 'ABC' });
  await expect(
    findCatalogVariants(
      { ...exactLookup, source: 'text' },
      async ({ q }) => (q ? emptyProducts() : { products: [product('p1', [])], count: 1 }),
      async () => ({ variants: [sibling], count: 1 }),
    ),
  ).rejects.toThrow('catalog returned incomplete results');
});

it('requires a choice if a recovered EAN or UPC matches the SKU of another variant', async () => {
  for (const code of [{ ean: 'ABC' }, { upc: 'ABC' }]) {
    const sibling = variant('v1', 'p1', { sku: 'ABC' });
    const recovered = variant('v2', 'p1', code);
    const matches = await findCatalogVariants(
      exactLookup,
      async ({ id }) => ({ products: [product('p1', id ? [] : [sibling])], count: 1 }),
      async () => ({ variants: [recovered], count: 1 }),
    );
    expect(matches.map((match) => match.variant.id)).toEqual(['v1', 'v2']);
    expect(getInitialScanSelection(matches)).toBeNull();
  }
});

it('rejects a barcode that changed in a text result even when only a sibling still matches', async () => {
  const original = variant('v1', 'p1', { barcode: 'ABC' });
  const changed = variant('v1', 'p1', { barcode: 'DEF' });
  const sibling = variant('v2', 'p1', { sku: 'ABC-10' });

  await expect(
    findCatalogVariants(
      { ...exactLookup, source: 'text' },
      async ({ q }) => ({ products: [product('p1', q ? [changed, sibling] : [original])], count: 1 }),
      emptyVariants,
    ),
  ).rejects.toThrow('conflicting variant details');
});

it('fills missing options from text results without adding unrelated siblings', async () => {
  const original = variant('v1', 'p1', { barcode: 'ABC' });
  const sized = variant('v1', 'p1', { options: size('12') });
  const sibling = variant('v2', 'p1', { barcode: 'DEF' });

  const matches = await findCatalogVariants(
    { ...exactLookup, source: 'text' },
    async ({ q }) => ({ products: [product('p1', q ? [sized, sibling] : [original])], count: 1 }),
    emptyVariants,
  );

  expect(matches.map(getScanMatchLabel)).toEqual(['Product · 12 · ABC']);
  expect(getInitialScanSelection(matches)).toBe('v1');
});

it('requires a choice when only the barcode response includes a sibling with the same code prefix', async () => {
  const scanned = variant('v1', 'p1', { barcode: 'ABC', options: size('10') });
  const sibling = variant('v2', 'p1', { sku: 'ABC-12', options: size('12') });
  const byName = variant('v3', 'p1', { title: 'ABC Edition' });
  const matches = await findCatalogVariants(
    exactLookup,
    async () => ({ products: [product('p1', [scanned, sibling, byName])], count: 1 }),
    emptyVariants,
  );

  expect(matches.map(getScanMatchLabel)).toEqual(['Product · 10 · ABC', 'Product · 12 · ABC-12']);
  expect(getInitialScanSelection(matches)).toBeNull();
});

it('keeps a typed name match found only among siblings of a barcode match', async () => {
  const scanned = variant('v1', 'p1', { barcode: 'ABC' });
  const byName = variant('v2', 'p1', { title: 'ABC Edition' });
  const unrelated = variant('v3', 'p1', { title: 'Other' });
  const matches = await findCatalogVariants(
    { ...exactLookup, source: 'text' },
    async ({ q }) => (q ? emptyProducts() : { products: [product('p1', [scanned, byName, unrelated])], count: 1 }),
    emptyVariants,
  );

  expect(matches.map((match) => match.variant.id)).toEqual(['v1', 'v2']);
  expect(getInitialScanSelection(matches)).toBeNull();
});

it('stops before querying the catalog when the register channel is blank or padded', async () => {
  const products = jest.fn(emptyProducts);
  const variants = jest.fn(emptyVariants);
  for (const salesChannelId of ['   ', ' channel_1', 'channel_1 ']) {
    await expect(findCatalogVariants({ ...exactLookup, salesChannelId }, products, variants)).rejects.toThrow(
      'Set up the register sales channel',
    );
  }
  expect(products).not.toHaveBeenCalled();
  expect(variants).not.toHaveBeenCalled();
});

it('refuses an exact barcode match with a blank or padded variant ID', async () => {
  for (const id of ['   ', ' v1', 'v1 ']) {
    const scanned = variant(id, 'p1', { barcode: 'ABC' });
    await expect(
      findCatalogVariants(exactLookup, async () => ({ products: [product('p1', [scanned])], count: 1 }), emptyVariants),
    ).rejects.toThrow('conflicting variant details');
  }
});

it('rejects a padded parent ID before dropping a second possible SKU match from the channel', async () => {
  const scanned = variant('v1', 'p1', { barcode: 'ABC' });
  const candidate = variant('v2', 'p2 ', { sku: 'ABC' });
  await expect(
    findCatalogVariants(
      exactLookup,
      async ({ id }) => (id ? emptyProducts() : { products: [product('p1', [scanned])], count: 1 }),
      async () => ({ variants: [candidate], count: 1 }),
    ),
  ).rejects.toThrow('catalog returned incomplete results');
});

it('stops a scan when a sibling SKU reveals the barcode product left the channel', async () => {
  const scanned = variant('v1', 'p1', { barcode: 'ABC' });
  const sibling = variant('v2', 'p1', { sku: 'ABC-12' });
  await expect(
    findCatalogVariants(
      exactLookup,
      async ({ id }) => (id ? emptyProducts() : { products: [product('p1', [scanned])], count: 1 }),
      async () => ({ variants: [sibling], count: 1 }),
    ),
  ).rejects.toThrow('conflicting variant details');
});

it('stops a typed SKU search when a sibling name reveals the product left the channel', async () => {
  const typed = variant('v1', 'p1', { sku: 'ABC' });
  const sibling = variant('v2', 'p1', { title: 'ABC Edition' });
  await expect(
    findCatalogVariants(
      { ...exactLookup, source: 'text' },
      async ({ q }) => (q ? { products: [product('p1', [typed])], count: 1 } : emptyProducts()),
      async () => ({ variants: [sibling], count: 1 }),
    ),
  ).rejects.toThrow('conflicting variant details');
});

it('rejects conflicting product names returned for two different sizes of one product', async () => {
  const scanned = variant('v1', 'p1', { barcode: 'ABC', options: size('10') });
  const sibling = variant('v2', 'p1', { sku: 'ABC-12', options: size('12') });
  await expect(lookupCopies(scanned, sibling, 'Bracelet')).rejects.toThrow('conflicting variant details');
});

it('offers both sizes after a sibling confirms the same product in the register channel', async () => {
  const scanned = variant('v1', 'p1', { barcode: 'ABC', options: size('10') });
  const sibling = variant('v2', 'p1', { sku: 'ABC-12', options: size('12') });
  const matches = await lookupCopies(scanned, sibling);

  expect(matches.map(getScanMatchLabel)).toEqual(['Ring · 10 · ABC', 'Ring · 12 · ABC-12']);
  expect(getInitialScanSelection(matches)).toBeNull();
});

it('rejects a renamed product when text and barcode searches return different sizes', async () => {
  const scanned = variant('v1', 'p1', { barcode: 'ABC', options: size('10') });
  const sibling = variant('v2', 'p1', { sku: 'ABC-12', options: size('12') });

  await expect(
    findCatalogVariants(
      { ...exactLookup, source: 'text' },
      async ({ q }) => ({
        products: [q ? product('p1', [sibling], 'Bracelet') : product('p1', [scanned], 'Ring')],
        count: 1,
      }),
      emptyVariants,
    ),
  ).rejects.toThrow('conflicting variant details');
});

it('requires a choice for a typed product name even when only the barcode response includes both sizes', async () => {
  const small = variant('v1', 'p1', { title: '10', barcode: 'ABC' });
  const large = variant('v2', 'p1', { title: '12', barcode: 'XYZ' });
  const matches = await findCatalogVariants(
    { ...exactLookup, source: 'text' },
    async ({ q }) => ({ products: [product('p1', q ? [small] : [small, large], 'ABC Ring')], count: 1 }),
    emptyVariants,
  );

  expect(matches.map((match) => match.variant.id)).toEqual(['v1', 'v2']);
  expect(getInitialScanSelection(matches)).toBeNull();
});

it('does not expand a camera barcode to every size of a product named after the code', async () => {
  const small = variant('v1', 'p1', { title: '10', barcode: 'ABC' });
  const large = variant('v2', 'p1', { title: '12', barcode: 'XYZ' });
  const matches = await findCatalogVariants(
    exactLookup,
    async () => ({ products: [product('p1', [small, large], 'ABC Ring')], count: 1 }),
    emptyVariants,
  );

  expect(getInitialScanSelection(matches)).toBe('v1');
});

it('rejects a recovered barcode when the same variant has a different code in the product result', async () => {
  const original = variant('v1', 'p1', { barcode: 'DEF' });
  const recovered = variant('v1', 'p1', { barcode: 'ABC' });
  await expect(lookupCopies(original, recovered)).rejects.toThrow('conflicting variant details');
});

it('keeps the size from a product result when scoped variant search supplies the barcode', async () => {
  const sized = variant('v1', 'p1', { options: size('12') });
  const recovered = variant('v1', 'p1', { barcode: 'ABC' });
  const matches = await lookupCopies(sized, recovered);
  expect(matches.map(getScanMatchLabel)).toEqual(['Ring · 12 · ABC']);
  expect(getInitialScanSelection(matches)).toBe('v1');
});

it('rejects a SKU that starts matching only in the later variant search', async () => {
  const original = variant('v1', 'p1', { sku: 'DEF' });
  const changed = variant('v1', 'p1', { sku: 'ABC' });

  await expect(
    findCatalogVariants(
      { ...exactLookup, source: 'text' },
      async ({ id, q }) => {
        if (q) return { products: [product('p1', [original])], count: 1 };
        return id ? { products: [product('p1', [])], count: 1 } : emptyProducts();
      },
      async () => ({ variants: [changed], count: 1 }),
    ),
  ).rejects.toThrow('conflicting variant details');
});

it('rejects a recovered barcode if its original product had no variants and has since been renamed', async () => {
  const recovered = variant('v1', 'p1', { barcode: 'ABC' });
  await expect(
    findCatalogVariants(
      exactLookup,
      async ({ id }) => ({ products: [product('p1', [], id ? 'Bracelet' : 'Ring')], count: 1 }),
      async () => ({ variants: [recovered], count: 1 }),
    ),
  ).rejects.toThrow('conflicting variant details');
});

it('rejects a recovered SKU if the typed search showed only a sibling under a different product name', async () => {
  const sibling = variant('v1', 'p1', { sku: 'DEF' });
  const recovered = variant('v2', 'p1', { sku: 'ABC' });
  await expect(
    findCatalogVariants(
      { ...exactLookup, source: 'text' },
      async ({ q, id }) => {
        if (q) return { products: [product('p1', [sibling], 'Ring')], count: 1 };
        return id ? { products: [product('p1', [], 'Bracelet')], count: 1 } : emptyProducts();
      },
      async () => ({ variants: [recovered], count: 1 }),
    ),
  ).rejects.toThrow('conflicting variant details');
});

it('keeps a recovered barcode selectable when its product name is unchanged', async () => {
  const recovered = variant('v1', 'p1', { barcode: 'ABC', options: size('12') });
  const matches = await findCatalogVariants(
    exactLookup,
    async () => ({ products: [product('p1', [], 'Ring')], count: 1 }),
    async () => ({ variants: [recovered], count: 1 }),
  );

  expect(matches.map(getScanMatchLabel)).toEqual(['Ring · 12 · ABC']);
  expect(getInitialScanSelection(matches)).toBe('v1');
});

it('stops when a typed product disappears from the channel before its matching SKU is recovered', async () => {
  const recovered = variant('v1', 'p1', { sku: 'ABC' });
  await expect(
    findCatalogVariants(
      { ...exactLookup, source: 'text' },
      async ({ q }) => (q ? { products: [product('p1', [], 'Ring')], count: 1 } : emptyProducts()),
      async () => ({ variants: [recovered], count: 1 }),
    ),
  ).rejects.toThrow('conflicting variant details');
});

it('includes a size returned only by variant search when the typed name matches its product', async () => {
  const small = variant('v1', 'p1', { title: '10', sku: 'ABC' });
  const large = variant('v2', 'p1', { title: '12', sku: 'XYZ' });
  const matches = await findCatalogVariants(
    { ...exactLookup, source: 'text' },
    async ({ q, id }) => {
      if (q) return { products: [product('p1', [small], 'ABC Ring')], count: 1 };
      return id ? { products: [product('p1', [], 'ABC Ring')], count: 1 } : emptyProducts();
    },
    async () => ({ variants: [large], count: 1 }),
  );

  expect(matches.map(getScanMatchLabel)).toEqual(['ABC Ring · 10 · ABC', 'ABC Ring · 12 · XYZ']);
  expect(getInitialScanSelection(matches)).toBeNull();
});

it('stops if the named product leaves the channel before another size is verified', async () => {
  const small = variant('v1', 'p1', { title: '10', sku: 'ABC' });
  const large = variant('v2', 'p1', { title: '12', sku: 'XYZ' });
  await expect(
    findCatalogVariants(
      { ...exactLookup, source: 'text' },
      async ({ q }) => (q ? { products: [product('p1', [small], 'ABC Ring')], count: 1 } : emptyProducts()),
      async () => ({ variants: [large], count: 1 }),
    ),
  ).rejects.toThrow('conflicting variant details');
});

it('ignores a size returned only by product name when the camera reads an exact barcode', async () => {
  const small = variant('v1', 'p1', { title: '10', barcode: 'ABC' });
  const large = variant('v2', 'p1', { title: '12', barcode: 'XYZ' });
  const matches = await findCatalogVariants(
    exactLookup,
    async () => ({ products: [product('p1', [small], 'ABC Ring')], count: 1 }),
    async () => ({ variants: [large], count: 1 }),
  );

  expect(matches.map(getScanMatchLabel)).toEqual(['ABC Ring · 10 · ABC']);
  expect(getInitialScanSelection(matches)).toBe('v1');
});
