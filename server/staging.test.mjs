import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, rmSync } from 'node:fs';
import { verifyStagingDraft } from '../utils/payment/stagingClient.ts';
import { checkServices, stagingServer } from './staging.mjs';

const env = { POS_MODE:'sandbox', POS_CHANNEL:'sc_1', POS_BRANCH:'branch_1', POS_LOCATION:'loc_1',
  MEDUSA_TEST_JWT:'private-server-only', MEDUSA_TEST_URL:'https://test.invalid',
  POS_TEST_DRAFT_ID:'draft_1', POS_TEST_TOTAL_AGOROT:'100000' };
const draft = { draftId:'draft_1', currency:'ILS', totalAgorot:100000, customerId:'customer_1',
  lines:[{id:'line_1', quantity:1, unitAgorot:100000}] };
const source = path => path.startsWith('/admin/stock-locations/') ?
  {stock_location:{id:'loc_1',sales_channels:[{id:'sc_1',is_disabled:false}]}} :
  {draft_order:{id:'draft_1',status:'draft',currency_code:'ils',sales_channel_id:'sc_1',customer_id:'customer_1',
    total:1000,items:[{id:'line_1',quantity:1,unit_price:1000}]}};

test('without confirmed test configuration no remote calls occur', async () => {
  let calls = 0;
  const http = async () => { calls++; };
  await assert.rejects(checkServices({...env, POS_MODE:'production'}, http));
  const report = await checkServices({POS_MODE:'sandbox',RIVHIT_TEST_API_TOKEN:randomUUID(),
    RIVHIT_TEST_ACCOUNT_CONFIRMED:'no'}, http);
  assert.equal(report.medusa.status,'missing');
  assert.equal(report.hyp.status,'missing');
  assert.equal(report.rivhit.status,'unverified');
  assert.equal(calls,0);
});

test('independent service checks only report verified evidence and conceal credentials', async () => {
  const config = {...env,RIVHIT_TEST_ACCOUNT_CONFIRMED:'yes',RIVHIT_TEST_API_TOKEN:randomUUID(),
    HYP_TEST_TERMINAL:'9999999999',HYP_TEST_USER:'fixture',HYP_TEST_PASSWORD:'private-only',
    HYP_UAT_URL:'https://cguat2.creditguard.co.il/xpo/Relay',HYP_TEST_CG_UID:'123',HYP_TEST_TRAN_ID:'321',
    HYP_TEST_AMOUNT_AGOROT:'60000'};
  const http = async (url, options) => {
    const {hostname,pathname} = new URL(url);
    if (hostname === 'test.invalid') return Response.json(source(pathname));
    if (hostname === 'api.rivhit.co.il') return Response.json({ error_code:0, data:{document_type_list:[
      {document_type:44,is_invoice_receipt:true,is_accounting:true,price_include_vat:true},
    ]}});
    assert.equal(hostname, 'cguat2.creditguard.co.il');
    assert.match(options.body, /inquireTransactions/);
    return new Response('<ashrait><response><command>inquireTransactions</command><result>000</result>' +
      '<inquireTransactions><transactions><transaction><terminalNumber>9999999999</terminalNumber>' +
      '<cgUid>123</cgUid><tranId>321</tranId><total>60000</total><currency>ILS</currency>' +
      '<financialStatus>Transmitted</financialStatus><status>000</status></transaction></transactions>' +
      '<totals><totalMatch>1</totalMatch></totals></inquireTransactions></response></ashrait>');
  };
  const report = await checkServices(config, http);
  assert.ok(Object.values(report).every(r => r.status === 'verified'));
  const changed = await checkServices({...config,HYP_TEST_AMOUNT_AGOROT:'60001'}, http);
  assert.equal(changed.hyp.status,'unverified');
  assert.equal(changed.medusa.status,'verified');
  assert.equal(changed.rivhit.status,'verified');
  assert.doesNotMatch(JSON.stringify([report, changed]), /private|9999999999|fixture|customer_1/);
});

test('register client → HTTP gateway → authenticated Medusa HTTP fixture → blocked retry', async t => {
  const original = process.env.NODE_ENV;
  process.env.NODE_ENV = 'test';
  const dir = mkdtempSync(join(tmpdir(),'hyp-staging-'));
  const servers = [];
  t.after(async () => {
    for (const s of servers) await new Promise(done => s.close(done));
    rmSync(dir,{recursive:true,force:true});
    if (original === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = original;
  });
  async function listen(s) {
    servers.push(s);
    s.listen(0,'127.0.0.1');
    await once(s,'listening');
    return 'http://127.0.0.1:' + s.address().port;
  }
  const origin = await listen(createServer((req,res) => {
    if (req.headers.authorization !== 'Bearer ' + env.MEDUSA_TEST_JWT || req.method !== 'GET')
      return res.writeHead(403).end();
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(source(req.url)));
  }));
  const bearer = randomUUID();
  const baseUrl = await listen(stagingServer({...env,MEDUSA_TEST_URL:origin,POS_DB_FILE:join(dir,'claims.sqlite'),
    POS_REGISTERS_JSON:JSON.stringify([{id:'register1',token:bearer}])}));
  const client = {baseUrl,bearer};
  assert.equal((await verifyStagingDraft(client,draft)).branchId,env.POS_BRANCH);
  await assert.rejects(verifyStagingDraft(client,{...draft,customerId:null}));
  const claim = await fetch(baseUrl + '/v1/claims', {method:'POST',headers:{
    Authorization:'Bearer ' + bearer, 'Content-Type':'application/json'},
    body:JSON.stringify({draft,attemptId:'attempt_1',method:'card',amountAgorot:60000})});
  assert.equal((await claim.json()).acquired,true);
  await assert.rejects(verifyStagingDraft(client,draft), /STAGING_DRAFT_UNVERIFIED/);
});
