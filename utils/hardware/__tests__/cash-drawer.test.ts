import { createCheckoutSubmitter } from '../../payment/order-completion';
import { submitWithCashDrawer } from '../../payment/safety';
import { createHardwareDiagnostic } from '../diagnostic';
import { hardwareService } from '../HardwareService';
import { NoopCashDrawer } from '../providers/noop/NoopCashDrawer';
import { getSunmiService } from '../providers/sunmi/sunmi-service';
import { isHardwareEnabled } from '../settings';

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('react-native-toast-message', () => ({}));
jest.mock('../providers/sunmi/sunmi-service', () => ({ getSunmiService: jest.fn() }));
jest.mock('../settings', () => ({ isHardwareEnabled: jest.fn() }));

function mockBridge() {
  const bridge = {
    hasPrinter: jest.fn().mockResolvedValue(true),
    printerInit: jest.fn(),
    sendRAWData: jest.fn(),
  };
  jest.mocked(getSunmiService).mockReturnValue(bridge);
  return bridge;
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.mocked(isHardwareEnabled).mockReturnValue(true);
});
afterEach(() => jest.useRealTimers());

test('a missing drawer or bridge cannot pass the settings test', async () => {
  await expect(new NoopCashDrawer().open()).rejects.toThrow('unavailable');
  jest.mocked(getSunmiService).mockReturnValue(null);
  await expect(hardwareService.testCashDrawer()).rejects.toThrow('unavailable');
});

test('a missing pulse command is detected before initialization', async () => {
  const bridge = mockBridge();
  jest.mocked(getSunmiService).mockReturnValue({ ...bridge, sendRAWData: undefined });
  await expect(hardwareService.testCashDrawer()).rejects.toThrow('unavailable');
  expect(bridge.printerInit).not.toHaveBeenCalled();
});

test.each([false, undefined, 'true'])('requires a bound printer service, received %p', async (ready) => {
  const bridge = mockBridge();
  bridge.hasPrinter.mockResolvedValue(ready);
  await expect(hardwareService.testCashDrawer()).rejects.toThrow('unavailable');
  expect(bridge.printerInit).not.toHaveBeenCalled();
  expect(bridge.sendRAWData).not.toHaveBeenCalled();
});

test('a late readiness response cannot fire the drawer after timeout', async () => {
  jest.useFakeTimers();
  const bridge = mockBridge();
  let reply!: (ready: boolean) => void;
  bridge.hasPrinter.mockReturnValue(
    new Promise<boolean>((resolve) => {
      reply = resolve;
    }),
  );
  const result = expect(hardwareService.testCashDrawer()).rejects.toThrow('unavailable');
  jest.advanceTimersByTime(5000);
  await result;
  reply(true);
  await Promise.resolve();
  expect(bridge.sendRAWData).not.toHaveBeenCalled();
});

test('initialization failure hides native error details and sends no pulse', async () => {
  const bridge = mockBridge();
  bridge.printerInit.mockImplementation(() => {
    throw new Error('internal test data');
  });
  await expect(hardwareService.testCashDrawer()).rejects.toThrow('Could not initialize the cash drawer.');
  expect(bridge.sendRAWData).not.toHaveBeenCalled();
});

test('an uncertain pulse is distinct from an unavailable drawer and is never replayed', async () => {
  const bridge = mockBridge();
  bridge.sendRAWData.mockImplementation(() => {
    throw new Error('internal test data');
  });
  const update = jest.fn();
  const diagnostic = createHardwareDiagnostic(() => hardwareService.testCashDrawer(), update);
  await diagnostic.run();
  diagnostic.clearFeedback();
  expect(update).toHaveBeenLastCalledWith({
    status: 'unknown',
    errorMessage: 'Drawer status unknown. Check the drawer before retrying.',
  });
  expect(bridge.sendRAWData).toHaveBeenCalledTimes(1);
});

test('two concurrent diagnostics share one pulse, an explicit later test can try again', async () => {
  const bridge = mockBridge();
  jest.mocked(isHardwareEnabled).mockReturnValue(false);
  await hardwareService.openCashDrawer();
  expect(bridge.sendRAWData).not.toHaveBeenCalled();
  await Promise.all([hardwareService.testCashDrawer(), hardwareService.testCashDrawer()]);
  expect(bridge.sendRAWData).toHaveBeenCalledTimes(1);
  expect(bridge.sendRAWData).toHaveBeenCalledWith('G3AA//8=');
  await hardwareService.testCashDrawer();
  expect(bridge.sendRAWData).toHaveBeenCalledTimes(2);
});

test('checkout losing focus during the readiness check prevents a late pulse', async () => {
  const bridge = mockBridge();
  let focused = true;
  const attempt = hardwareService.openCashDrawer(() => focused);
  focused = false;
  await expect(attempt).rejects.toThrow('cancelled');
  expect(bridge.sendRAWData).not.toHaveBeenCalled();
});

test('a lost pulse response after a 400 + 600 sale cannot trigger a second sale or pulse', async () => {
  const bridge = mockBridge();
  bridge.sendRAWData.mockImplementation(() => {
    throw new Error('unknown');
  });
  const checkout = createCheckoutSubmitter();
  const complete = jest.fn().mockResolvedValue(undefined);
  const split = [
    { method: 'cash', amount: 40000 },
    { method: 'card', amount: 60000 },
  ] as const;
  const submit = () => checkout.submit(complete, split);
  const finish = () =>
    submitWithCashDrawer(
      submit,
      split,
      () => true,
      () => hardwareService.openCashDrawer(),
    );
  await expect(finish()).resolves.toBe('drawer-unconfirmed');
  await expect(finish()).resolves.toBe('skipped');
  expect(complete).toHaveBeenCalledTimes(1);
  expect(bridge.sendRAWData).toHaveBeenCalledTimes(1);
});
