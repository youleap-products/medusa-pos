import assert from 'node:assert/strict';
import test from 'node:test';
import { hypSecret, rivhitSecret, providerSecrets } from './providerSecrets.mjs';
import { checkServices } from './staging.mjs';

const hyp = Object.freeze({
  environment: 'sandbox', sandboxUrl: 'https://cguat2.creditguard.co.il/xpo/Relay',
  terminalNumber: '0000000123', username: 'test-only', password: 'private-fixture&=',
  cgUid: '12345678901234567890', tranId: '007', amountAgorot: '6080',
});
const rivhit = Object.freeze({
  environment: 'sandbox', apiToken: '00000000-0000-4000-8000-000000000001', testAccountConfirmed: 'yes',
});
const rejects = fn => assert.throws(fn, { message: 'PROVIDER_SANDBOX_SECRETS_INVALID' });

test('scoped mappings preserve string precision and emit only allowlisted frozen fields', t => {
  const fetchMock = t.mock.method(globalThis, 'fetch', () => { throw Error('no transport'); });
  const h = hypSecret(hyp);
  const r = rivhitSecret(rivhit);
  const both = providerSecrets(hyp, rivhit);
  assert.deepEqual(h, {
    POS_MODE: 'sandbox', HYP_UAT_URL: hyp.sandboxUrl, HYP_TEST_TERMINAL: hyp.terminalNumber,
    HYP_TEST_USER: hyp.username, HYP_TEST_PASSWORD: hyp.password, HYP_TEST_CG_UID: hyp.cgUid,
    HYP_TEST_TRAN_ID: hyp.tranId, HYP_TEST_AMOUNT_AGOROT: hyp.amountAgorot,
  });
  assert.deepEqual(r, {
    POS_MODE: 'sandbox', RIVHIT_TEST_API_TOKEN: rivhit.apiToken, RIVHIT_TEST_ACCOUNT_CONFIRMED: 'yes',
  });
  assert.deepEqual(both, { ...h, ...r });
  assert.ok([h, r, both].every(Object.isFrozen));
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('requires both sandbox declarations and independent test account confirmation', () => {
  for (const environment of ['production', 'live', 'SANDBOX', ' sandbox', true]) {
    rejects(() => providerSecrets({ ...hyp, environment }, rivhit));
    rejects(() => providerSecrets(hyp, { ...rivhit, environment }));
  }
  for (const testAccountConfirmed of ['no', 'YES', true, 'yes ']) {
    rejects(() => rivhitSecret({ ...rivhit, testAccountConfirmed }));
  }
  rejects(() => rivhitSecret({ ...rivhit, apiToken: 'not-a-token' }));
  rejects(() => providerSecrets(rivhit, hyp));
});

test('rejects incomplete objects, extra environment overrides, nested values and accessors', () => {
  for (const [map, fixture] of [[hypSecret, hyp], [rivhitSecret, rivhit]]) {
    for (const key of Object.keys(fixture)) {
      const incomplete = { ...fixture };
      delete incomplete[key];
      rejects(() => map(incomplete));
      for (const value of [' ', 'a\nsecret', null, 1, ['x'], {}]) rejects(() => map({ ...fixture, [key]: value }));
    }
    for (const key of ['POS_MODE', 'MEDUSA_TEST_JWT', '__proto__', 'fetchImpl', 'url', Symbol()]) {
      rejects(() => map({ ...fixture, [key]: 'private-fixture' }));
    }
    for (const input of [null, [], JSON.stringify(fixture), Object.create(fixture)]) rejects(() => map(input));
    let reads = 0;
    const accessor = Object.defineProperty({ ...fixture }, 'environment', { get() { reads++; return 'sandbox'; } });
    rejects(() => map(accessor));
    assert.equal(reads, 0);
  }
});

test('fails closed for non-UAT hosts and invalid inquiry references without disclosing credentials', () => {
  for (const changes of [
    { sandboxUrl: 'https://cg.creditguard.co.il/xpo/Relay' },
    { sandboxUrl: 'https://cguat2.creditguard.co.il.example.org/xpo/Relay' },
    { sandboxUrl: hyp.sandboxUrl + '?token=private-fixture' },
    { terminalNumber: 'bad' }, { cgUid: '1'.repeat(21) }, { tranId: 'text' },
    ...['0', '-10', '0.01', '1e3', '9007199254740992'].map(amountAgorot => ({ amountAgorot })),
  ]) rejects(() => hypSecret({ ...hyp, ...changes }));
});

test('offline checkServices uses only the selected provider and excludes secrets in its report', async () => {
  const calls = [];
  const stub = async (url, init) => {
    calls.push(new URL(url).hostname);
    if (url === hyp.sandboxUrl) {
      assert.equal(new URLSearchParams(init.body).get('password'), hyp.password);
      return new Response('<ashrait><response><command>inquireTransactions</command><result>000</result>' +
        '<inquireTransactions><transactions><transaction><terminalNumber>0000000123</terminalNumber>' +
        '<cgUid>12345678901234567890</cgUid><tranId>007</tranId><total>6080</total><currency>ILS</currency>' +
        '<status>000</status><financialStatus>Captured</financialStatus></transaction></transactions>' +
        '<totals><totalMatch>1</totalMatch></totals></inquireTransactions></response></ashrait>');
    }
    assert.equal(JSON.parse(init.body).api_token, rivhit.apiToken);
    return Response.json({ error_code: 0, data: { document_type_list: [
      { document_type: 1, is_invoice_receipt: true, is_accounting: true, price_include_vat: true },
    ] } });
  };
  for (const [env, expected, hosts] of [
    [hypSecret(hyp), ['verified', 'missing'], ['cguat2.creditguard.co.il']],
    [rivhitSecret(rivhit), ['missing', 'verified'], ['api.rivhit.co.il']],
    [providerSecrets(hyp, rivhit), ['verified', 'verified'], ['cguat2.creditguard.co.il', 'api.rivhit.co.il']],
  ]) {
    calls.length = 0;
    const report = await checkServices(env, stub);
    assert.equal(report.medusa.status, 'missing');
    assert.deepEqual([report.hyp.status, report.rivhit.status], expected);
    assert.deepEqual(calls.sort(), hosts.sort());
    for (const value of [hyp.username, hyp.password, hyp.cgUid, rivhit.apiToken])
      assert.ok(!JSON.stringify(report).includes(value));
  }
});
