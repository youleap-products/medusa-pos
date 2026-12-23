import { HardwareStatusUnknownError } from './types';

export type DiagnosticResult = {
  status: 'idle' | 'running' | 'ok' | 'failed' | 'unknown';
  errorMessage?: string;
};

/** One instance per row, so a previous test cannot reset a newer result. */
export function createHardwareDiagnostic(test: () => Promise<void>, update: (result: DiagnosticResult) => void) {
  let reset: ReturnType<typeof setTimeout> | undefined;
  let pending: symbol | undefined;

  function clearFeedback() {
    clearTimeout(reset);
    pending = undefined;
  }

  async function run() {
    if (pending) return;
    clearTimeout(reset);
    const attempt = Symbol();
    pending = attempt;
    update({ status: 'running' });
    try {
      await test();
      if (pending === attempt) update({ status: 'ok' });
    } catch (error) {
      if (pending === attempt) {
        update({
          status: error instanceof HardwareStatusUnknownError ? 'unknown' : 'failed',
          errorMessage: error instanceof Error ? error.message : 'Unknown error',
        });
      }
    } finally {
      if (pending === attempt) {
        pending = undefined;
        reset = setTimeout(() => update({ status: 'idle' }), 2500);
      }
    }
  }

  return { run, clearFeedback };
}
