import {
  getLocationStockDisplay,
  getStockDemand,
  getStockLocation,
  isCurrentStockProduct,
  isLocationLinkedToChannel,
  isStockProductInChannel,
  readMedusaLocationStock,
  resolveStockVariant,
} from '../location-stock';

const productId = 'prod_selected';
const locationId = 'sl_selected';
const variantId = 'variant_sample';

const itemLink = (id: string, requiredQuantity: number) => ({
  id: `link_${id}`,
  variant_id: variantId,
  inventory_item_id: id,
  required_quantity: requiredQuantity,
});

const variant = {
  id: variantId,
  product_id: productId,
  manage_inventory: true,
  options: [],
  inventory_items: [itemLink('item_a', 2), itemLink('item_b', 1)],
};

const level = (itemId: string, availableQuantity: number | null, atLocation = locationId) => ({
  inventory_item_id: itemId,
  location_id: atLocation,
  stocked_quantity: Math.max(0, availableQuantity ?? 0),
  reserved_quantity: Math.max(0, -(availableQuantity ?? 0)),
  available_quantity: availableQuantity,
});

describe('Medusa stock for a register location', () => {
  it('uses the limiting inventory component after accounting for units per variant', async () => {
    const listLevels = jest.fn(async (id: string) => [level(id, id === 'item_a' ? 7 : 10)]);

    await expect(
      readMedusaLocationStock(productId, variantId, locationId, {}, async () => [variant], listLevels),
    ).resolves.toEqual({ status: 'reported', units: 3 });
    expect(listLevels.mock.calls).toEqual([
      ['item_a', locationId],
      ['item_b', locationId],
    ]);
  });

  it.each([
    { stocked_quantity: 8, reserved_quantity: 2 },
    { stocked_quantity: 10, reserved_quantity: 1 },
    { stocked_quantity: 7, reserved_quantity: -1 },
    { stocked_quantity: null },
    { reserved_quantity: undefined },
    { reserved_quantity: '0' },
  ])('withholds the entire kit when a location balance cannot be verified (%j)', async (change) => {
    const invalid = JSON.parse(JSON.stringify({ ...level('item_a', 8), ...change }));
    await expect(
      readMedusaLocationStock(
        productId,
        variantId,
        locationId,
        {},
        async () => [variant],
        async (id) => (id === 'item_a' ? [invalid] : [level(id, 8)]),
      ),
    ).resolves.toEqual({ status: 'unconfirmed' });
  });

  it.each([
    [8, 2, 6, 2, 3],
    [0.3, 0.1, 0.2, 0.1, 2],
    [4, 4, 0, 1, 0],
  ])('checks %s stocked minus %s reserved once', async (stocked, reserved, available, size, units) => {
    const singleComponent = { ...variant, inventory_items: [itemLink('item_a', size)] };
    await expect(
      readMedusaLocationStock(
        productId,
        variantId,
        locationId,
        {},
        async () => [singleComponent],
        async (id) => [{ ...level(id, available), stocked_quantity: stocked, reserved_quantity: reserved }],
      ),
    ).resolves.toEqual({ status: 'reported', units });
  });

  it.each([
    [0.3, 0.1, 3],
    [0.6, 0.2, 3],
    [2.4, 0.8, 3],
    [0.2999, 0.1, 2],
    [3e-7, 1e-7, 3],
  ])('counts complete units with %s in stock and %s required', async (available, required, units) => {
    const singleComponent = { ...variant, inventory_items: [itemLink('item_a', required)] };
    await expect(
      readMedusaLocationStock(
        productId,
        variantId,
        locationId,
        {},
        async () => [singleComponent],
        async (id) => [level(id, available)],
      ),
    ).resolves.toEqual({ status: 'reported', units });
  });

  it('leaves a count unconfirmed if scaling would lose integer precision', async () => {
    const singleComponent = { ...variant, inventory_items: [itemLink('item_a', 1.1)] };
    await expect(
      readMedusaLocationStock(
        productId,
        variantId,
        locationId,
        {},
        async () => [singleComponent],
        async (id) => [level(id, Number.MAX_SAFE_INTEGER)],
      ),
    ).resolves.toEqual({ status: 'unconfirmed' });
  });

  it('reports zero only when returned levels establish no units can be assembled', async () => {
    await expect(
      readMedusaLocationStock(
        productId,
        variantId,
        locationId,
        {},
        async () => [variant],
        async (id) => [level(id, id === 'item_a' ? -2 : 10)],
      ),
    ).resolves.toEqual({ status: 'reported', units: 0 });
  });

  it.each([[], [level('item_a', 30, 'sl_other')], [level('item_a', null)]] as const)(
    'leaves missing, mismatched or incomplete component data unconfirmed (%j)',
    async (...fixture) => {
      await expect(
        readMedusaLocationStock(
          productId,
          variantId,
          locationId,
          {},
          async () => [variant],
          async (id) => (id === 'item_a' ? [...fixture] : [level(id, 10)]),
        ),
      ).resolves.toEqual({ status: 'unconfirmed' });
    },
  );

  it.each([
    [' prod_selected ', variantId, locationId],
    [productId, '  ', locationId],
    [productId, ' variant_sample ', locationId],
    [productId, variantId, ''],
  ])('rejects malformed IDs before requesting inventory (%j, %j, %j)', async (product, id, location) => {
    const listVariants = jest.fn(async () => [variant]);
    const listLevels = jest.fn(async (itemId: string) => [level(itemId, 8)]);
    await expect(readMedusaLocationStock(product, id, location, {}, listVariants, listLevels)).resolves.toEqual({
      status: 'unconfirmed',
    });
    expect(listVariants).not.toHaveBeenCalled();
    expect(listLevels).not.toHaveBeenCalled();
  });

  it.each(['prod_other', null, undefined, ''])(
    'does not request stock levels when the variant product is incorrect or missing (%j)',
    async (returnedProductId) => {
      const response = JSON.parse(JSON.stringify({ ...variant, product_id: returnedProductId }));
      const listLevels = jest.fn(async (id: string) => [level(id, 8)]);

      await expect(
        readMedusaLocationStock(productId, variantId, locationId, {}, async () => [response], listLevels),
      ).resolves.toEqual({ status: 'unconfirmed' });
      expect(listLevels).not.toHaveBeenCalled();
    },
  );

  it.each(['   ', ' item_b ', 42, null])(
    'rejects the entire component list before any level request for a malformed inventory item ID (%j)',
    async (inventoryItemId) => {
      const response = JSON.parse(JSON.stringify(variant));
      response.inventory_items[1].inventory_item_id = inventoryItemId;
      const listLevels = jest.fn(async (id: string) => [level(id, 8)]);

      await expect(
        readMedusaLocationStock(productId, variantId, locationId, {}, async () => [response], listLevels),
      ).resolves.toEqual({ status: 'unconfirmed' });
      expect(listLevels).not.toHaveBeenCalled();
    },
  );

  it.each([null, { length: 1 }])('rejects malformed component data (%j)', async (value) => {
    const response = JSON.parse(JSON.stringify(variant));
    response.inventory_items = value === null ? [variant.inventory_items[0], null] : value;
    const listLevels = jest.fn(async (id: string) => [level(id, 8)]);

    await expect(
      readMedusaLocationStock(productId, variantId, locationId, {}, async () => [response], listLevels),
    ).resolves.toEqual({ status: 'unconfirmed' });
    expect(listLevels).not.toHaveBeenCalled();
  });

  it('requires an explicit boolean from Medusa before reporting managed stock', async () => {
    const malformedVariant = JSON.parse(JSON.stringify({ ...variant, manage_inventory: 'false' }));
    const listLevels = jest.fn(async (id: string) => [level(id, 10)]);

    await expect(
      readMedusaLocationStock(productId, variantId, locationId, {}, async () => [malformedVariant], listLevels),
    ).resolves.toEqual({ status: 'unconfirmed' });
    expect(listLevels).not.toHaveBeenCalled();
  });

  it.each([
    { options: [{ option_id: 'size', value: 'L' }] },
    { options: [{ option_id: 'other', value: 'M' }] },
    { options: [{ option_id: 'size', value: 'M' }, { option_id: 'color', value: 'blue' }] },
    { options: undefined },
  ])('withholds stock when the live variant no longer matches the product page (%j)', async (change) => {
    const listLevels = jest.fn(async (id: string) => [level(id, 8)]);
    const listVariants = async () => [{ ...variant, ...change }];
    await expect(
      readMedusaLocationStock(productId, variantId, locationId, { size: 'M' }, listVariants, listLevels),
    ).resolves.toEqual({ status: 'unconfirmed' });
    expect(listLevels).not.toHaveBeenCalled();
  });

  it('matches the current option values regardless of their order', async () => {
    const options = [
      { option_id: 'color', value: 'blue' },
      { option_id: 'size', value: 'M' },
    ];
    await expect(
      readMedusaLocationStock(
        productId,
        variantId,
        locationId,
        { size: 'M', color: 'blue' },
        async () => [{ ...variant, options }],
        async (id) => [level(id, 8)],
      ),
    ).resolves.toEqual({ status: 'reported', units: 4 });
  });

  it('never treats an unmanaged variant without location evidence as stocked', async () => {
    const listLevels = jest.fn();

    await expect(
      readMedusaLocationStock(
        productId,
        variantId,
        locationId,
        {},
        async () => [{ ...variant, manage_inventory: false }],
        listLevels,
      ),
    ).resolves.toEqual({ status: 'unconfirmed' });
    expect(listLevels).not.toHaveBeenCalled();
  });
});

