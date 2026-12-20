import { sameDraftPrice, sourcePrice } from '../source-price';

describe('sourcePrice', () => {
  it('preserves the final source amount after the company price and additional discount', () => {
    const server = { unit_price: 117.9, quantity: 1, discount_total: 5.89, total: 112.01, tax_total: 0 };
    expect(sourcePrice(server)).toEqual({ beforeTax: 112.01, tax: 0, total: 112.01, savings: 5.89 });
  });

  it('displays tax separately and keeps the exact line total when unit rounding differs', () => {
    const server = { quantity: 3, unit_price: 33.33, total: 118, tax_total: 18, discount_total: 0 };
    expect(sourcePrice(server)).toEqual({ beforeTax: 100, tax: 18, total: 118, savings: null });
  });

  it('uses the server tax for a fixed-net item without any local rate', () => {
    expect(sourcePrice({ total: 108.75, tax_total: 8.75, discount_total: 0 })?.beforeTax).toBe(100);
  });

  it('preserves a free line with a fully applied adjustment', () => {
    expect(sourcePrice({ total: 0, tax_total: 0, discount_total: 10 })?.total).toBe(0);
  });

  it.each([Number.NaN, Infinity, -1, 101])('treats unusable tax %p as unknown', (tax_total) => {
    expect(sourcePrice({ total: 100, tax_total, discount_total: 10 })).toBeNull();
  });
});

describe('sameDraftPrice', () => {
  const line = { id: 'line', quantity: 1, unit_price: 117.9, total: 112.01, tax_total: 0, discount_total: 5.89 };
  const draft = {
    id: 'draft',
    customer_id: 'company',
    total: 112.01,
    currency_code: 'ils',
    tax_total: 0,
    discount_total: 5.89,
    items: [line],
  };

  it.each([
    { id: 'other' },
    { quantity: 2 },
    { unit_price: 120 },
    { tax_total: 1 },
    { discount_total: 0 },
    { total: 100 },
  ])('blocks stale line data even if the order total matches %p', (change) => {
    expect(sameDraftPrice(draft, { ...draft, items: [{ ...line, ...change }] })).toBe(false);
  });

  it('allows reordered lines but rejects duplicate IDs', () => {
    const second = { ...line, id: 'other' };
    const pair = { ...draft, items: [line, second], total: 224.02, discount_total: 11.78 };
    expect(sameDraftPrice(pair, { ...pair, items: [second, line] })).toBe(true);
    expect(sameDraftPrice(pair, { ...pair, items: [line, line] })).toBe(false);
  });

  it('accepts agreement between route and active cart', () => {
    expect(sameDraftPrice(draft, { ...draft })).toBe(true);
  });

  it.each([{ id: 'other' }, { customer_id: 'guest' }, { total: 124.45 }, { currency_code: 'usd' }])(
    'blocks a mismatched checkout %p',
    (change) => {
      expect(sameDraftPrice(draft, { ...draft, ...change })).toBe(false);
    },
  );

  it('blocks missing cart and invalid totals', () => {
    expect(sameDraftPrice(draft, undefined)).toBe(false);
    const bad = { ...draft, total: Infinity };
    expect(sameDraftPrice(bad, bad)).toBe(false);
  });
});
