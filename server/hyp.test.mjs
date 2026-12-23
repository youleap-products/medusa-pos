import test from 'node:test';
import assert from 'node:assert/strict';
import { createHypInquiry } from './hyp.mjs';

const config = {
  environment: 'sandbox', sandboxUrl: 'https://cguat2.creditguard.co.il/xpo/Relay',
  terminalNumber: '9999999999', username: 'fixture-only', password: 'fixture-password',
};
const criteria = { cgUid: '123', tranId: '321', amountAgorot: 60000 };
const row = '<transaction><terminalNumber>9999999999</terminalNumber><cgUid>123</cgUid>' +
  '<tranId>321</tranId><total>60000</total><currency code="1">ILS</currency><status>000</status>' +
  '<financialStatus>Transmitted</financialStatus><cardMask>private-value</cardMask></transaction>';
const xml = '<?xml version="1.0"?><ashrait><response><command>inquireTransactions</command>' +
  '<result>000</result><inquireTransactions><transactions>' + row + '</transactions>' +
  '<totals><totalMatch>1</totalMatch></totals></inquireTransactions></response></ashrait>';
const bind = fetchImpl => createHypInquiry({ ...config, fetchImpl });
const observe = body => bind(async () => new Response(body))(criteria);

test('only sends a fixed server-bound inquiry and redacts all detail except the observation', async () => {
  let sent;
  const inquiry = bind(async (url, init) => {
    sent = { url, ...init };
    return new Response(xml);
  });
  const result = await inquiry({ ...criteria, terminalNumber: '7777777', sandboxUrl: 'http://example.org' });
  assert.deepEqual(result, { status: 'observed', financialStatus: 'Transmitted', currency: 'ILS', amountAgorot: 60000 });
  assert.equal(sent.url, config.sandboxUrl);
  assert.equal(sent.method, 'POST');
  assert.equal(sent.redirect, 'error');
  assert.ok(sent.signal instanceof AbortSignal);
  assert.equal(sent.headers['Content-Type'], 'application/x-www-form-urlencoded');
  const form = new URLSearchParams(sent.body);
  assert.equal(form.get('user'), config.username);
  assert.equal(form.get('password'), config.password);
  assert.equal(form.get('int_in'), '<ashrait><request><version>2000</version><language>ENG</language><dateTime/><requestId/>' +
    '<command>inquireTransactions</command><inquireTransactions><terminalNumber>9999999999</terminalNumber>' +
    '<cgUid>123</cgUid></inquireTransactions></request></ashrait>');
});

test('configuration fails closed before transport', () => {
  const urls = ['http://cguat2.creditguard.co.il/xpo/Relay','https://cg.creditguard.co.il/xpo/Relay',
    'https://cguat2.creditguard.co.il.example.org/xpo/Relay', config.sandboxUrl + '?redirect=1',
    config.sandboxUrl.replace('/xpo', ':9443/xpo'), config.sandboxUrl.replace('cguat', 'user@cguat')];
  for (const changes of [...urls.map(sandboxUrl => ({ sandboxUrl })), { environment: 'live' },
    { username: ' ' }, { password: '' }, { terminalNumber: '<bad>' }]) {
    assert.throws(() => createHypInquiry({ ...config, ...changes, fetchImpl: async () => {} }), /HYP_SANDBOX_CONFIG_REQUIRED/);
  }
});

test('missing or unsupported references never call transport', async () => {
  let calls = 0;
  const inquiry = bind(async () => { calls++; });
  for (const changes of [{ cgUid: '<foo/>' }, { tranId: '' }, { cgUid: 123 },
    { amountAgorot: 0 }, { amountAgorot: 1.2 }, { amountAgorot: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.deepEqual(await inquiry({ ...criteria, ...changes }), { status: 'unknown', reason: 'invalid-reference' });
  }
  assert.equal(calls, 0);
});

test('discards mismatched, ambiguous, incomplete or malformed replies', async () => {
  for (const body of [
    ...['9999999999', '123', '321', '60000', 'ILS', 'Transmitted', '<status>000', '<result>000',
      'inquireTransactions', '<totalMatch>1'].map(s => xml.replace(s, s + '9')),
    xml.replace(row, row + row).replace('Match>1', 'Match>2'),
    xml.replace(row, ''), xml.replace('<cgUid>', '<cgUid>123</cgUid><cgUid>'),
    xml.replace('<ashrait>', '<!DOCTYPE ashrait><ashrait>'), xml.slice(0, -2),
    xml + ' '.repeat(256 * 1024), xml + xml,
  ]) assert.equal((await observe(body)).status, 'unknown');
});

test('selects only the named transaction and never promotes a pending observation to approval', async () => {
  const related = row.replace('321', '322');
  const result = await observe(xml.replace('Transmitted', 'Pending').replace('<transactions>', '<transactions>' + related)
    .replace('Match>1', 'Match>2'));
  assert.deepEqual(result, { status: 'observed', financialStatus: 'Pending', amountAgorot: 60000, currency: 'ILS' });
});

test('no retries or provider detail on redirects, failures or timeouts', async () => {
  for (const [reply, reason] of [
    [new Response('private-value', { status: 403 }), 'http'],
    [new Response(xml, { status: 302 }), 'http'],
    [{ redirected: true, status: 200 }, 'http'],
    [new DOMException(config.password, 'TimeoutError'), 'timeout'],
    [new Error(config.password), 'unavailable'],
  ]) {
    let calls = 0;
    const inquiry = bind(async () => {
      calls++;
      if (reply instanceof Error) throw reply;
      return reply;
    });
    assert.deepEqual(await inquiry(criteria), { status: 'unknown', reason });
    assert.equal(calls, 1);
  }
});
