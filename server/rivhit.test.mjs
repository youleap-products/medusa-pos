import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { checkRivhitConnection, mapPilotDocument } from './rivhit.mjs';

const apiToken = randomUUID();
const row = {
  document_type: 71, is_invoice_receipt: false, is_accounting: true, price_include_vat: true,
  default_customer_name: 'private fixture', default_customer_id: 10,
};
const rows = [row, { ...row, document_type: 92, is_invoice_receipt: true }];
const fixture = (list = rows) => ({ error_code: 0, data: { document_type_list: list } });
const check = fetchImpl => checkRivhitConnection({ apiToken, fetchImpl });
const types = async () => (await check(async () => Response.json(fixture()))).documentTypes;
const mapping = { invoice: 71, invoiceReceipt: 92 };
const receipt = {
  id: 'P1-0002', documentId: 'DEMO-REC-P1-0002', credit: false, returnedAgorot: 0,
  customerId: 'customer-1', totalAgorot: 100000, lines: [{ id: 'item-1', quantity: 2, unitAgorot: 50000 }],
};

test('one fixed read request, no redirects, no merchant/customer metadata returned', async () => {
  let calls = 0;
  const result = await check(async (url, options) => {
    calls++;
    assert.equal(url, 'https://api.rivhit.co.il/online/RivhitOnlineAPI.svc/Document.TypeList');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), { api_token: apiToken });
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json(fixture());
  });
  assert.equal(calls, 1);
  assert.equal(result.ok, true);
  assert.deepEqual(result.documentTypes[0], {
    documentType: 71, invoiceReceipt: false, accounting: true, priceIncludesVat: true,
  });
  assert.doesNotMatch(JSON.stringify(result), /private fixture/);
});

test('missing and malformed tokens cannot trigger a request', async () => {
  let calls = 0;
  for (const token of [undefined, '', 'invalid']) {
    await assert.rejects(checkRivhitConnection({ apiToken: token, fetchImpl: () => calls++ }),
      { code: 'RIVHIT_TEST_TOKEN_REQUIRED' });
  }
  assert.equal(calls, 0);
});

test('transport and provider errors are sanitized and never retried', async () => {
  const cases = [
    [() => { throw new Error(apiToken); }, 'RIVHIT_UNREACHABLE'],
    [() => { throw new DOMException(apiToken, 'TimeoutError'); }, 'RIVHIT_TIMEOUT'],
    [() => new Response(apiToken, { status: 401 }), 'RIVHIT_AUTH_FAILED'],
    [() => new Response(apiToken, { status: 503 }), 'RIVHIT_HTTP_ERROR'],
    [() => Response.json({ error_code: 123, debug_message: apiToken }), 'RIVHIT_API_ERROR'],
  ];
  for (const [action, code] of cases) {
    let calls = 0;
    await assert.rejects(check(async () => { calls++; return action(); }), error =>
      error.code === code && error.message === code && !String(error.stack).includes(apiToken));
    assert.equal(calls, 1);
  }
});

test('ambiguous and malformed HTTP 200 responses fail closed', async () => {
  for (const data of [{}, { error_code: 0 }, fixture([row, row]), fixture([{ document_type: 44 }]), fixture(null)])
    await assert.rejects(check(async () => Response.json(data)), { code: 'RIVHIT_INVALID_RESPONSE' });
  await assert.rejects(check(async () => new Response('html')), { code: 'RIVHIT_INVALID_RESPONSE' });
});

test('mapping only previews original synthetic paid and account documents in agorot', async () => {
  const catalog = await types();
  const paid = mapPilotDocument(receipt, catalog, mapping);
  assert.equal(paid.documentType, 92);
  assert.equal(paid.previewOnly, true);
  assert.equal(paid.totalAgorot, 100000);
  assert.equal(paid.customerId, undefined);
  const credit = { ...receipt, credit: true, documentId: 'DEMO-INV-' + receipt.id };
  assert.equal(mapPilotDocument(credit, catalog, mapping).documentType, 71);
});

test('missing or incompatible merchant mapping blocks preview', async () => {
  const catalog = await types();
  for (const config of [undefined, {}, { invoiceReceipt: 71 }, { invoiceReceipt: 92, invoice: 92 }])
    assert.throws(() => mapPilotDocument(receipt, catalog, config), { code: 'RIVHIT_MAPPING_REQUIRED' });
  assert.throws(() => mapPilotDocument(receipt, [], mapping), { code: 'RIVHIT_MAPPING_REQUIRED' });
});

test('returns, repeated lines, malformed amounts and external documents are excluded', async () => {
  const catalog = await types();
  for (const change of [{ totalAgorot: 1 }, { documentId: 'external' }, { returnedAgorot: 100 },
      { lines: [...receipt.lines, ...receipt.lines], totalAgorot: 200000 }])
    assert.throws(() => mapPilotDocument({ ...receipt, ...change }, catalog, mapping));
});
