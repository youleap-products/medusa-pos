import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHandler } from './awsHandler.mjs';
import { template } from '../infra/build-staging.mjs';

const cfg = {environment:'staging',stagingConfirmed:'yes',baseUrl:'https://argento-rms.youleap.com',
  token:'fixture-only',branchId:'store',salesChannelId:'sc1',locationId:'loc1'};
const draft = {draftId:'test1',totalAgorot:100000,currency:'ILS',customerId:'customer1',
  lines:[{id:'line1',quantity:1,unitAgorot:100000}]};
const source = async url => url.pathname.includes('stock-locations') ?
  Response.json({stock_location:{id:'loc1',sales_channels:[{id:'sc1',is_disabled:false}]}}) :
  Response.json({draft_order:{status:'draft',id:'test1',currency_code:'ils',total:1000,sales_channel_id:'sc1',
    customer_id:'customer1',items:[{id:'line1',quantity:1,unit_price:1000}]}});

test('isolated Lambda build links the exact three secrets and no public access',async () => {
  const doc=template();
  assert.ok(JSON.stringify(doc).length<51200);
  assert.equal(Object.values(doc.Resources).filter(r=>r.Type==='AWS::SecretsManager::Secret').length,3);
  assert.ok(!Object.values(doc.Resources).some(r=>/Url|Permission|ApiGateway/.test(r.Type)));
  const rules = doc.Resources.Execution.Properties.Policies[0].PolicyDocument.Statement;
  assert.equal(rules[0].Resource.length,3);
  assert.ok(rules.every(r=>r.Resource!=='*'));
  const exports = {};
  class Client { async send(){ throw Error('fixture-only'); } }
  const sdk = {SecretsManagerClient:Client,DynamoDBClient:Client,GetItemCommand:Client,PutItemCommand:Client};
  const script = new Function('exports','require','process',doc.Resources.Gateway.Properties.Code.ZipFile);
  script(exports,()=>sdk,{env:{TABLE:'fixture'}});
  assert.deepEqual(await exports.handler({action:'storage'}),{ok:false,code:'LEDGER_UNAVAILABLE'});
  assert.deepEqual(await exports.handler({action:'medusa'}),{ok:false,code:'UNVERIFIED'});
});

test('health and storage never read provider secrets, and unsupported inputs have no side effects', async () => {
  let calls=0;
  const handler=makeHandler({readSecret:async()=>{calls++;},claims:{status:async()=>({blocked:false})},
    fetchImpl:async()=>new Response('OK')});
  assert.ok((await handler({action:'health'})).ok);
  assert.ok((await handler({action:'storage'})).ok);
  for (const event of [{action:'pay'},{action:'hyp',url:'override'},{action:'verify',draft:{...draft,branchId:'other'}}])
    assert.equal((await handler(event)).code,'INVALID_REQUEST');
  assert.equal(calls,0);
});

test('verified draft is checked before claim, replay stays blocked and wrong totals fail', async () => {
  let blocked=false;
  const reads=[];
  const handler=makeHandler({readSecret:async key=>{reads.push(key);return JSON.stringify(cfg);},fetchImpl:source,
    claims:{status:async()=>({blocked}),claim:async input=>{
      assert.equal(input.branchId,'store');blocked=true;return {acquired:true,status:'pending'};
    }}});
  assert.ok((await handler({action:'medusa'})).ok);
  assert.equal((await handler({action:'verify',draft})).verified,true);
  assert.equal((await handler({action:'verify',draft:{...draft,totalAgorot:999}})).code,'MEDUSA_TOTAL_CHANGED');
  assert.ok((await handler({action:'claim',draft,attempt:{
    registerId:'reg1',attemptId:'try1',amountAgorot:60000,method:'card'}})).acquired);
  assert.equal((await handler({action:'verify',draft})).code,'CLAIM_BLOCKED');
  assert.ok(reads.every(s=>s==='MEDUSA'));
});

test('invalid provider configuration does not escape or request unrelated credentials',async () => {
  const keys=[];
  const handler=makeHandler({readSecret:async k=>{keys.push(k);return 'malformed-hidden-value';}});
  for (const action of ['medusa','rivhit','hyp']) {
    const result=await handler({action});
    assert.equal(result.ok,false);
    assert.doesNotMatch(JSON.stringify(result),/hidden/);
  }
  assert.deepEqual(keys,['MEDUSA','RIVHIT','HYP']);
});
