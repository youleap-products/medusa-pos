import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkArgentoHealth, createArgentoReader, parseArgentoSecret } from './argento.mjs';

const origin = 'https://argento-rms.youleap.com';
const config = { baseUrl: origin, token: 'fixture-only', branchId: 'branch_A', salesChannelId: 'sc_A', locationId: 'loc_A' };
const secret = { ...config, environment: 'staging', stagingConfirmed: 'yes' };

test('health sends only one anonymous GET to the fixed origin and returns a boolean summary', async () => {
  const calls = [];
  const result = await checkArgentoHealth({ fetchImpl: async (url, init) => {
    calls.push({ url, init });
    return new Response('OK\n');
  } });
  assert.deepEqual(result, { ok: true });
  assert.equal(calls.length, 1);
  const [{ url, init }] = calls;
  assert.equal(url, origin + '/health');
  assert.equal(init.method, 'GET');
  assert.equal(init.credentials, 'omit');
  assert.equal(init.redirect, 'error');
  assert.equal(init.headers, undefined);
  assert.equal(init.body, undefined);
  assert.ok(init.signal instanceof AbortSignal);
});

test('health rejects redirects, error codes, unexpected bodies and timeouts without leaking detail', async () => {
  for (const fetchImpl of [
    async () => Response.redirect(origin + '/login'),
    async () => new Response('OK', { status: 503 }),
    async () => new Response('<html>Authentication required</html>'),
    async () => new Response('OK' + ' '.repeat(100)),
    async () => new Response('OK', { headers: { 'Content-Length': '200000' } }),
    async () => { throw new Error('sensitive detail'); },
    async () => { throw new DOMException('private upstream', 'TimeoutError'); },
  ]) assert.deepEqual(await checkArgentoHealth({ fetchImpl }), { ok: false });
});

test('the only accepted secret is a complete, explicitly confirmed staging binding', () => {
  assert.deepEqual(parseArgentoSecret(JSON.stringify(secret)), config);
  for (const change of [{ environment: 'production' }, { stagingConfirmed: true }, { stagingConfirmed: 'no' },
    { baseUrl: 'https://example.org' }, { baseUrl: origin + '.example.org' }, { baseUrl: origin + '/x' },
    { baseUrl: origin.replace('https:', 'http:') }, { token: 'header\r\nfield' }, { token: '' },
    { token: undefined }, { locationId: '../other' }, { salesChannelId: 42 }, { branchId: '' }, { extra: true }]) {
    assert.throws(() => parseArgentoSecret(JSON.stringify({ ...secret, ...change })), { code: 'ARGENTO_CONFIG' });
  }
  for (const value of [secret, 'null', '[]', '{"token":"private"', undefined]) {
    assert.throws(() => parseArgentoSecret(value), { message: 'ARGENTO_CONFIG' });
  }
});

test('reader keeps authenticated requests on the fixed origin and refuses cross-branch reads', async () => {
  const calls = [];
  const reader = createArgentoReader(JSON.stringify(secret), { fetchImpl: async (url, init) => {
    calls.push({ url, init });
    return Response.json(url.pathname.includes('/stock-locations/') ? { stock_location: {
      id: config.locationId, sales_channels: [{ id: config.salesChannelId, is_disabled: false }],
    } } : { draft_order: {
      id: 'ord_A', customer_id: null, currency_code: 'ils', total: 1000, status: 'draft',
      sales_channel_id: config.salesChannelId, items: [{ id: 'line_A', unit_price: 1000, quantity: 1 }],
    } });
  } });
  const draft = { draftId: 'ord_A', currency: 'ILS', branchId: config.branchId, totalAgorot: 100000 };
  await assert.rejects(reader.verifyDraft({ ...draft, branchId: 'branch_B' }), { code: 'MEDUSA_SCOPE' });
  assert.equal(calls.length, 0);
  assert.equal((await reader.verifyDraft(draft)).totalAgorot, 100000);
  assert.deepEqual(calls.map(({ url }) => url.pathname), ['/admin/stock-locations/loc_A', '/admin/draft-orders/ord_A']);
  for (const { url, init } of calls) {
    assert.equal(url.origin, origin);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers.Authorization, 'Bearer ' + config.token);
  }
});
