import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRelay } from '../infra/relay.mjs';
import { verifyStagingDraft } from '../utils/payment/stagingClient.ts';

test('register verifies via the private invoke relay, isolated from branch and credential overrides', async t => {
  const previous=process.env.NODE_ENV;
  process.env.NODE_ENV='test';
  const bearer=randomUUID();
  const env={POS_MODE:'sandbox',POS_BRANCH:'branch1',POS_AWS_ACCOUNT:'123456789012',
    POS_REGISTERS_JSON:JSON.stringify([{id:'reg1',token:bearer}])};
  const draft={draftId:'draft1',currency:'ILS',customerId:null,totalAgorot:100000,
    lines:[{id:'line1',quantity:1,unitAgorot:100000}]};
  let mode='ok';
  const events=[];
  class InvokeCommand {constructor(input){ this.input=input; }}
  const client={send:async cmd=>{
    events.push(cmd.input);
    return {StatusCode:200,FunctionError:mode==='error'?'Unhandled':undefined,Payload:Buffer.from(JSON.stringify({
      verified:true,draftId:draft.draftId,totalAgorot:100000,branchId:mode==='wrong'?'other':'branch1',extra:'discard',
    }))};
  }};
  const server=createRelay({env,client,InvokeCommand});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.close();if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous;});
  const baseUrl='http://127.0.0.1:'+server.address().port;
  const verify=()=>verifyStagingDraft({baseUrl,bearer},draft);
  const result=await verify();
  assert.equal(result.verified,true);
  assert.equal(events[0].FunctionName,'arn:aws:lambda:eu-west-1:123456789012:function:you-pos-hyp-staging');
  assert.deepEqual(JSON.parse(events[0].Payload.toString()),{action:'verify',draft});
  assert.ok(!events[0].Payload.toString().includes(bearer));
  mode='wrong';await assert.rejects(verify());
  mode='error';await assert.rejects(verify());
  await assert.rejects(verifyStagingDraft({baseUrl,bearer:randomUUID()},draft));
  const r=await fetch(baseUrl+'/v1/status',{method:'POST',headers:{Authorization:'Bearer '+bearer,
    'Content-Type':'application/json'},body:JSON.stringify(draft)});
  assert.equal(r.status,404);
  assert.equal(events.length,3);
});