describe('product used to select a stock variant', () => {
  const query = {
    isFetchedAfterMount: true,
    isFetching: false,
    isPaused: false,
    isSuccess: true,
    data: { product: { id: productId } },
  };

  it('requires the current product to match the product on screen', () => {
    expect(isCurrentStockProduct(query, productId, false)).toBe(true);
    expect(isCurrentStockProduct(query, 'prod_other', false)).toBe(false);
    expect(isCurrentStockProduct({ ...query, data: undefined }, productId, false)).toBe(false);
  });

  it('does not use a product while restoring the cache', () => {
    expect(isCurrentStockProduct(query, productId, true)).toBe(false);
  });

  it.each([{ isFetchedAfterMount: false }, { isFetching: true }, { isPaused: true }, { isSuccess: false }])(
    'withholds a cached variant while the product read is unresolved (%j)',
    (state) => {
      expect(isCurrentStockProduct({ ...query, ...state }, productId, false)).toBe(false);
    },
  );

  it.each(['', '   ', ' prod_selected '])('rejects malformed product IDs (%j)', (id) => {
    const data = { product: { id } };
    expect(isCurrentStockProduct({ ...query, data }, id, false)).toBe(false);
  });
});

describe('stock variant selection', () => {
  const options = [{ id: 'color' }, { id: 'size' }];
  const selection = { color: 'green', size: 'M' };
  const green = {
    id: 'variant_green',
    options: [
      { option_id: 'color', value: 'green' },
      { option_id: 'size', value: 'M' },
    ],
  };
  const blue = {
    id: 'variant_blue',
    options: [
      { option_id: 'color', value: 'blue' },
      { option_id: 'size', value: 'M' },
    ],
  };

  it('selects stock only for a unique complete match', () => {
    expect(resolveStockVariant(options, [blue, green], selection)).toEqual({
      status: 'matched',
      variantId: green.id,
    });
  });

  it.each(['', '   ', ' variant_green ', 42, null])('rejects malformed selected variant IDs (%j)', (id) => {
    const response = JSON.parse(JSON.stringify({ ...green, id }));
    expect(resolveStockVariant(options, [response], selection)).toEqual({ status: 'unconfirmed' });
  });

  it.each(['', '   ', ' size '])('rejects invalid option IDs even when the selection matches (%j)', (id) => {
    const variant = { id: green.id, options: [{ option_id: id, value: 'M' }] };
    expect(resolveStockVariant([{ id }], [variant], { [id]: 'M' })).toEqual({ status: 'unconfirmed' });
  });

  it.each(['', '   '])('does not request stock for an empty option value (%j)', (value) => {
    const variant = { id: green.id, options: [{ option_id: 'size', value }] };
    expect(resolveStockVariant([{ id: 'size' }], [variant], { size: value })).toEqual({ status: 'unconfirmed' });
  });

  it('does not choose an arbitrary variant when two variants have the same options', () => {
    expect(resolveStockVariant(options, [green, { ...green, id: 'variant_other' }], selection)).toEqual({
      status: 'unconfirmed',
    });
  });

  it('rejects a shared variant ID even when only one set of options matches', () => {
    expect(resolveStockVariant(options, [green, { ...blue, id: green.id }], selection)).toEqual({
      status: 'unconfirmed',
    });
  });

  it('does not confirm stock when no variant matches a complete selection', () => {
    expect(resolveStockVariant(options, [blue], selection)).toEqual({ status: 'unconfirmed' });
  });

  it('does not display stock for an option left over from a different product', () => {
    expect(resolveStockVariant(options, [green], { ...selection, material: 'leather' })).toEqual({
      status: 'unconfirmed',
    });
  });

  it('rejects conflicting values for the same variant option', () => {
    const conflicting = { ...green, options: [...green.options, { option_id: 'size', value: 'L' }] };
    expect(resolveStockVariant(options, [conflicting], selection)).toEqual({ status: 'unconfirmed' });
  });

  it('does not resolve a variant with choices when product options are missing', () => {
    expect(resolveStockVariant([], [green], {})).toEqual({ status: 'unconfirmed' });
  });

  it('waits for the cashier to choose every option', () => {
    expect(resolveStockVariant(options, [blue, green], { size: 'M' })).toEqual({ status: 'incomplete' });
  });

  it('accepts a singleton without options and treats several optionless variants as ambiguous', () => {
    expect(resolveStockVariant([], [{ id: 'only' }], {})).toEqual({ status: 'matched', variantId: 'only' });
    expect(resolveStockVariant([], [{ id: 'first' }, { id: 'second' }], {})).toEqual({ status: 'unconfirmed' });
  });
});

