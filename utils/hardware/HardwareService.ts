import { Platform } from 'react-native';
import { getCashDrawer, getPrinter } from './registry';
import { isHardwareEnabled } from './settings';
import type { CashDrawer, HardwareProviderKey, Printer, ReceiptData } from './types';

/**
 * Resolves the active hardware provider key.
 *
 * Order of precedence:
 *   1. `EXPO_PUBLIC_HARDWARE_PROVIDER` env var (`'sunmi'` | `'noop'`)
 *   2. Android → `'sunmi'` (the only supported Android target today)
 *   3. Anything else → `'noop'`
 */
function resolveProviderKey(): HardwareProviderKey {
  const fromEnv = process.env.EXPO_PUBLIC_HARDWARE_PROVIDER as HardwareProviderKey | undefined;
  if (fromEnv) return fromEnv;
  return Platform.OS === 'android' ? 'sunmi' : 'noop';
}

/**
 * Singleton facade over the active printer + cash drawer providers.
 * Checkout code calls this service — never a provider directly — so swapping
 * hardware (e.g. moving off Sunmi) requires only registering a new provider.
 */
class HardwareService {
  private printer: Printer;
  private cashDrawer: CashDrawer;
  private pendingPrinterTest?: Promise<void>;
  private pendingDrawerTest?: Promise<void>;

  constructor() {
    const key = resolveProviderKey();
    this.printer = getPrinter(key);
    this.cashDrawer = getCashDrawer(key);
  }

  async printReceipt(data: ReceiptData): Promise<void> {
    if (!isHardwareEnabled('printer')) {
      console.log('[HardwareService] printReceipt skipped — printer disabled in settings');
      return;
    }
    // Printing is optional after payment. The settings diagnostic calls the
    // adapter directly so it can show a failure without affecting the sale.
    try {
      await this.printer.printReceipt(data);
    } catch {
      console.warn('[HardwareService] Could not send the receipt to the printer');
    }
  }

  openCashDrawer(isCurrent: () => boolean = () => true): Promise<void> {
    if (!isHardwareEnabled('cashDrawer')) return Promise.resolve();
    return this.cashDrawer.open(() => isCurrent() && isHardwareEnabled('cashDrawer'));
  }

  getCashDrawerStatus(): Promise<boolean> | undefined {
    if (!isHardwareEnabled('cashDrawer')) return undefined;
    return this.cashDrawer.getStatus?.();
  }

  /**
   * Fire the cash drawer directly, ignoring the enable flag. Used by the
   * hardware settings screen so a cashier can verify the device works even
   * when the feature is currently disabled.
   */
  testCashDrawer(): Promise<void> {
    if (this.pendingDrawerTest) return this.pendingDrawerTest;
    this.pendingDrawerTest = this.cashDrawer.open().finally(() => {
      this.pendingDrawerTest = undefined;
    });
    return this.pendingDrawerTest;
  }

  /**
   * Print a canned diagnostic receipt — same path as a real sale, but with
   * sample data. Ignores the enable flag (same reason as `testCashDrawer`).
   */
  testPrinter(): Promise<void> {
    if (this.pendingPrinterTest) return this.pendingPrinterTest;

    const sample: ReceiptData = {
      items: [
        { title: 'Hardware test print', quantity: 1, unitPrice: 100 },
      ],
      subtotal: 100,
      taxTotal: 0,
      discountTotal: 0,
      total: 100,
      currencyCode: 'ils',
      tenders: [{ method: 'cash', amount: 100 }],
    };
    // Two presses before the button disables must share one diagnostic,
    // including an uncertain dispatch result. Real sales stay independent.
    this.pendingPrinterTest = this.printer.printReceipt(sample, 'diagnostic').finally(() => {
      this.pendingPrinterTest = undefined;
    });
    return this.pendingPrinterTest;
  }
}

export const hardwareService = new HardwareService();
