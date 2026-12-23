import { dehydrate, QueryClient } from '@tanstack/react-query';
import { CASPIT_CONFIG_KEY } from '../../../hooks/useCaspitConfig';
import { shouldDehydrateCheckoutQuery } from '../order-completion-query';
import { caspitStorage } from '../../storage';
import { KEYS } from '../../storage/keys';
import { kv } from '../../storage/kv';

jest.mock('../../storage/kv', () => ({
  kv: { get: jest.fn(), set: jest.fn(), delete: jest.fn() },
}));

const terminalId = '0000123';
const data = new Map<string, string>();
beforeEach(() => {
  data.clear();
  jest.mocked(kv.get).mockImplementation(async key => data.get(key) ?? null);
  jest.mocked(kv.set).mockImplementation(async (key, value) => { data.set(key, value); });
  jest.mocked(kv.delete).mockImplementation(async key => { data.delete(key); });
});

it('preserves a legacy terminal ID without trusting the previous unchecked green badge', async () => {
  data.set(KEYS.CASPIT_TERMINAL_ID, terminalId);
  data.set(KEYS.CASPIT_VERIFIED, 'true');
  expect(await caspitStorage.loadConfig()).toEqual({ terminalId, verified: false });
  expect(data.get(KEYS.CASPIT_TERMINAL_ID)).toBe(terminalId);
});

it('binds a successful check to the specific terminal even after a partial storage update', async () => {
  await caspitStorage.saveConfig(terminalId, true);
  expect(await caspitStorage.loadConfig()).toEqual({ terminalId, verified: true });
  data.set(KEYS.CASPIT_TERMINAL_ID, '0000124');
  expect(await caspitStorage.loadConfig()).toEqual({ terminalId: '0000124', verified: false });
});

it('keeps the existing save-without-verifying option and clears a previous green badge', async () => {
  await caspitStorage.saveConfig(terminalId, true);
  await caspitStorage.saveConfig(terminalId, false);
  expect(await caspitStorage.loadConfig()).toEqual({ terminalId, verified: false });
  await caspitStorage.clear();
  expect(await caspitStorage.loadConfig()).toEqual({ terminalId: null, verified: false });
});

it('does not reuse a pre-upgrade verified query or persist terminal details into the query cache', () => {
  const client = new QueryClient();
  client.setQueryData(['caspit-config'], { terminalId, verified: true });
  expect(client.getQueryData(CASPIT_CONFIG_KEY)).toBeUndefined();
  client.setQueryData(CASPIT_CONFIG_KEY, { terminalId, verified: false });
  client.setQueryData(['products'], ['local-fixture']);
  const snapshot = dehydrate(client, { shouldDehydrateQuery: shouldDehydrateCheckoutQuery });
  expect(snapshot.queries.map(q => q.queryKey)).toEqual([['products']]);
  client.clear();
});
