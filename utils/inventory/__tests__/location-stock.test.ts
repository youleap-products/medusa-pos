import { readMedusaLocationStock } from '../location-stock';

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
  manage_inventory: true,
  inventory_items: [itemLink('item_a', 2), itemLink('item_b', 1)],
};

const level = (itemId: string, availableQuantity: number | null, atLocation = locationId) => ({
  inventory_item_id: itemId,
  location_id: atLocation,
  available_quantity: availableQuantity,
});

describe('Medusa stock for a register location', () => {
  it('uses the limiting inventory component after accounting for units per variant', async () => {
    const listLevels = jest.fn(async (id: string) => [level(id, id === 'item_a' ? 7 : 10)]);

    await expect(readMedusaLocationStock(variantId, locationId, async () => [variant], listLevels)).resolves.toEqual({
      status: 'reported',
      units: 3,
    });
    expect(listLevels.mock.calls).toEqual([
      ['item_a', locationId],
      ['item_b', locationId],
    ]);
  });

  it('reports zero only when returned levels establish no units can be assembled', async () => {
    await expect(
      readMedusaLocationStock(
        variantId,
        locationId,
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
          variantId,
          locationId,
          async () => [variant],
          async (id) => (id === 'item_a' ? [...fixture] : [level(id, 10)]),
        ),
      ).resolves.toEqual({ status: 'unconfirmed' });
    },
  );

  it('never treats an unmanaged variant without location evidence as stocked', async () => {
    const listLevels = jest.fn();

    await expect(
      readMedusaLocationStock(variantId, locationId, async () => [{ ...variant, manage_inventory: false }], listLevels),
    ).resolves.toEqual({ status: 'unconfirmed' });
    expect(listLevels).not.toHaveBeenCalled();
  });
});
