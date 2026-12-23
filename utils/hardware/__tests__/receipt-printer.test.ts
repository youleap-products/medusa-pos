import { createHardwareDiagnostic } from '../diagnostic';
import { hardwareService } from '../HardwareService';
import { NoopPrinter } from '../providers/noop/NoopPrinter';
import { getSunmiService } from '../providers/sunmi/sunmi-service';
import { isHardwareEnabled } from '../settings';

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('../providers/sunmi/sunmi-service', () => ({ getSunmiService: jest.fn() }));
jest.mock('../settings', () => ({ isHardwareEnabled: jest.fn() }));

const receipt = {
  orderNumber: 'TEST',
  items: [],
  subtotal: 100,
  taxTotal: 0,
  discountTotal: 0,
  total: 100,
  currencyCode: 'ils',
  tenders: [],
};

function mockPrinter(commitPrinterBuffer: (() => void) | undefined, lineWrap: () => void = jest.fn()) {
  const printer = {
    printerInit: jest.fn(),
    setAlignment: jest.fn(),
    setFontSize: jest.fn(),
    setFontWeight: jest.fn(),
    printerText: jest.fn(),
    lineWrap,
    commitPrinterBuffer,
  };
  jest.mocked(getSunmiService).mockReturnValue(printer);
  return printer;
}

