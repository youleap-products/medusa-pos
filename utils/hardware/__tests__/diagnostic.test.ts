import { createHardwareDiagnostic } from '../diagnostic';
import { PrintStatusUnknownError } from '../types';

describe('hardware test feedback', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps an uncertain print result visible for its own full interval', async () => {
    const update = jest.fn();
    const error = new PrintStatusUnknownError();
    const test = jest.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(error);
    const diagnostic = createHardwareDiagnostic(test, update);

    await diagnostic.run();
    jest.advanceTimersByTime(2400);
    await diagnostic.run();
    jest.advanceTimersByTime(2499);
    expect(update).toHaveBeenLastCalledWith({ status: 'unknown', errorMessage: error.message });
    jest.advanceTimersByTime(1);
    expect(update).toHaveBeenLastCalledWith({ status: 'idle' });
    expect(test).toHaveBeenCalledTimes(2);
  });

  it('keeps a slow second test running and ignores a duplicate press', async () => {
    const update = jest.fn();
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const test = jest.fn().mockResolvedValueOnce(undefined).mockReturnValueOnce(slow);
    const diagnostic = createHardwareDiagnostic(test, update);

    await diagnostic.run();
    const second = diagnostic.run();
    jest.advanceTimersByTime(2500);
    expect(update).toHaveBeenLastCalledWith({ status: 'running' });
    await diagnostic.run();
    expect(test).toHaveBeenCalledTimes(2);
    finish();
    await second;
    expect(update).toHaveBeenLastCalledWith({ status: 'ok' });
    diagnostic.clearFeedback();
    jest.advanceTimersByTime(2500);
    expect(update).toHaveBeenCalledTimes(4);
  });

  it('ignores a late completion after leaving the settings screen', async () => {
    const update = jest.fn();
    const diagnostic = createHardwareDiagnostic(async () => {}, update);
    const pending = diagnostic.run();
    diagnostic.clearFeedback();
    await pending;
    jest.advanceTimersByTime(2500);
    expect(update).toHaveBeenCalledTimes(1);
    expect(update).toHaveBeenCalledWith({ status: 'running' });
  });
});
