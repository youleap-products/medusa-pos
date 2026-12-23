export function getOpeningBalancePrecision(currency: string): number {
  const format = new Intl.NumberFormat('en', { style: 'currency', currency });
  return format.resolvedOptions().maximumFractionDigits ?? 0;
}

export function parseOpeningBalance(input: string, fractionDigits: number): number | null {
  const amount = /^(\d+)(?:[.,](\d+))?$/.exec(input.trim());
  if (!amount) {
    return null;
  }

  const [, whole, fraction = ''] = amount;
  if (fraction.length > fractionDigits) {
    return null;
  }

  const minorUnits = Number(whole + fraction.padEnd(fractionDigits, '0'));
  return Number.isSafeInteger(minorUnits) ? minorUnits : null;
}

export function formatOpeningBalance(minorUnits: number, fractionDigits: number, currency: string): string {
  const digits = String(minorUnits).padStart(fractionDigits + 1, '0');
  const amount = fractionDigits ? `${digits.slice(0, -fractionDigits)}.${digits.slice(-fractionDigits)}` : digits;
  return `${amount} ${currency.toUpperCase()}`;
}
