import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createMedusaReader } from './medusa.mjs';

const config = { branchId: 'branch1', salesChannelId: 'sc_1', locationId: 'loc_1',
  token: 'fixture-only', baseUrl: 'https://staging.example.invalid/' };
const location = { id: config.locationId, sales_channels: [{ id: config.salesChannelId, is_disabled: false }] };
const draft = { id: 'draft_1', sales_channel_id: config.salesChannelId, status: 'draft', total: 112.01,
  customer_id: 'customer_1', currency_code: 'ils', items: [{ id: 'line_1', unit_price: 117.9, quantity: 1 }] };
const expected = { branchId: config.branchId, draftId: draft.id, totalAgorot: 11201, currency: 'ILS',
  customerId: draft.customer_id, lines: [{ id: 'line_1', unitAgorot: 11790, quantity: 1 }] };

function mock(order = draft, stock = location) {
  return createMedusaReader({ ...config, fetchImpl: async url => url.pathname.includes('/stock-locations/')
    ? Response.json({ stock_location: stock }) : Response.json({ draft_order: order }) });
}

test('authenticated GETs only, configured subpath, no private fields forwarded', async t => {
  const seen = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    seen.push([req.method, url.pathname, req.headers.authorization, url.searchParams.get('fields')]);
    const value = url.pathname.includes('stock-locations') ? { stock_location: location }
      : url.pathname.includes('draft-orders') ? { draft_order: { ...draft, email: 'private' } }
        : { order: { ...draft, id: 'ord_1', status: 'completed', payment_status: 'captured' } };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(value));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const client = createMedusaReader({ ...config, baseUrl: 'http://127.0.0.1:' + server.address().port + '/api' });
  const summary = { locationId: config.locationId, salesChannelId: config.salesChannelId };
  assert.deepEqual(await client.verifyDraft(expected), { ...expected, ...summary });
  assert.deepEqual(await client.readOrder({ orderId: 'ord_1', branchId: config.branchId }),
    { ...summary, orderId: 'ord_1', branchId: config.branchId, currency: 'ILS', totalAgorot: 11201,
      status: 'completed', paymentStatus: 'captured' });
  assert.deepEqual(seen.map(r => r[1]), ['/api/admin/stock-locations/loc_1', '/api/admin/draft-orders/draft_1',
    '/api/admin/stock-locations/loc_1', '/api/admin/orders/ord_1']);
  assert.ok(seen.every(([method,, auth, fields]) => method === 'GET' && auth === 'Bearer fixture-only' && fields));
});

test('reject insecure URLs, disallowed identifiers and requests outside the configured scope before a read', async () => {
  for (const baseUrl of ['http://staging.example.invalid', 'https://user:pass@x.invalid', 'invalid']) {
    assert.throws(() => createMedusaReader({ ...config, baseUrl }), { code: 'MEDUSA_CONFIG' });
  }
  let calls = 0;
  const client = createMedusaReader({ ...config, fetchImpl: async () => { calls++; } });
  for (const change of [{ branchId: 'other' }, { locationId: 'other' }, { salesChannelId: 'other' }, { draftId: '../other' }]) {
    await assert.rejects(client.verifyDraft({ ...expected, ...change }));
  }
  assert.equal(calls, 0);
});

test('require an enabled linked channel, exact draft and channel', async () => {
  for (const stock of [{}, { ...location, id: 'other' }, { ...location, sales_channels: [] },
    { ...location, sales_channels: [{ id: config.salesChannelId, is_disabled: true }] }]) {
    await assert.rejects(mock(draft, stock).verifyDraft(expected), { code: 'MEDUSA_SCOPE' });
  }
  for (const change of [{ sales_channel_id: 'other' }, { id: 'other' }]) {
    await assert.rejects(mock({ ...draft, ...change }).verifyDraft(expected), { code: 'MEDUSA_SCOPE' });
  }
});

test('reject stale totals, changed customers and lines even when the total is unchanged', async () => {
  for (const change of [{ status: 'completed' }, { total: 112.02 }, { total: 112.005 }, { total: null },
    { currency_code: 'usd' }, { customer_id: 'other' }, { items: [] }, { items: [draft.items[0], draft.items[0]] },
    { items: [{ ...draft.items[0], id: 'other' }] }, { items: [{ ...draft.items[0], quantity: 2 }] },
    { items: [{ ...draft.items[0], unit_price: 112.01 }] }]) {
    await assert.rejects(mock({ ...draft, ...change }).verifyDraft(expected));
  }
});

test('server errors are sanitized and never trigger fallback to another endpoint', async () => {
  for (const status of [401,403,404,500]) {
    let calls = 0;
    const reader = createMedusaReader({ ...config, fetchImpl: async (_url, init) => {
      calls++;
      assert.equal(init.redirect, 'error');
      return new Response('redacted body', {status});
    } });
    await assert.rejects(reader.verifyDraft(expected), error => /^MEDUSA_[A-Z_]+$/.test(error.message));
    assert.equal(calls, 1);
  }
  const offline = createMedusaReader({ ...config, fetchImpl: async () => { throw Error('private'); } });
  await assert.rejects(offline.verifyDraft(expected), { code: 'MEDUSA_UNAVAILABLE' });
});