describe('stock product in the register channel', () => {
  const channelId = 'sc_register';
  const product = { id: productId, title: 'Blue shirt' };

  it('checks the exact product in the register channel even for an open product page', async () => {
    const list = jest.fn(async () => ({ products: [product], count: 1 }));
    await expect(isStockProductInChannel(productId, channelId, list, product.title)).resolves.toBe(true);
    expect(list.mock.calls).toEqual([[{ id: [productId], sales_channel_id: channelId, fields: 'id,title', limit: 2 }]]);
  });

  it('withholds a count under the old product name until the page refreshes', async () => {
    const renamed = { ...product, title: 'Red shirt' };
    const list = async () => ({ products: [renamed], count: 1 });
    await expect(isStockProductInChannel(productId, channelId, list, product.title)).resolves.toBe(false);
    await expect(isStockProductInChannel(productId, channelId, list, renamed.title)).resolves.toBe(true);
  });

  it.each(['', '   '])('rejects a missing display title (%j) before looking up stock', async (title) => {
    const list = jest.fn(async () => ({ products: [{ ...product, title }], count: 1 }));
    await expect(isStockProductInChannel(productId, channelId, list, title)).resolves.toBe(false);
    expect(list).not.toHaveBeenCalled();
  });

  it.each([
    { products: [], count: 0 },
    { products: [{ id: productId }], count: 1 },
    { products: [{ ...product, id: 'prod_other' }], count: 1 },
    { products: [product], count: 2 },
    { products: [product, product], count: 1 },
  ])('withholds stock for a missing, mismatched or ambiguous channel product (%j)', async (page) => {
    await expect(isStockProductInChannel(productId, channelId, async () => page, product.title)).resolves.toBe(false);
  });
});

