import { checkTenderDraft, matchesTenderDraft, parseTenderAmount, validateTenderCurrency, validateTenderTotal } from '../tender-total';

const mixedTenders = [
  { method: 'cash' as const, amount: 2850 },
  { method: 'card' as const, amount: 1280, caspit_uid: 'terminal-1280' },
];

test.each([
  ['12', 1200],
  ['12.', 1200],
  ['12.50', 1250],
  ['12,50', 1250],
  ['.5', 50],
  [',05', 5],
  [' 0.01 ', 1],
])('converts a complete tender amount %p to exact minor units', (input, amount) => {
  expect(parseTenderAmount(input)).toBe(amount);
});

test.each(['', '0', '-4', '12.345', '12.50abc', '12.5.0', '1e2', '1,234.00', '90071992547409.92'])(
  'rejects ambiguous or unsafe tender input %p before payment',
  input => expect(parseTenderAmount(input)).toBe(0),
);

test('compares supported currency codes without requiring identical case or padding', () => {
  expect(() => validateTenderCurrency([{ currencyCode: 'ILS' }, { currencyCode: ' ils ' }], 'ils')).not.toThrow();
});

test('rejects different currency on any one of the existing tenders', () => {
  expect(() => validateTenderCurrency([{ currencyCode: 'ils' }, { currencyCode: 'usd' }], 'ils'))
    .toThrow('differs from an existing tender');
});

test.each([undefined, '', '376'])('requires an authoritative order currency when the source returns %p', currency => {
  expect(() => validateTenderCurrency([], currency)).toThrow('verify its currency');
});

const line = { id: 'line_1', quantity: 1, unit_price: 41.3, total: 41.3, tax_total: 0, discount_total: 0 };
const tenderDraft = {
  id: 'order_draft', status: 'draft', total: 41.3, currency_code: 'ils', customer_id: 'customer_1',
  items: [line], tax_total: 0, discount_total: 0,
};
const displayedDraft = { id: 'order_draft', totalMinorUnits: 4130, currencyCode: 'ILS', cart: tenderDraft };

test.each([
  { customer_id: 'customer_2' },
  { items: [] },
  { items: [{ ...line, id: 'replacement' }] },
  { items: [{ ...line, quantity: 2 }] },
  { items: [{ ...line, unit_price: 42 }] },
  { items: [{ ...line, tax_total: 1 }] },
  { items: [{ ...line, discount_total: 1 }] },
  { discount_total: 1 },
])('blocks a same-total cart change before taking cash or card %p', async change => {
  const read = async () => ({ ...tenderDraft, ...change });
  await expect(checkTenderDraft(displayedDraft, read, () => true)).resolves.toBe('changed');
});

test('rejects an incomplete cart response even when the amount matches', async () => {
  const incomplete = { ...tenderDraft, items: undefined } as unknown as typeof tenderDraft;
  await expect(checkTenderDraft(displayedDraft, async () => incomplete, () => true)).resolves.toBe('changed');
});

test('permits hardware when the latest draft matches the displayed total and currency', () => {
  expect(matchesTenderDraft(tenderDraft, displayedDraft)).toBe(true);
});

test.each([
  undefined,
  { ...tenderDraft, id: 'order_other' },
  { ...tenderDraft, status: 'completed' },
  { ...tenderDraft, total: 41.31 },
  { ...tenderDraft, total: undefined },
  { ...tenderDraft, currency_code: 'usd' },
  { ...tenderDraft, currency_code: undefined },
])('requires review before hardware when Medusa returns %p', draft => {
  // The server can omit required SDK fields in a partial response.
  expect(matchesTenderDraft(draft as typeof tenderDraft | undefined, displayedDraft)).toBe(false);
});

test('does not check a draft from a checkout the cashier has left', async () => {
  const readDraft = jest.fn();
  await expect(checkTenderDraft(displayedDraft, readDraft, () => false)).resolves.toBe('abandoned');
  expect(readDraft).not.toHaveBeenCalled();
});

test('abandons a late matching result when the checkout loses focus during the read', async () => {
  let focused = true;
  let resolveRead!: (draft: typeof tenderDraft) => void;
  const result = new Promise<typeof tenderDraft>(resolve => { resolveRead = resolve; });
  const check = checkTenderDraft(displayedDraft, () => result, () => focused);
  focused = false;
  resolveRead(tenderDraft);
  await expect(check).resolves.toBe('abandoned');
});

test('confirms only a matching draft while the checkout is still active', async () => {
  await expect(checkTenderDraft(displayedDraft, async () => tenderDraft, () => true)).resolves.toBe('ready');
  await expect(checkTenderDraft(displayedDraft, async () => ({ ...tenderDraft, total: 41.31 }), () => true))
    .resolves.toBe('changed');
});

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
