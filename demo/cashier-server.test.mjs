import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import { createCashierServer } from './cashier-server.mjs';

const status = {action:'status'};
const sale = {action:'sell',barcode:'729000100001',customer:'0002',cashAgorot:40000,cardAgorot:60000};
const returned = {action:'return',orderId:'order_north',reason:'החזרת פריט תקין',approved:true};
const sold = {state:'sold',stock:11,orderId:'order_north',cashAgorot:40000,cardAgorot:60000};

async function fixture(t,run) {
  const server = createCashierServer({run}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const origin = 'http://127.0.0.1:'+server.address().port;
  return (payload,headers={},path='/cashier',method='POST')=>new Promise((resolve,reject)=>{
    const req = request(origin+path,{method,headers:{
      'Content-Type':'application/json','X-POS-Demo':'cashier',Origin:origin,...headers,
    }},res=>{
      let body = '';
      res.setEncoding('utf8');
      res.on('data',chunk=>{body+=chunk;});
      res.on('end',()=>resolve({code:res.statusCode,headers:res.headers,body}));
    });
    req.on('error',reject);
    req.end(method==='POST' ? typeof payload==='string' ? payload : JSON.stringify(payload) : undefined);
  });
}

test('fixed assets only, no caching, cross-origin reads or framing',async t=>{
  const send = await fixture(t,()=>{throw Error();});
  for (const path of ['/','/cashier.js']) {
    const {code,headers,body} = await send(null,{},path,'GET');
    assert.equal(code,200);
    assert.ok(body.length > 0);
    assert.equal(headers['cache-control'],'no-store');
    assert.match(headers['content-security-policy'],/frame-ancestors 'none'/);
    assert.equal(headers['access-control-allow-origin'],undefined);
  }
  assert.equal((await send(null,{},'/cashier-server.mjs','GET')).code,404);
});

test('access from a foreign origin, mismatched host and duplicate headers never invoke the runner',async t=>{
  let calls = 0;
  const send = await fixture(t,()=>calls++);
  for (const headers of [{Host:'localhost'},{Origin:'null'},{Origin:'https://example.invalid'},
    {'X-POS-Demo':'other'},{'X-POS-Demo':['cashier','cashier']}]) {
    const reply = await send(status,headers);
    assert.equal(reply.code,403);
    assert.equal(reply.headers['access-control-allow-origin'],undefined);
  }
  assert.equal((await send(null,{},'/cashier','OPTIONS')).code,404);
  assert.equal((await send(status,{'Content-Type':'text/plain'})).code,415);
  assert.equal((await send(' '.repeat(1025))).code,413);
  assert.equal(calls,0);
});

test('only exact synthetic actions accepted, including integer tender amounts and manager confirmation',async t=>{
  let calls = 0;
  const send = await fixture(t,()=>calls++);
  for (const payload of ['{','{"action":"sell","action":"status"}',String.raw`{"\u0061ction":"sell","action":"status"}`,
    [],null,{...status,unexpected:1},{...sale,barcode:'bad'},{...sale,customer:'0001'},
    {...sale,cashAgorot:40001},{...sale,cashAgorot:'40000'},{...sale,cardAgorot:100001,cashAgorot:-1},
    {...sale,cashAgorot:1.5,cardAgorot:99998.5},{...returned,approved:false},{...returned,reason:''},
    {...returned,orderId:'../order_north'}]) assert.equal((await send(payload)).code,400);
  assert.equal(calls,0);
});

test('separates sale, state and return, strips extra output and hides runner failures',async t=>{
  const seen = [];
  const send = await fixture(t,payload=>{
    seen.push(payload);
    if (seen.length===1) throw Error('private failure');
    if (seen.length===2) return {...sold,cardAgorot:0};
    return {...sold,state:payload.action==='return'?'returned':'sold',private:'private field'};
  });
  for (let i=0; i<2; i++) {
    const reply = await send(status);
    assert.equal(reply.code,503);
    assert.deepEqual(JSON.parse(reply.body),{error:'DEMO_UNAVAILABLE'});
  }
  assert.deepEqual(JSON.parse((await send(sale)).body),sold);
  assert.deepEqual(JSON.parse((await send(returned)).body),{...sold,state:'returned'});
  assert.deepEqual(seen,[status,status,sale,returned]);
});

test('one operation at a time, releases only after runner settles',async t=>{
  const entered = Promise.withResolvers();
  const done = Promise.withResolvers();
  const send = await fixture(t,async ()=>{entered.resolve();return done.promise;});
  const first = send(sale);
  await Promise.race([entered.promise,first.then(()=>{throw Error('runner did not start');})]);
  try { assert.equal((await send(sale)).code,409); }
  finally { done.resolve(sold); }
  assert.equal((await first).code,200);
  assert.equal((await send(status)).code,200);
});

test('cash-only and card-only tenders are valid without exposing extra status data',async t=>{
  const send = await fixture(t,input => input.action==='status'
    ? {state:'ready',stock:12,extra:'omitted'}
    : {...sold,cardAgorot:input.cardAgorot,cashAgorot:input.cashAgorot});
  assert.deepEqual(JSON.parse((await send(status)).body),{state:'ready',stock:12});
  for (const cashAgorot of [0,100000]) {
    const cardAgorot = 100000-cashAgorot;
    assert.deepEqual(JSON.parse((await send({...sale,cashAgorot,cardAgorot})).body),
      {...sold,cashAgorot,cardAgorot});
  }
});

test('a draft can be displayed on status only and is never a paid receipt',async t=>{
  const pending = {...sold,state:'draft',stock:12};
  const send = await fixture(t,()=>pending);
  assert.deepEqual(JSON.parse((await send(status)).body),pending);
  assert.equal((await send(sale)).code,503);
  assert.equal((await send(returned)).code,503);
});

test('a mismatched shift blocks the receipt',async t=>{
  const send = await fixture(t,()=>({...sold,summary:{kind:'X',netAgorot:100000,expectedCashAgorot:42000}}));
  assert.equal((await send(status)).code,503);
});
