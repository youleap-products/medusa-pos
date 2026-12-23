import { PickupUnconfirmedError, preparePickupItems, snapshotPickup, verifyPickup } from '../pickup';

const clerk = 'demo';
const server = 'http://127.0.0.1';
const line = (id: string, quantity = 1, fulfilled = 0) => ({
  id,
  variant_id: 'same-sku',
  quantity,
  detail: { fulfilled_quantity: fulfilled },
});
const first = line('a');
const second = line('b', 2, 1);
const order = {
  id: 'example',
  status: 'completed',
  payment_status: 'captured',
  currency_code: 'ils',
  customer_id: 'shopper',
  metadata: { pos_shipping_option_id: 'pickup' },
  items: [first, second],
};
const confirmation = snapshotPickup(order, clerk, server);

test('two lines of the same SKU stay distinct and only remaining quantities can be picked', () => {
  const { items } = verifyPickup(confirmation, { ...order, items: [second, first] }, clerk, server);
  expect(items).toEqual([
    { id: 'b', quantity: 1 },
    { id: 'a', quantity: 1 },
  ]);
});
test('dialog snapshot does not follow later changes to a line', () => {
  const local = { ...order, items: [line('a')] };
  const frozen = snapshotPickup(local, clerk, server);
  local.items[0].quantity++;
  expect(() => verifyPickup(frozen, local, clerk, server)).toThrow(/changed/);
});

test.each([
  { id: 'other' },
  { customer_id: 'other' },
  { status: 'canceled' },
  { payment_status: 'refunded' },
  { currency_code: 'usd' },
  { metadata: { pos_shipping_option_id: 'other' } },
  { items: [first] },
  { items: [first, second, line('c')] },
  { items: [first, line('different', 2, 1)] },
  { items: [first, { ...second, variant_id: 'other' }] },
  { items: [first, line('b', 1, 0)] },
  { items: [first, line('b', 2, 2)] },
  { items: [line('a', 2), line('b', 1, 1)] },
  { items: [first, { ...second, detail: null }] },
])('stale or different order fails before dispatch %#', (change) => {
  expect(() => verifyPickup(confirmation, { ...order, ...change }, clerk, server)).toThrow(/changed/);
});

test.each([
  ['other', server],
  [clerk, 'http://localhost'],
  ['', server],
  [clerk, ''],
])('register context mismatch %#', (user, host) => {
  expect(() => verifyPickup(confirmation, order, user, host)).toThrow(/changed/);
});

test.each([
  [line('')],
  [line(' a')],
  [line('a'), line('a')],
  [line('a', 0)],
  [line('a', -1)],
  [line('a', 1.1)],
  [line('a', NaN)],
  [line('a', Infinity)],
  [line('a', Number.MAX_SAFE_INTEGER + 1)],
  [line('a', 1, 2)],
  [line('a', 2, -1)],
  [line('a', 2, 0.5)],
  [line('a', 2, NaN)],
])('one malformed entry stops the full list %#', (...bad) => {
  expect(() => preparePickupItems('invalid', [second, ...bad])).toThrow(PickupUnconfirmedError);
});
test('duplicate id in both reads cannot serve as two items', () => {
  const duplicated = { ...order, items: [first, first] };
  expect(() => verifyPickup(snapshotPickup(duplicated, clerk, server), duplicated, clerk, server)).toThrow(/changed/);
  expect(() => verifyPickup(confirmation, duplicated, clerk, server)).toThrow(PickupUnconfirmedError);
});
test('missing fulfillment counters in both reads are not proof of zero', () => {
  const missing = { ...order, items: [{ ...first, detail: null }] };
  expect(() => verifyPickup(snapshotPickup(missing, clerk, server), missing, clerk, server)).toThrow(/changed/);
});
test('a line that was already complete may not disappear or regress', () => {
  const id = 'partial';
  preparePickupItems(id, [line('a', 1, 1), second]).acknowledge();
  expect(() => preparePickupItems(id, [line('b', 3, 2)])).toThrow(PickupUnconfirmedError);
  expect(() => preparePickupItems(id, [first, line('b', 3, 2)])).toThrow(PickupUnconfirmedError);
  expect(preparePickupItems(id, [line('a', 1, 1), line('b', 3, 2)]).items).toEqual([{ id: 'b', quantity: 1 }]);
});
test('a late acknowledgement cannot lower a previous mark', () => {
  const id = 'late';
  const late = preparePickupItems(id, [first]);
  preparePickupItems(id, [line('a', 2), second]).acknowledge();
  late.acknowledge();
  expect(() => preparePickupItems(id, [line('a', 2, 1), line('b', 2, 2)])).toThrow(PickupUnconfirmedError);
  expect(() => preparePickupItems(id, [line('a', 3, 2)])).toThrow(PickupUnconfirmedError);
});
