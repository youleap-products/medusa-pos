import { PrintStatusUnknownError, type Printer, type ReceiptData } from '../../types';
import { getSunmiService } from './sunmi-service';

// Native printer controls, line separators and directional overrides.
// eslint-disable-next-line no-control-regex
const unsafePrintText = /[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]+/g;

const printerCommands = [
  'commitPrinterBuffer',
  'printerInit',
  'setAlignment',
  'setFontSize',
  'setFontWeight',
  'printerText',
  'lineWrap',
];

function getReadyPrinter() {
  // A native getter can throw even before any command is sent. Keep its
  // details out of the settings screen and leave the buffer untouched.
  try {
    const service = getSunmiService();
    if (service && printerCommands.every((command) => typeof service[command] === 'function')) {
      return service;
    }
  } catch {
    // Treat lookup failures like a missing command.
  }
  throw new Error('The Sunmi printer service is unavailable.');
}

/**
 * Sunmi thermal receipt printer.
 *
 * Output is built command-by-command on the printer service's internal
 * buffer (alignment, font size, weight, text) then flushed with
 * `commitPrinterBuffer()`. Note: the no-arg commit is `commitPrinterBuffer`
 * — the similarly-named `commitPrint(TransBean[])` takes typed line objects
 * and is not what we want for free-form receipt text.
 */
export class SunmiPrinter implements Printer {
  async printReceipt(data: ReceiptData, mode?: 'diagnostic'): Promise<void> {
    const service = getReadyPrinter();
    try {
      service.printerInit();
      this.writeHeader(service, data, mode);
      this.writeItems(service, data);
      this.writeTotals(service, data);
      this.writePayment(service, data);
      service.lineWrap(4);
    } catch {
      throw new Error('Could not send the receipt to the Sunmi printer.');
    }

    try {
      service.commitPrinterBuffer();
    } catch {
      // The bridge cannot tell us whether the printer accepted the buffer.
      throw new PrintStatusUnknownError();
    }
  }

  private writeHeader(p: any, data: ReceiptData, mode?: 'diagnostic'): void {
    p.setAlignment(1);
    p.setFontSize(28);
    p.setFontWeight(true);
    p.printerText(mode === 'diagnostic' ? 'PRINTER TEST - NOT A RECEIPT\n' : 'RECEIPT\n');
    p.setFontWeight(false);
    p.setFontSize(24);
    const reference = data.orderNumber;
    if (reference != null && reference !== '') {
      // Never rewrite an identifier into a different, plausible order number.
      const printable =
        typeof reference === 'number' ? Number.isSafeInteger(reference) : reference.search(unsafePrintText) < 0;
      p.printerText(printable ? `Order #${reference}\n` : 'Order reference unavailable\n');
    }
    p.printerText(`${new Date().toLocaleString()}\n`);
    p.printerText('--------------------------------\n');
  }

  private writeItems(p: any, data: ReceiptData): void {
    p.setAlignment(0);
    for (const item of data.items) {
      const lineTotal = fmt(item.unitPrice * item.quantity, data.currencyCode);
      // Keep catalog text from adding receipt lines or sending printer controls.
      const title = item.title.replace(unsafePrintText, ' ');
      p.printerText(`${title}\n`);
      p.printerText(`  x${item.quantity}  ${fmt(item.unitPrice, data.currencyCode)}   ${lineTotal}\n`);
    }
    p.printerText('--------------------------------\n');
  }

  private writeTotals(p: any, data: ReceiptData): void {
    p.setAlignment(2);
    p.printerText(`Subtotal: ${fmt(data.subtotal, data.currencyCode)}\n`);
    if (data.taxTotal) p.printerText(`Tax: ${fmt(data.taxTotal, data.currencyCode)}\n`);
    if (data.discountTotal) p.printerText(`Discount: -${fmt(data.discountTotal, data.currencyCode)}\n`);
    p.setFontWeight(true);
    p.setFontSize(28);
    p.printerText(`Total: ${fmt(data.total, data.currencyCode)}\n`);
    p.setFontWeight(false);
    p.setFontSize(24);
    p.printerText('--------------------------------\n');
  }

  private writePayment(p: any, data: ReceiptData): void {
    p.printerText('Payment:\n');
    for (const tender of data.tenders) {
      const label = tender.method === 'cash' ? 'Cash' : 'Card';
      p.printerText(`  ${label}: ${fmt(tender.amount, data.currencyCode)}\n`);
      if (tender.method === 'card') {
        // A terminal can put a number or printer commands in the brand field.
        // Keep plain brand labels only, independently of the masked PAN.
        const cardName = tender.cardName;
        if (typeof cardName === 'string' && /^[A-Za-zא-תء-غف-ي .&'״׳/-]+$/.test(cardName)) {
          p.printerText(`    ${cardName}\n`);
        }
        // The terminal response is untrusted. Only render a masked suffix.
        const pan = tender.pan;
        if (typeof pan === 'string' && /^[*xX•]+[ ]?[0-9]{4}$/.test(pan)) {
          p.printerText(`    ****${pan.slice(-4)}\n`);
        }
      }
    }
    if (data.changeDue && data.changeDue > 0) {
      p.printerText(`  Change: ${fmt(data.changeDue, data.currencyCode)}\n`);
    }
  }
}

function fmt(amount: number, currency: string): string {
  return (amount / 100).toFixed(2) + ' ' + currency.toUpperCase();
}