describe('register location for stock reads', () => {
  const location = { id: locationId, name: 'Showroom' };
  const salesChannelId = 'sc_register';
  const channel = { id: salesChannelId, is_disabled: false };
  const settings = {
    isFetchedAfterMount: true,
    isFetching: false,
    isPaused: false,
    isSuccess: true,
    data: {
      configured_sales_channel_id: salesChannelId,
      sales_channel: channel,
      configured_stock_location_id: locationId,
      stock_location: location,
    },
  };

  it('does not use a location restored from persistent storage', () => {
    expect(getStockLocation(settings, true)).toBeUndefined();
    expect(getStockLocation({ ...settings, isFetchedAfterMount: false }, false)).toBeUndefined();
  });

  it.each([{ isFetching: true }, { isPaused: true }, { isSuccess: false }])(
    'withholds the old location while a settings refresh is unresolved (%j)',
    (state) => {
      expect(getStockLocation({ ...settings, ...state }, false)).toBeUndefined();
    },
  );

  it('rejects a response for another branch even if the location name matches', () => {
    const data = { ...settings.data, stock_location: { ...location, id: 'sl_other' } };
    expect(getStockLocation({ ...settings, data }, false)).toBeUndefined();
  });

  it.each([undefined, null, '', '   ', ' sl_selected '])(
    'requires a valid configured ID before trusting the returned location (%j)',
    (configuredId) => {
      const data = {
        ...settings.data,
        configured_stock_location_id: configuredId,
        stock_location: { ...location, id: configuredId ?? locationId },
      };
      expect(getStockLocation({ ...settings, data }, false)).toBeUndefined();
    },
  );

  it.each([
    { configured_sales_channel_id: undefined },
    { configured_sales_channel_id: 'sc_other' },
    { sales_channel: null },
    { sales_channel: { ...channel, is_disabled: true } },
  ])('requires the configured channel to match an active channel (%j)', (overrides) => {
    const data = { ...settings.data, ...overrides };
    expect(getStockLocation({ ...settings, data }, false)).toBeUndefined();
  });

  it('requires exactly one active link between the register location and its sales channel', () => {
    const other = { ...channel, id: 'sc_other' };
    const linked = { ...location, sales_channels: [other, channel] };
    expect(isLocationLinkedToChannel(linked, locationId, salesChannelId, location.name)).toBe(true);
    expect(isLocationLinkedToChannel(linked, 'sl_other', salesChannelId, location.name)).toBe(false);
    expect(isLocationLinkedToChannel(location, locationId, salesChannelId, location.name)).toBe(false);
  });

  it.each([
    { sales_channels: [] },
    { sales_channels: [{ ...channel, id: 'sc_other' }] },
    { sales_channels: [{ ...channel, is_disabled: true }] },
    { sales_channels: [channel, channel] },
  ])('rejects missing, disabled or ambiguous channel links (%j)', (links) => {
    expect(isLocationLinkedToChannel({ ...location, ...links }, locationId, salesChannelId, location.name)).toBe(false);
  });

  it('withholds stock for a renamed location until the register settings refresh', () => {
    const renamed = { ...location, name: 'Warehouse', sales_channels: [channel] };
    expect(isLocationLinkedToChannel(renamed, locationId, salesChannelId, location.name)).toBe(false);
    expect(isLocationLinkedToChannel(renamed, locationId, salesChannelId, renamed.name)).toBe(true);
  });

  it.each(['', '   '])('does not show a count for an unnamed register location (%j)', (name) => {
    const data = { ...settings.data, stock_location: { ...location, name } };
    expect(getStockLocation({ ...settings, data }, false)).toBeUndefined();
  });

  it('requires a configured location from the current settings read', () => {
    expect(getStockLocation({ ...settings, data: null }, false)).toBeUndefined();
    expect(getStockLocation({ ...settings, data: {} }, false)).toBeUndefined();
    expect(getStockLocation(settings, false)).toEqual({ ...location, salesChannelId });
  });
});

