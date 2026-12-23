import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createGateway } from './gateway.mjs';
import { createMedusaReader } from './medusa.mjs';

const branchId = 'branch_1';
const registers = [{ id: 'reg1', token: 'a'.repeat(40) }, { id: 'reg2', token: 'b'.repeat(40) }];
const draft = { draftId: 'draft_1', currency: 'ILS', totalAgorot: 100000, customerId: 'cus1',
  lines: [{ id: 'line1', unitAgorot: 100000, quantity: 1 }] };
const claim = { draft, attemptId: 'attempt_1', amountAgorot: 60000, method: 'card' };

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port;
}

function fixture(t, reader) {
  const dir = mkdtempSync(join(tmpdir(), 'pos-gateway-'));
  const filename = join(dir, 'test.sqlite');
  const active = new Set();
  async function close(server) {
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    active.delete(server);
  }
  t.after(async () => {
    for (const server of active) await close(server);
    rmSync(dir, { recursive: true, force: true });
  });
  return async () => {
    const server = createGateway({ filename, branchId, registers, reader });
    const origin = await listen(server);
    active.add(server);
    async function post(path, payload, token = registers[0].token) {
      const headers = { 'content-type': 'application/json' };
      if (token) headers.authorization = 'Bearer ' + token;
      const response = await fetch(origin + path, { method: 'POST', headers, redirect: 'error',
        body: typeof payload === 'string' ? payload : JSON.stringify(payload), signal: AbortSignal.timeout(5000) });
      const text = await response.text();
      for (const register of registers) assert.equal(text.includes(register.token), false);
      return { status: response.status, text };
    }
    return { post, close: () => close(server) };
  };
}

test('gateway checks the register before reading data, rejects client identity overrides and malformed JSON', async t => {
  let calls = 0;
  const { post } = await fixture(t, { verifyDraft: async () => { calls++; throw Error('unexpected'); } })();
  for (const token of [null, 'c'.repeat(40)]) {
    assert.equal((await post('/v1/verify', draft, token)).status, 401);
    assert.equal((await post('/v1/claims', claim, token)).status, 401);
  }
  for (const body of ['{', null, { ...draft, branchId: 'other' }, { ...draft, registerId: 'reg2' },
    { ...draft, lines: [...draft.lines, ...draft.lines] }, { ...draft, currency: 'USD' }]) {
    assert.equal((await post('/v1/verify', body)).status, 400);
  }
  for (const body of [{ ...claim, registerId: 'reg2' }, { ...claim, outcome: 'approved' },
    { ...claim, amountAgorot: 100001 }, { ...claim, amountAgorot: 0.5 },
    { ...claim, draft: { ...draft, branchId: 'other' } }]) {
    assert.equal((await post('/v1/claims', body)).status, 400);
  }
  assert.equal(calls, 0);
});

test('gateway and Medusa adapter verify a fresh draft over HTTP and reject changes before reserving', async t => {
  const seen = [];
  let price = 1000;
  const upstream = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    seen.push([req.method, path, req.headers.authorization]);
    const payload = path === '/admin/stock-locations/loc_1'
      ? { stock_location: { id: 'loc_1', sales_channels: [{ id: 'sc_1', is_disabled: false }] } }
      : { draft_order: { id: draft.draftId, sales_channel_id: 'sc_1', status: 'draft', currency_code: 'ils',
        customer_id: draft.customerId, total: 1000, items: [{ id: 'line1', quantity: 1, unit_price: price }] } };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(payload));
  });
  const baseUrl = await listen(upstream);
  t.after(() => upstream.close());
  const reader = createMedusaReader({ baseUrl, branchId, locationId: 'loc_1', salesChannelId: 'sc_1', token: 'mock-admin' });
  const { post } = await fixture(t, reader)();
  const result = await post('/v1/verify', draft);
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(result.text), { verified: true, draftId: draft.draftId, totalAgorot: 100000, branchId });
  price = 999;
  assert.equal((await post('/v1/claims', claim)).status, 409);
  price = 1000;
  assert.equal((await post('/v1/claims', claim)).status, 200);
  const sequence = [['GET', '/admin/stock-locations/loc_1', 'Bearer mock-admin'],
    ['GET', '/admin/draft-orders/draft_1', 'Bearer mock-admin']];
  assert.deepEqual(seen, [...sequence, ...sequence, ...sequence]);
});

test('gateway never returns upstream diagnostics or acquires a claim on verification failure', async t => {
  let unavailable = true;
  const { post } = await fixture(t, { verifyDraft: async request => {
    if (unavailable) throw Error('internal-only-fixture');
    return { ...request, branchId, salesChannelId: 'sc_1', locationId: 'loc_1' };
  } })();
  const failed = await post('/v1/claims', claim);
  assert.equal(failed.status, 409);
  assert.doesNotMatch(failed.text, /internal-only-fixture/);
  unavailable = false;
  assert.equal(JSON.parse((await post('/v1/claims', claim)).text).acquired, true);
});

test('wrong branch and unavailable source cannot create a pending attempt', async t => {
  let mode = 'wrong-branch';
  const { post } = await fixture(t, { verifyDraft: async request => {
    if (mode === 'offline') throw Object.assign(Error('internal-only-fixture'), { code: 'MEDUSA_UNAVAILABLE' });
    return { ...request, branchId: mode === 'wrong-branch' ? 'other' : branchId };
  } })();
  assert.equal((await post('/v1/claims', claim)).status, 409);
  mode = 'offline';
  const failure = await post('/v1/claims', claim);
  assert.equal(failure.status, 503);
  assert.doesNotMatch(failure.text, /internal-only-fixture/);
  mode = 'ready';
  const state = await post('/v1/status', draft);
  assert.equal(state.status, 200);
  assert.deepEqual(JSON.parse(state.text), { status: 'empty', blocked: false });
});

test('two HTTP gateways sharing one local database grant one claim and preserve the lock after both restart', async t => {
  const start = fixture(t, { verifyDraft: async request => ({ ...request, branchId, salesChannelId: 'sc_1', locationId: 'loc_1' }) });
  const gateways = [await start(), await start()];
  const contenders = [claim, { ...claim, method: 'cash', attemptId: 'attempt_2' }];
  const responses = await Promise.all(gateways.map((gateway, i) =>
    gateway.post('/v1/claims', contenders[i], registers[i].token)));
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  const winner = responses.findIndex(r => r.status === 200);
  const body = JSON.parse(responses[winner].text);
  assert.equal(body.acquired, true);
  assert.equal(body.status, 'pending');
  await Promise.all(gateways.map(g => g.close()));

  const { post } = await start();
  const original = contenders[winner];
  for (const {token} of registers) {
    const state = await post('/v1/status', draft, token);
    assert.equal(state.status, 200);
    assert.deepEqual(JSON.parse(state.text), {status: 'pending', blocked: true});
    assert.equal((await post('/v1/verify', draft, token)).status, 409);
  }
  const replay = await post('/v1/claims', original, registers[winner].token);
  assert.equal(replay.status, 200);
  assert.equal(JSON.parse(replay.text).acquired, false);
  assert.equal((await post('/v1/claims', original, registers[1 - winner].token)).status, 409);
  assert.equal((await post('/v1/claims', { ...original, amountAgorot: 40000 }, registers[winner].token)).status, 409);
  assert.ok([400, 404, 405].includes((await post('/v1/resolve', { attemptId: original.attemptId, outcome: 'approved' })).status));
  for (const method of ['cash', 'card']) {
    assert.equal((await post('/v1/claims', { ...claim, method, attemptId: 'retry_' + method })).status, 409);
  }
});
