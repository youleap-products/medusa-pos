import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

test('a single persisted split-sale claim survives register exit, uncertainty and replay', () => {
  const output = execFileSync(process.execPath, [
    '--no-warnings', '--experimental-strip-types', resolve(__dirname, '../../../scripts/hyp/checkConcurrency.mjs'),
  ], { encoding: 'utf8', timeout: 20000 });
  expect(output).toContain('5 processes, 1 claim, pending and unknown survived reopening, 100000 agorot settled once');
}, 25000);
