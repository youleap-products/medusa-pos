import type { Printer } from '../../types';

/** Unsupported hardware cannot accept a receipt. */
export class NoopPrinter implements Printer {
  async printReceipt(): Promise<void> {
    throw new Error('Receipt printing is unavailable on this device.');
  }
}