describe('stock demand for the current draft', () => {
  const channelId = 'sc_register';
  const line = { variant_id: variantId, quantity: 2 };
  const draft = {
    isFetchedAfterMount: true,
    isFetching: false,
    isPaused: false,
    isSuccess: true,
    data: { draft_order: { sales_channel_id: channelId, items: [line] } },
  };

  it('compares the proposed cart total for this variant only with stock at the register', () => {
    const items = [line, { ...line, variant_id: 'variant_other', quantity: 12 }, { ...line, quantity: 1 }];
    const data = { draft_order: { ...draft.data.draft_order, items } };
    const stock = { ...draft, data: { status: 'reported' as const, units: 4 } };
    const total = getStockDemand({ ...draft, data }, false, channelId, variantId, 2);
    expect(total).toBe(5);
    expect(getLocationStockDisplay(stock, false, total)).toEqual({
      status: 'reported',
      units: 4,
      exceedsStock: true,
    });
    const exact = getStockDemand(draft, false, channelId, variantId, 2);
    expect(getLocationStockDisplay(stock, false, exact)).toEqual({
      status: 'reported',
      units: 4,
      exceedsStock: false,
    });
  });

  it('compares just the selection when there is no draft or the draft has no items', () => {
    const empty = { draft_order: { sales_channel_id: channelId, items: [] } };
    expect(getStockDemand({ ...draft, data: null }, false, channelId, variantId, 2)).toBe(2);
    expect(getStockDemand({ ...draft, data: empty }, false, channelId, variantId, 2)).toBe(2);
  });

  it.each(['sc_other', null, undefined])('rejects a draft outside the register channel (%j)', (channel) => {
    const data = { draft_order: { ...draft.data.draft_order, sales_channel_id: channel } };
    expect(getStockDemand({ ...draft, data }, false, channelId, variantId, 1)).toBeUndefined();
  });

  it.each([{ isFetchedAfterMount: false }, { isFetching: true }, { isPaused: true }, { isSuccess: false }])(
    'never treats an unresolved draft as an empty cart (%j)',
    (state) => {
      expect(getStockDemand({ ...draft, ...state }, false, channelId, variantId, 1)).toBeUndefined();
    },
  );

  it.each([1, 2])('waits for all %s pending edits before comparing cart demand', (pending) => {
    // The draft hook optimistically removes a line before the server accepts the deletion.
    const empty = { draft_order: { sales_channel_id: channelId, items: [] } };
    expect(getStockDemand({ ...draft, data: empty }, false, channelId, variantId, 3, pending)).toBeUndefined();
    expect(getStockDemand({ ...draft, data: null }, false, channelId, variantId, 3, pending)).toBeUndefined();
    expect(getStockDemand({ ...draft, data: empty }, false, channelId, variantId, 3, 0)).toBe(3);
    expect(getStockDemand(draft, false, channelId, variantId, 3, 0)).toBe(5);
  });

  it('requires a current item list before comparing stock', () => {
    const data = { draft_order: { sales_channel_id: channelId } };
    expect(getStockDemand(draft, true, channelId, variantId, 1)).toBeUndefined();
    expect(getStockDemand({ ...draft, data }, false, channelId, variantId, 1)).toBeUndefined();
    expect(getStockDemand({ ...draft, data: undefined }, false, channelId, variantId, 1)).toBeUndefined();
  });

  it.each([
    { variant_id: null },
    { quantity: -1 },
    { quantity: 0.5 },
    { quantity: Number.MAX_SAFE_INTEGER },
  ])('leaves ambiguous or unsafe totals unconfirmed (%j)', (change) => {
    const data = { draft_order: { ...draft.data.draft_order, items: [{ ...line, ...change }] } };
    expect(getStockDemand({ ...draft, data }, false, channelId, variantId, 1)).toBeUndefined();
  });
});

