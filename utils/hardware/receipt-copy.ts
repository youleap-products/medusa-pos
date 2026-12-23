// Simulated receipt printer. The only input is a verified, already paid document.
// Neither the checkout callback nor the drawer exists in this interface.
export type CopySource = { sale: string; clerk: string; location: string; amount: number; customer: string };
export type Copy = { sale: string; amount: number; quantity: number; label: 'DEMO COPY' };
export interface CopyPrinter {
  reconnect(): Promise<boolean>;
  printCopy(copy: Copy): Promise<void>;
}
export function receiptCopy(expected: CopySource, read: () => Promise<unknown>, printer: CopyPrinter) {
  let busy = false,
    printed = false;
  const proof = { ...expected };
  return async () => {
    if (busy || printed) return null;
    busy = true;
    try {
      if (
        !Object.values(proof).every(Boolean) ||
        !Number.isSafeInteger(proof.amount) ||
        proof.amount <= 0 ||
        !(await printer.reconnect())
      )
        return null;
      const doc = (await read()) as Record<string, unknown>;
      if (
        !doc ||
        !Object.entries(proof).every(([k, v]) => doc[k] === v) ||
        doc.type !== 'demo-only' ||
        doc.currency !== 'ils' ||
        typeof doc.quantity !== 'number' ||
        !Number.isSafeInteger(doc.quantity) ||
        doc.quantity < 1 ||
        doc.quantity > 3 ||
        doc.amount !== doc.quantity * 100000
      )
        return null;
      const copy = Object.freeze({
        sale: proof.sale,
        amount: proof.amount,
        quantity: doc.quantity,
        label: 'DEMO COPY',
      } as const);
      printed = true; // Even loss of the print acknowledgement must not trigger an automatic replay.
      await printer.printCopy(copy);
      return copy;
    } catch {
      return null;
    } finally {
      busy = false;
    }
  };
}
