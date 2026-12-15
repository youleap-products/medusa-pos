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

describe('receipt printer diagnostics', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(isHardwareEnabled).mockReturnValue(true);
  });

  it('reports an unavailable printer rather than accepting a no-op', async () => {
    await expect(new NoopPrinter().printReceipt()).rejects.toThrow('unavailable');
    jest.mocked(getSunmiService).mockReturnValue(null);
    await expect(hardwareService.testPrinter()).rejects.toThrow('service is unavailable');
  });

  it('surfaces a failed dispatch without leaking the native error text', async () => {
    jest.mocked(getSunmiService).mockReturnValue({
      printerInit: () => {
        throw new Error('native diagnostic details');
      },
    });
    await expect(hardwareService.testPrinter()).rejects.toThrow('Could not send the receipt to the Sunmi printer.');
  });

  it('dispatches the hardware test even when sale printing is disabled', async () => {
    jest.mocked(isHardwareEnabled).mockReturnValue(false);
    const commitPrinterBuffer = jest.fn();
    jest.mocked(getSunmiService).mockReturnValue({
      printerInit: jest.fn(),
      setAlignment: jest.fn(),
      setFontSize: jest.fn(),
      setFontWeight: jest.fn(),
      printerText: jest.fn(),
      lineWrap: jest.fn(),
      commitPrinterBuffer,
    });

    await hardwareService.printReceipt(receipt);
    expect(commitPrinterBuffer).not.toHaveBeenCalled();
    await hardwareService.testPrinter();
    expect(commitPrinterBuffer).toHaveBeenCalledTimes(1);
  });

  it('keeps optional printing independent of the completed sale', async () => {
    jest.mocked(getSunmiService).mockReturnValue(null);
    await expect(hardwareService.printReceipt(receipt)).resolves.toBeUndefined();
  });
});