describe('register location stock display', () => {
  const fresh = {
    isFetchedAfterMount: true,
    isFetching: false,
    isPaused: false,
    isSuccess: true,
    data: { status: 'reported', units: 4 } as const,
  };

  it('waits for a new read after receiving a persisted stock count', () => {
    expect(getLocationStockDisplay(fresh, true, 1)).toEqual({ status: 'checking' });
    expect(getLocationStockDisplay({ ...fresh, isFetchedAfterMount: false }, false, 1)).toEqual({
      status: 'unconfirmed',
    });
    expect(getLocationStockDisplay({ ...fresh, isFetching: true }, false, 1)).toEqual({ status: 'checking' });
  });

  it('does not reuse the old number after a paused or failed request', () => {
    expect(getLocationStockDisplay({ ...fresh, isPaused: true }, false, 1)).toEqual({ status: 'unconfirmed' });
    expect(getLocationStockDisplay({ ...fresh, isSuccess: false }, false, 1)).toEqual({ status: 'unconfirmed' });
  });

  it.each([undefined, 0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'does not compare missing or invalid demand (%s) against the reported stock',
    (quantity) => {
      expect(getLocationStockDisplay(fresh, false, quantity)).toEqual({ status: 'unconfirmed' });
    },
  );

  it.each([
    { units: 4, quantity: 1, exceedsStock: false },
    { units: 4, quantity: 4, exceedsStock: false },
    { units: 4, quantity: 5, exceedsStock: true },
    { units: 0, quantity: 1, exceedsStock: true },
  ])('compares $units reported units against $quantity selected', ({ units, quantity, exceedsStock }) => {
    const query = { ...fresh, data: { status: 'reported' as const, units } };
    expect(getLocationStockDisplay(query, false, quantity)).toEqual({ status: 'reported', units, exceedsStock });
  });
});
