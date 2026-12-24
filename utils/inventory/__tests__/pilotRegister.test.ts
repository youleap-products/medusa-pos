import { changeQuantity, lookup, quote } from '../../../components/pilot/registerCart';
import { createPilotBook } from '../pilotBook';
import { pilotCustomers, pilotProducts } from '../pilotCatalog';
import { createPilotDay } from '../pilotDay';

test('a shared barcode requires a choice, a missing one finds no match', () => {
  expect(lookup('729000100002').products.map(p => p.id)).toEqual(['item-2', 'item-3']);
  expect(lookup('729000100001').products).toEqual([pilotProducts[0]]);
  expect(lookup(' demo-0001 ').exact).toBe(true);
  expect(lookup('unknown-sku').products).toHaveLength(0);
  expect(lookup('טבעת זהב').products).toHaveLength(1);
});

test('separate intentional scans respect stock and bind the cart to the selected customer', () => {
  const product = lookup('729000100001').products[0];
  const once = changeQuantity({}, product, 1, 2);
  const twice = changeQuantity(once, product, 1, 2);
  expect(changeQuantity(twice, product, 1, 2)).toEqual(twice);
  expect(changeQuantity({}, pilotProducts[3], 1, 0)).toEqual({});
  expect(quote('guest', twice).totalAgorot).toEqual(200000);
  expect(quote('guest', once).cartKey).not.toBe(quote('customer-1', once).cartKey);
  expect(quote('guest', changeQuantity(once, product, -1, 2)).units).toBe(0);
});

test('a second session on the same inventory book always issues a different receipt', () => {
  const book = createPilotBook(pilotProducts, pilotCustomers);
  const cart = { customerId: 'guest', ...quote('guest', { 'item-1': 1 }) };
  const documents = [1, 2].map(() => {
    const day = createPilotDay(book);
    day.open(0);
    day.pay(cart, 'card', cart.totalAgorot, 'approved');
    day.handover(false);
    return day.view().last!.documentId;
  });
  expect(new Set(documents).size).toBe(2);
  expect(book.available('item-1')).toBe(10);
});
