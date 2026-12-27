// Only the dedicated Web training build supports variable-price practice items.
export function migrationPracticeEnabled() {
  return (
    __DEV__ &&
    process.env.EXPO_PUBLIC_POS_MIGRATION === '1' &&
    process.env.EXPO_PUBLIC_POS_SUITE === '1' &&
    process.env.EXPO_PUBLIC_PAYMENT_PROVIDER === 'mock' &&
    typeof window !== 'undefined' &&
    /^http:\/\/127\.0\.0\.1:\d+$/.test(window.location?.origin)
  );
}

export function practiceLineTotal(quantity: number, amount: number) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 3) return false;
  // The import endpoint re-reads the catalog price. Medusa checks the unit price
  // before claiming stock, authorizing each tender and committing the sale.
  if (migrationPracticeEnabled()) {
    return Number.isSafeInteger(amount) && amount > 0 && amount <= 300000 && amount % quantity === 0;
  }
  return quantity * 100000 === amount;
}
