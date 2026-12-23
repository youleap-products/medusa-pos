import test from 'node:test';
import assert from 'node:assert/strict';
import { makeHandler } from './awsHandler.mjs';
import { template } from '../infra/build-staging.mjs';

const draft = {draftId:'demo-draft-1',totalAgorot:100000,currency:'ILS',customerId:null,
  lines:[{id:'demo-line',quantity:1,unitAgorot:100000}]};

test('isolated Lambda build links only two provider secrets and no public access',async () => {
  const doc=template();
  assert.ok(JSON.stringify(doc).length<51200);
  assert.equal(Object.values(doc.Resources).filter(r=>r.Type==='AWS::SecretsManager::Secret').length,3);
  assert.ok(!Object.values(doc.Resources).some(r=>/Url|Permission|ApiGateway/.test(r.Type)));
  const rules = doc.Resources.Execution.Properties.Policies[0].PolicyDocument.Statement;
  assert.equal(rules[0].Resource.length,2);
  assert.ok(rules.every(r=>r.Resource!=='*'));
  const exports = {};
  class Client { async send(){ throw Error('fixture-only'); } }
  const sdk = {SecretsManagerClient:Client,DynamoDBClient:Client,GetItemCommand:Client,PutItemCommand:Client};
  const script = new Function('exports','require','process',doc.Resources.Gateway.Properties.Code.ZipFile);
  script(exports,()=>sdk,{env:{TABLE:'fixture'}});
  assert.deepEqual(await exports.handler({action:'storage'}),{ok:false,code:'LEDGER_UNAVAILABLE'});
  assert.deepEqual(await exports.handler({action:'medusa'}),{ok:true,mode:'synthetic',check:'fixture-location'});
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
  const handler=makeHandler({readSecret:async key=>{reads.push(key);throw Error();},
    claims:{status:async()=>({blocked}),claim:async input=>{
      assert.equal(input.branchId,'demo-store');blocked=true;return {acquired:true,status:'pending'};
    }}});
  assert.ok((await handler({action:'medusa'})).ok);
  assert.equal((await handler({action:'verify',draft})).verified,true);
  assert.equal((await handler({action:'verify',draft:{...draft,totalAgorot:999}})).code,'MEDUSA_TOTAL_CHANGED');
  assert.ok((await handler({action:'claim',draft,attempt:{
    registerId:'reg1',attemptId:'try1',amountAgorot:60000,method:'card'}})).acquired);
  assert.equal((await handler({action:'verify',draft})).code,'CLAIM_BLOCKED');
  assert.equal(reads.length,0);
});

test('invalid provider configuration does not escape or request unrelated credentials',async () => {
  const keys=[];
  const handler=makeHandler({readSecret:async k=>{keys.push(k);return 'malformed-hidden-value';}});
  for (const action of ['rivhit','hyp']) {
    const result=await handler({action});
    assert.equal(result.ok,false);
    assert.doesNotMatch(JSON.stringify(result),/hidden/);
  }
  assert.deepEqual(keys,['RIVHIT','HYP']);
});
