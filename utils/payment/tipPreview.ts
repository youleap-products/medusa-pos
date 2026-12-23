/** Pure preview only. Never create tenders or modify the sale amount. */
export function previewTip(saleAgorot: number, input: string) {
  if (!Number.isSafeInteger(saleAgorot) || saleAgorot <= 0) return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(input || '0');
  if (!match) return null;

  const tipAgorot = Number(match[1] + (match[2] ?? '').padEnd(2, '0'));
  const totalAgorot = saleAgorot + tipAgorot;
  if (!Number.isSafeInteger(totalAgorot)) return null;
  return { saleAgorot, tipAgorot, totalAgorot };
}
