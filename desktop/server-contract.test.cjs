'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const {HOME, ORIGIN, allowResponse} = require('./policy.cjs');

function request(path, method = 'GET', body, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(ORIGIN + path, {method, headers}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({
        statusCode: res.statusCode, responseHeaders: res.headersDistinct,
        method, url: ORIGIN + path,
        resourceType: method === 'POST' ? 'xhr' : path === '/' ? 'mainFrame' : 'script',
        body: Buffer.concat(chunks).toString('utf8')
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

test('desktop policy accepts actual demo-server contract and does not alter login or replay writes', async t => {
  const {createCashierServer} = await import('../demo/cashier-server.mjs');
  let reads = 0;
  const server = createCashierServer({
    run: async input => {
      assert.equal(input.action, 'status'); // never dispatch any simulated sale
      reads++;
      return {state: 'ready'};
    },
    register: {
      bundle: 'document.getElementById("root").textContent = "synthetic contract fixture";',
      auth: {
        cashier(pin) {if (pin !== 'synthetic-test') throw Error('SHIFT_ACCESS_DENIED');},
      }
    }
  });
  // Do not attach to an existing process: this test requires a free port.
  await new Promise((resolve,reject) => {
    server.once('error',reject);
    server.listen(8790,'127.0.0.1',resolve);
  });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const page = await request('/');
  assert.equal(page.url, HOME);
  assert.ok(page.body.includes('/register.js'));
  assert.ok(allowResponse(page));
  assert.ok(allowResponse(await request('/register.js')));
  const headers = {Origin: ORIGIN, 'X-POS-Demo':'cashier', 'Content-Type':'application/json'};
  const denied = await request('/register','POST','{"action":"status"}',headers);
  assert.equal(denied.statusCode,403);
  assert.ok(allowResponse(denied));
  assert.equal(reads,0);
  const allowed = await request('/register','POST','{"action":"status"}',{...headers,'X-Cashier-Pin':'synthetic-test'});
  assert.equal(allowed.statusCode,200);
  assert.deepEqual(JSON.parse(allowed.body),{state:'ready'});
  assert.ok(allowResponse(allowed));
  assert.equal(reads,1);
});
