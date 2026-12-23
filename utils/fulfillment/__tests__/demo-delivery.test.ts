import { allowDemoDelivery, confirmedDelivery } from '../demo-delivery';

test('requires explicit simulation on this machine', () => {
  const here = 'http://127.0.0.1:18981';
  expect(allowDemoDelivery(true, '1', here)).toBe(true);
  expect(allowDemoDelivery(false, '1', here)).toBe(false);
  expect(allowDemoDelivery(true, undefined, here)).toBe(false);
  expect(allowDemoDelivery(true, '1', 'https://shop.example')).toBe(false);
  expect(allowDemoDelivery(true, '1', here + '@shop.example')).toBe(false);
});

test('only an explicit confirmation for the selected order and fulfillment is accepted', () => {
  const reply = { order_id: 'o', fulfillment_id: 'f', delivered: true };
  expect(confirmedDelivery(reply, 'o', 'f')).toBe(true);
  expect(confirmedDelivery(reply, 'x', 'f')).toBe(false);
  expect(confirmedDelivery(reply, 'o', 'x')).toBe(false);
  expect(confirmedDelivery({ ...reply, delivered: 'true' }, 'o', 'f')).toBe(false);
  expect(confirmedDelivery(null, 'o', 'f')).toBe(false);
});
