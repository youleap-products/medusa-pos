// Only an explicitly selected development simulator can skip a physical terminal.
// A missing/unknown environment setting must never relax the release setup gate.
export function isSimulatedTerminal(dev: boolean, provider: string | undefined): boolean {
  return dev && provider === 'mock';
}

export const simulatedTerminal = isSimulatedTerminal(__DEV__, process.env.EXPO_PUBLIC_PAYMENT_PROVIDER);

export function terminalSetupComplete(terminalId: string | null | undefined, simulated = simulatedTerminal): boolean {
  return simulated || !!terminalId;
}
