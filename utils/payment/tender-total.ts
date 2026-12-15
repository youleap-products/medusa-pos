type TenderForValidation = {
  method: 'cash' | 'card';
  amount: number;
  caspit_uid?: string;
};

export function parseTenderAmount(input: string): number {
  const value = input.trim();
  if (!/^(?:\d+(?:[.,]\d{0,2})?|[.,]\d{1,2})$/.test(value)) return 0;

  const [whole, fraction = ''] = value.split(/[.,]/);
  const minorUnits = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  return Number.isSafeInteger(minorUnits) && minorUnits > 0 ? minorUnits : 0;
}

/** Check the applied tender amounts before converting the Medusa draft. */
export function validateTenderTotal(tenders: readonly TenderForValidation[], draftTotal: number | undefined) {
  const total = typeof draftTotal === 'number' && draftTotal >= 0 ? Math.round(draftTotal * 100) : NaN;
  if (!Number.isSafeInteger(total)) {
    throw new Error('Cannot verify the current order total. Review the order before completing it.');
  }
  if (tenders.length === 0) {
    throw new Error('At least one tender is required to complete the order');
  }

  const cardReferences = new Set<string>();
  let appliedTotal = 0;
  for (const tender of tenders) {
    if (!Number.isSafeInteger(tender.amount) || tender.amount < 0) {
      throw new Error('Tender amounts must be whole non-negative minor currency units.');
    }
    if (tender.amount === 0 && (total !== 0 || tenders.length !== 1 || tender.method !== 'cash')) {
      throw new Error('Only a free order may have a single zero-amount cash tender.');
    }
    if (tender.method === 'card') {
      const reference = tender.caspit_uid?.trim();
      if (!reference || cardReferences.has(reference)) {
        throw new Error('Each card tender requires a distinct terminal transaction reference. Reconcile before retrying.');
      }
      cardReferences.add(reference);
    }
    appliedTotal += tender.amount;
    if (!Number.isSafeInteger(appliedTotal) || appliedTotal > total) {
      throw new Error('Tenders do not match the current order total. Reconcile before retrying.');
    }
  }

  if (appliedTotal !== total) {
    throw new Error('Tenders do not match the current order total. Reconcile before retrying.');
  }
}
