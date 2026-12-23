import { isSimulatedTerminal, terminalSetupComplete } from '../terminal-setup';

describe('payment terminal setup', () => {
  it('allows a deliberately simulated register without a terminal identifier', () => {
    const simulated = isSimulatedTerminal(true, 'mock');
    expect(simulated).toBe(true);
    expect(terminalSetupComplete(null, simulated)).toBe(true);
  });
  it.each([
    [true, undefined], [true, ''], [true, 'ashrait'], [true, 'unknown'],
    [false, 'mock'], [false, 'ashrait'], [false, undefined],
  ] as const)('preserves terminal setup for dev=%s and provider=%s', (dev, provider) => {
    const simulated = isSimulatedTerminal(dev, provider);
    expect(simulated).toBe(false);
    expect(terminalSetupComplete(null, simulated)).toBe(false);
    expect(terminalSetupComplete('', simulated)).toBe(false);
    expect(terminalSetupComplete('0000123', simulated)).toBe(true);
  });
});
