import test from 'node:test';
import assert from 'node:assert/strict';
import * as retired from './argento.mjs';
import { template } from '../infra/build-staging.mjs';
import { makeHandler } from './awsHandler.mjs';
import { createMedusaReader } from './medusa.mjs';

test('no tenant connection or Medusa credential path in AWS',()=>{
  assert.deepEqual(Object.keys(retired),['tenantConnectorEnabled']);
  assert.equal(retired.tenantConnectorEnabled,false);
  const {Resources:r}=template();
  assert.ok(!Object.hasOwn(r.Gateway.Properties.Environment.Variables,'MEDUSA'));
  assert.doesNotMatch(r.Gateway.Properties.Code.ZipFile,/youleap\.com|argento/i);
  assert.doesNotMatch(JSON.stringify(r.Execution),/MedusaSecret/);
});

test('health, stock location and fixture verification never use real transport or credentials',async()=>{
  let calls=0;
  const deny=async()=>{calls++;throw Error('unexpected access');};
  const handler=makeHandler({readSecret:deny,fetchImpl:deny,claims:{status:async()=>({blocked:false})}});
  for (const action of ['health','medusa']) assert.equal((await handler({action})).mode,'synthetic');
  const draft={draftId:'demo-draft-1',customerId:null,currency:'ILS',totalAgorot:100000,
    lines:[{id:'demo-line',quantity:1,unitAgorot:100000}]};
  assert.equal((await handler({action:'verify',draft})).verified,true);
  for(const changes of [{draftId:'order1'},{customerId:'customer1'},{totalAgorot:99}])
    assert.notEqual((await handler({action:'verify',draft:{...draft,...changes}})).verified,true);
  assert.equal(calls,0);
});

test('standalone reader refuses external Medusa hosts before any request',()=>{
  assert.throws(()=>createMedusaReader({baseUrl:'https://customer.example',token:'fixture',
    branchId:'x',salesChannelId:'y',locationId:'z'}),{code:'MEDUSA_CONFIG'});
});
