// Synthetic north register only. This allocation describes one manual Medusa payment.
const total = 100_000;
type Tender = { cashAgorot: number; cardAgorot: number };

function amount(n: unknown): n is number {
  return typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 && n <= total;
}

export function parseTender(value: unknown): Tender {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !Object.hasOwn(value, 'cashAgorot') || !Object.hasOwn(value, 'cardAgorot'))
    throw Error('INVALID_DEMO_TENDER');
  const { cashAgorot, cardAgorot } = value as Record<string, unknown>;
  if (!amount(cashAgorot) || !amount(cardAgorot) || cashAgorot + cardAgorot !== total)
    throw Error('INVALID_DEMO_TENDER');
  return { cashAgorot, cardAgorot };
}

export function reconcileTender(value: unknown, capturedAgorot: number, refundedAgorot: number) {
  const original = parseTender(value);
  if (capturedAgorot !== total || (refundedAgorot !== 0 && refundedAgorot !== total))
    throw Error('UNBALANCED_DEMO_TENDER');
  return {
    ...original,
    cashRefundAgorot: refundedAgorot ? original.cashAgorot : 0,
    cardRefundAgorot: refundedAgorot ? original.cardAgorot : 0,
    netAgorot: capturedAgorot - refundedAgorot,
  };
}
