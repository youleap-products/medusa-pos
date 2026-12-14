import { validateTenderTotal } from '../tender-total';

const mixedTenders = [
  { method: 'cash' as const, amount: 2850 },
  { method: 'card' as const, amount: 1280, caspit_uid: 'terminal-1280' },
];

test('accepts mixed cash and card with the same total as the current draft', () => {
  expect(() => validateTenderTotal(mixedTenders, 41.3)).not.toThrow();
});

test.each([41.29, 41.31])('rejects both an underpay and an overpay after repricing to %s', (total) => {
  expect(() => validateTenderTotal(mixedTenders, total)).toThrow('do not match');
});

test.each([undefined, NaN, Infinity, -0.001])('rejects an unverifiable draft total %s', (total) => {
  expect(() => validateTenderTotal(mixedTenders, total)).toThrow('Cannot verify');
});

test.each([-1, 1.5, NaN, Infinity])('rejects invalid tender amount %s', (amount) => {
  expect(() => validateTenderTotal([{ method: 'cash', amount }], 10)).toThrow('minor currency units');
});

test('rejects a card tender without a transaction reference', () => {
  expect(() => validateTenderTotal([{ method: 'card', amount: 1000, caspit_uid: ' ' }], 10)).toThrow('reference');
});

test('blocks counting a single card transaction twice', () => {
  const card = mixedTenders[1];
  expect(() => validateTenderTotal([card, { ...card, caspit_uid: ` ${card.caspit_uid} ` }], 25.6)).toThrow('distinct');
});

test('retains the existing zero-amount cash convention for free orders', () => {
  expect(() => validateTenderTotal([{ method: 'cash', amount: 0 }], 0)).not.toThrow();
  expect(() => validateTenderTotal([], 0)).toThrow('At least one tender');
});
