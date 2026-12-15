import { formatOpeningBalance, getOpeningBalancePrecision, parseOpeningBalance } from '../opening-balance';

describe('opening balance', () => {
  test.each([
    ['0', 0],
    ['005', 500],
    [' 12,5 ', 1250],
    ['1.01', 101],
    ['90071992547409.91', Number.MAX_SAFE_INTEGER],
  ])('parses %p directly in minor units', (input, minorUnits) => {
    expect(parseOpeningBalance(input, 2)).toBe(minorUnits);
  });

  test.each(['', '  ', '-1', '1.234', '1,000.25', '1e3', 'Infinity', '90071992547409.92'])(
    'rejects an invalid count %p',
    (input) => {
      expect(parseOpeningBalance(input, 2)).toBeNull();
    },
  );

  it('uses the precision of the configured currency', () => {
    expect(getOpeningBalancePrecision('ils')).toBe(2);
    expect(parseOpeningBalance('12.1', getOpeningBalancePrecision('JPY'))).toBeNull();
    expect(parseOpeningBalance('12', getOpeningBalancePrecision('JPY'))).toBe(12);
    expect(parseOpeningBalance('0.001', getOpeningBalancePrecision('KWD'))).toBe(1);
  });

  it('formats without rounding minor units back to a float', () => {
    expect(formatOpeningBalance(0, 2, 'ils')).toBe('0.00 ILS');
    expect(formatOpeningBalance(1, 3, 'kwd')).toBe('0.001 KWD');
    expect(formatOpeningBalance(12, 0, 'jpy')).toBe('12 JPY');
    expect(formatOpeningBalance(Number.MAX_SAFE_INTEGER, 2, 'ils')).toBe('90071992547409.91 ILS');
  });
});
