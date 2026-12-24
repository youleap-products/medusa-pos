import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createCashierServer} from './cashier-server.mjs';
import {parseRegisterCart} from './register-cart.ts';

const cart={customerId:'customer-9',lines:[{id:'item-2',quantity:1,unitAgorot:14990}],totalAgorot:14990,cashAgorot:4990,cardAgorot:10000};
const payload=JSON.stringify({action:'sell',...cart});
const receipt={state:'sold',orderId:'order_demo',...cart};

async function connect(t,run) {
  const server=createCashierServer({run,register:{bundle:'demo',parse:parseRegisterCart}});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin='http://127.0.0.1:'+server.address().port;
  return (body=payload,path='/register',from=origin)=>fetch(origin+path,{
    method:'POST',body,headers:{origin:from,'content-type':'application/json','x-pos-demo':'cashier'},
  });
}

test('the register rejects duplicate nested keys, fractional syntax and other origins before dispatch',async t=>{
  let calls=0;
  const post=await connect(t,()=>{calls++;return receipt;});
  for (const body of [
    payload.replace('"cashAgorot":4990','"cashAgorot":4991'),
    payload.replace('"cashAgorot":4990','"cashAgorot":50,"cashAgorot":4990'),
    payload.replace('"id":','"id":"item-3","i\\u0064":'),
    payload.replace('"action":','"action":"status","action":'),
    payload.replace('"quantity":1','"quantity":1e0'),
    JSON.stringify({action:'return',orderId:receipt.orderId,approved:true,reason:'החזרת פריט תקין'}),
  ]) assert.equal((await post(body)).status,400);
  assert.equal((await post(payload,'/cashier')).status,404);
  assert.equal((await post(payload,'/register','https://example.invalid')).status,403);
  assert.equal(calls,0);
});

test('the register returns only public fields and never confirms a different customer',async t=>{
  const responses=[{...receipt,privateData:'hidden'}, {...receipt,customerId:'customer-10'}, {...receipt,cashAgorot:1,cardAgorot:14989}, {state:'ready'}];
  const post=await connect(t,()=>responses.shift());
  assert.deepEqual(await (await post()).json(),receipt);
  for (let i=0;i<3;i++) assert.equal((await post()).status,503);
});

test('overlapping writes are locked and an existing conflicting sale cannot be retried as a new sale',async t=>{
  const {promise,resolve}=Promise.withResolvers();
  const started=Promise.withResolvers();
  const post=await connect(t,async()=>{
    started.resolve();
    await promise;
    throw Error('REGISTER_CART_CONFLICT');
  });
  const first=post();
  await started.promise;
  try {
    assert.deepEqual(await (await post()).json(),{error:'BUSY'});
  } finally {resolve();}
  const conflict=await first;
  assert.equal(conflict.status,409);
  assert.deepEqual(await conflict.json(),{error:'REGISTER_CART_CONFLICT'});
});

for (const state of ['draft','pending']) test(state+' is visible on status only and never as proof of sale',async t=>{
  const draft={...receipt,state};
  const post=await connect(t,()=>draft);
  assert.deepEqual(await (await post('{"action":"status"}')).json(),draft);
  assert.equal((await post()).status,503);
});

test('another process holding the store lock is a conflict without exposing database errors',async t=>{
  const post=await connect(t,()=>{throw Error('DEMO_CYCLE_BUSY');});
  const response=await post();
  assert.equal(response.status,409);
  assert.deepEqual(await response.json(),{error:'BUSY'});
});
