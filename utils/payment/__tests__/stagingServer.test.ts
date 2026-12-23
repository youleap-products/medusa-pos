import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';

test('run isolated staging API, persistent gateway and provider contract tests', () => {
  const dir = resolve(__dirname, '../../../server');
  const files = readdirSync(dir).filter(name => name.endsWith('.test.mjs')).sort();
  expect(files).toEqual(expect.arrayContaining(['gateway.test.mjs', 'medusa.test.mjs', 'hyp.test.mjs', 'rivhit.test.mjs']));
  const output = execFileSync(process.execPath, [
    '--no-warnings', '--experimental-strip-types', '--test', '--test-reporter=tap', ...files,
    resolve(dir, '../demo/offline-recovery.test.mjs'),
    resolve(dir, '../desktop/offline/engine.test.cjs'),
    resolve(dir, '../desktop/offline/sync.test.cjs'),
    resolve(dir, '../desktop/offline/ipc.test.cjs'),
  ], { cwd: dir, encoding:'utf8', timeout:45000, env: { NODE_ENV:'test' } });
  expect(output).toContain('# fail 0');
  expect(output).toContain('# skipped 0');
  expect(output).toContain('abrupt termination with a card claim or unknown outcome');
  expect(output).toContain('committed shift, audit and documents survive sudden termination');
}, 50000);