describe('receipt printer diagnostics', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(isHardwareEnabled).mockReturnValue(true);
  });

  it.each([0, '00042', 'A-001'])('preserves a printable order reference (%#)', async (orderNumber) => {
    const printer = mockPrinter(jest.fn());
    await hardwareService.printReceipt({ ...receipt, orderNumber });
    expect(printer.printerText).toHaveBeenCalledWith(`Order #${orderNumber}\n`);
    expect(printer.commitPrinterBuffer).toHaveBeenCalledTimes(1);
  });

  it.each(['42\nOrder #999', '42\x1b@', '4\u202e2', Number.MAX_SAFE_INTEGER + 1])(
    'never prints an altered or ambiguous order reference (%#)',
    async (orderNumber) => {
      const printer = mockPrinter(jest.fn());
      await hardwareService.printReceipt({ ...receipt, orderNumber });
      const output = printer.printerText.mock.calls.flat().join('');
      expect(output).toContain('Order reference unavailable\n');
      expect(output).not.toContain('Order #');
      expect(output).not.toContain(String(orderNumber));
      expect(output).toContain('Total: 1.00 ILS\n');
      expect(printer.commitPrinterBuffer).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['\r\n', '\x1b', '\x1d', '\u0085', '\u2028', '\u2029', '\u202e', '\u2066'])(
    'keeps catalog text on one line without changing the order reference (%#)',
    async (separator) => {
      const commit = jest.fn();
      const printer = mockPrinter(commit);
      await hardwareService.printReceipt({
        ...receipt,
        orderNumber: '00042',
        items: [{ title: `מוצר${separator}Order #999`, quantity: 1, unitPrice: 100 }],
      });

      const output = printer.printerText.mock.calls.flat().join('');
      expect(output).toContain('Order #00042\n');
      expect(output).toContain('מוצר Order #999\n');
      expect(output).not.toContain('\nOrder #999');
      expect(output).toContain('Total: 1.00 ILS\n');
      expect(commit).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['0'.repeat(16), '0000 0000 0000 0000', '****1234\nBAD', 'unexpected'])(
    'omits unsafe card data without dropping a sale receipt (%#)',
    async (pan) => {
      const commit = jest.fn();
      const printer = mockPrinter(commit);
      await hardwareService.printReceipt({
        ...receipt,
        tenders: [{ method: 'card', amount: 100, pan, cardName: 'Test brand' }],
      });

      const output = printer.printerText.mock.calls.flat().join('');
      expect(output).not.toContain(pan);
      expect(output).toContain('Test brand');
      expect(commit).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['0'.repeat(16), 'Brand 0000 0000 0000 0000', 'Brand\nBAD', 'Brand\x1b@'])(
    'omits unsafe brand text while keeping the amount and masked suffix (%#)',
    async (cardName) => {
      const commit = jest.fn();
      const printer = mockPrinter(commit);
      await hardwareService.printReceipt({
        ...receipt,
        tenders: [{ method: 'card', amount: 100, pan: '****1234', cardName }],
      });

      const output = printer.printerText.mock.calls.flat().join('');
      expect(output).not.toContain(cardName);
      expect(output).toContain('  Card: 1.00 ILS\n    ****1234\n');
      expect(commit).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps a Hebrew brand label alongside a masked suffix', async () => {
    const printer = mockPrinter(jest.fn());
    await hardwareService.printReceipt({
      ...receipt,
      tenders: [{ method: 'card', amount: 100, pan: '•••• 1234', cardName: 'כאל' }],
    });
    expect(printer.printerText).toHaveBeenCalledWith('    כאל\n');
    expect(printer.printerText).toHaveBeenCalledWith('    ****1234\n');
  });

  it('prints only the masked suffix when provided', async () => {
    const printer = mockPrinter(jest.fn());
    await hardwareService.printReceipt({
      ...receipt,
      tenders: [{ method: 'card', amount: 100, pan: 'XXXXXXXX 1234' }],
    });
    expect(printer.printerText).toHaveBeenCalledWith('    ****1234\n');
  });

  it('marks only diagnostics, even when a sale has the order number TEST', async () => {
    const printer = mockPrinter(jest.fn());
    await hardwareService.testPrinter();
    expect(printer.printerText).toHaveBeenNthCalledWith(1, 'PRINTER TEST - NOT A RECEIPT\n');
    expect(printer.printerText).not.toHaveBeenCalledWith('Order #TEST\n');

    printer.printerText.mockClear();
    await hardwareService.printReceipt(receipt);
    expect(printer.printerText).toHaveBeenNthCalledWith(1, 'RECEIPT\n');
    expect(printer.printerText).toHaveBeenCalledWith('Order #TEST\n');
  });

  it('reports an unavailable printer rather than accepting a no-op', async () => {
    await expect(new NoopPrinter().printReceipt()).rejects.toThrow('unavailable');
    jest.mocked(getSunmiService).mockReturnValue(null);
    await expect(hardwareService.testPrinter()).rejects.toThrow('service is unavailable');
  });

  it('rejects a diagnostic before writing to a bridge without buffer commit', async () => {
    const printer = mockPrinter(undefined);

    await expect(hardwareService.testPrinter()).rejects.toThrow('service is unavailable');
    expect(printer.printerInit).not.toHaveBeenCalled();
    expect(printer.printerText).not.toHaveBeenCalled();

    const commitPrinterBuffer = jest.fn();
    mockPrinter(commitPrinterBuffer);
    await hardwareService.testPrinter();
    expect(commitPrinterBuffer).toHaveBeenCalledTimes(1);
  });

  it.each([
    'printerInit',
    'setAlignment',
    'setFontSize',
    'setFontWeight',
    'printerText',
    'lineWrap',
  ])('dispatches no commands if the bridge lacks %s', async (command) => {
    const printer = mockPrinter(jest.fn());
    Reflect.deleteProperty(printer, command);

    await expect(hardwareService.testPrinter()).rejects.toThrow('service is unavailable');
    for (const remaining of Object.values(printer)) {
      expect(remaining).not.toHaveBeenCalled();
    }
  });

  it.each(['service', 'command'])('keeps a native %s lookup error out of the settings screen', async (lookup) => {
    const printer = mockPrinter(jest.fn());
    const failLookup = () => {
      throw new Error('native diagnostic details');
    };
    if (lookup === 'service') {
      jest.mocked(getSunmiService).mockImplementationOnce(failLookup);
    } else {
      Object.defineProperty(printer, 'lineWrap', { get: failLookup });
    }

    const update = jest.fn();
    const diagnostic = createHardwareDiagnostic(() => hardwareService.testPrinter(), update);
    try {
      await diagnostic.run();
      expect(update).toHaveBeenLastCalledWith({
        status: 'failed',
        errorMessage: 'The Sunmi printer service is unavailable.',
      });
      expect(printer.printerInit).not.toHaveBeenCalled();
      expect(printer.printerText).not.toHaveBeenCalled();
      expect(printer.commitPrinterBuffer).not.toHaveBeenCalled();

      const commit = jest.fn();
      mockPrinter(commit);
      await diagnostic.run();
      expect(update).toHaveBeenLastCalledWith({ status: 'ok' });
      expect(commit).toHaveBeenCalledTimes(1);
    } finally {
      diagnostic.clearFeedback();
    }
  });

  it('skips a partial printer bridge without rejecting the completed sale', async () => {
    const printer = mockPrinter(undefined);

    await expect(hardwareService.printReceipt(receipt)).resolves.toBeUndefined();
    expect(printer.printerInit).not.toHaveBeenCalled();
    expect(printer.printerText).not.toHaveBeenCalled();
  });

  it('surfaces a failed dispatch without leaking the native error text', async () => {
    const printer = mockPrinter(jest.fn());
    printer.printerInit.mockImplementationOnce(() => {
      throw new Error('native diagnostic details');
    });

    await expect(hardwareService.testPrinter()).rejects.toThrow(
      new Error('Could not send the receipt to the Sunmi printer.'),
    );
    expect(printer.printerInit).toHaveBeenCalledTimes(1);
    expect(printer.printerText).not.toHaveBeenCalled();
    expect(printer.commitPrinterBuffer).not.toHaveBeenCalled();
  });

  it('dispatches the hardware test even when sale printing is disabled', async () => {
    jest.mocked(isHardwareEnabled).mockReturnValue(false);
    const commitPrinterBuffer = jest.fn();
    mockPrinter(commitPrinterBuffer);

    await hardwareService.printReceipt(receipt);
    expect(commitPrinterBuffer).not.toHaveBeenCalled();
    await hardwareService.testPrinter();
    expect(commitPrinterBuffer).toHaveBeenCalledTimes(1);
  });

  it('sends one test for overlapping requests and allows a later manual test', async () => {
    const commitPrinterBuffer = jest.fn();
    mockPrinter(commitPrinterBuffer);

    await Promise.all([hardwareService.testPrinter(), hardwareService.testPrinter()]);
    expect(commitPrinterBuffer).toHaveBeenCalledTimes(1);
    await hardwareService.testPrinter();
    expect(commitPrinterBuffer).toHaveBeenCalledTimes(2);
  });

  it('keeps sale printing separate from an in-flight test', async () => {
    const commitPrinterBuffer = jest.fn();
    mockPrinter(commitPrinterBuffer);

    await Promise.all([hardwareService.testPrinter(), hardwareService.printReceipt(receipt)]);
    expect(commitPrinterBuffer).toHaveBeenCalledTimes(2);
  });

  it('shares an uncertain outcome until a new test is explicitly requested', async () => {
    const commitPrinterBuffer = jest.fn().mockImplementationOnce(() => {
      throw new Error('unknown print outcome');
    });
    mockPrinter(commitPrinterBuffer);

    const first = hardwareService.testPrinter();
    const second = hardwareService.testPrinter();
    await Promise.all([
      expect(first).rejects.toThrow('Print status unknown'),
      expect(second).rejects.toThrow('Print status unknown'),
    ]);
    expect(commitPrinterBuffer).toHaveBeenCalledTimes(1);
    await hardwareService.testPrinter();
    expect(commitPrinterBuffer).toHaveBeenCalledTimes(2);
  });

  it('does not commit an incomplete diagnostic if formatting fails', async () => {
    const commitPrinterBuffer = jest.fn();
    const lineWrap = jest.fn(() => {
      throw new Error('native diagnostic details');
    });
    mockPrinter(commitPrinterBuffer, lineWrap);

    await expect(hardwareService.testPrinter()).rejects.toThrow('Could not send the receipt to the Sunmi printer.');
    expect(lineWrap).toHaveBeenCalledTimes(1);
    expect(commitPrinterBuffer).not.toHaveBeenCalled();
  });

  it('reports an unknown outcome without resending the diagnostic if the commit throws', async () => {
    const commitPrinterBuffer = jest.fn(() => {
      throw new Error('unknown print outcome');
    });
    mockPrinter(commitPrinterBuffer);

    await expect(hardwareService.testPrinter()).rejects.toThrow('Print status unknown. Check the paper before retrying.');
    expect(commitPrinterBuffer).toHaveBeenCalledTimes(1);
  });

  it('distinguishes an uncertain commit from a failed setup in the settings screen', async () => {
    const commit = jest.fn(() => {
      throw new Error('native diagnostic details');
    });
    const printer = mockPrinter(commit);
    const update = jest.fn();
    const diagnostic = createHardwareDiagnostic(() => hardwareService.testPrinter(), update);
    try {
      await diagnostic.run();
      expect(update).toHaveBeenLastCalledWith({
        status: 'unknown',
        errorMessage: 'Print status unknown. Check the paper before retrying.',
      });
      expect(commit).toHaveBeenCalledTimes(1);

      printer.printerInit.mockImplementationOnce(() => {
        throw new Error('native diagnostic details');
      });
      await diagnostic.run();
      expect(update).toHaveBeenLastCalledWith({
        status: 'failed',
        errorMessage: 'Could not send the receipt to the Sunmi printer.',
      });
      expect(commit).toHaveBeenCalledTimes(1);
    } finally {
      diagnostic.clearFeedback();
    }
  });

  it('does not retry or reject optional sale printing after a failed buffer commit', async () => {
    const commitPrinterBuffer = jest.fn(() => {
      throw new Error('unknown print outcome');
    });
    mockPrinter(commitPrinterBuffer);

    await expect(hardwareService.printReceipt(receipt)).resolves.toBeUndefined();
    expect(commitPrinterBuffer).toHaveBeenCalledTimes(1);
  });

  it('keeps optional printing independent of the completed sale', async () => {
    jest.mocked(getSunmiService).mockReturnValue(null);
    await expect(hardwareService.printReceipt(receipt)).resolves.toBeUndefined();
  });
});

it('sends a single marked Hebrew sample with independently checkable prices', async () => {
  jest.mocked(isHardwareEnabled).mockReturnValue(false);
  const printer = mockPrinter(jest.fn());
  await hardwareService.testPrinter();
  const text = printer.printerText.mock.calls.flat().join('');
  expect(text).toMatch(/^PRINTER TEST - NOT A RECEIPT\n/);
  expect(text).toContain('תיק כתף\n  x2  129.00 ILS   258.00 ILS\n');
  expect(text).toContain('Total: 258.00 ILS\n');
  expect(text).not.toContain('Order #');
  expect(printer.commitPrinterBuffer).toHaveBeenCalledTimes(1);
});
