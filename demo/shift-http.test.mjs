import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createCashierServer} from './cashier-server.mjs';
import {createShiftAuth} from './shift-auth.mjs';
import {createShiftLedger} from './shift-ledger.mjs';

test('north server authenticates both operators and only accepts shift commands from the UI',async t=>{
  const auth=createShiftAuth();
  const {cashier,manager,south}=auth.pins;
  const db=createShiftLedger(':memory:');
  const server=createCashierServer({
    register:{auth,shift:input=>input.action==='status' ? db.view() : db.run(input)},
    run:()=>({state:'ready'}),
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{db.close();server.close();});
  const origin='http://127.0.0.1:'+server.address().port;
  async function send(payload,pin,approval,path='/shift'){
    const response=await fetch(origin+path,{method:'POST',headers:{
      origin,'content-type':'application/json','x-pos-demo':'cashier',
      ...(pin && {'x-cashier-pin':pin}),...(approval && {'x-manager-pin':approval}),
    },body:typeof payload==='string' ? payload : JSON.stringify(payload)});
    const body=await response.text();
    for (const code of [cashier,manager,south]) assert.ok(!body.includes('"'+code+'"'));
    return {code:response.status,data:JSON.parse(body)};
  }
  const status={action:'status'};
  for (const path of ['/register','/shift']) {
    assert.equal((await send(status,undefined,undefined,path)).code,403);
    assert.equal((await send(status,manager,undefined,path)).code,403);
    assert.equal((await send(status,cashier,undefined,path)).code,200);
  }
  const open={action:'open',opening:1000};
  const move={action:'in',amount:100,id:'move1',reason:'עודף'};
  assert.equal((await send(open,cashier)).code,200);
  for (const bad of [{...move,approverId:'manager-north'},{...move,branchId:'north'},
    {action:'sale',cashAgorot:999,cardAgorot:0,orderId:'order_fake'},
    '{"action":"X","action":"status"}'])
    assert.equal((await send(bad,cashier,manager)).code,400);
  for (const other of [undefined,cashier,south])
    assert.equal((await send(move,cashier,other)).code,403);
  assert.equal((await send(status,cashier)).data.report.expectedCash,1000);
  const receipt=await send(move,cashier,manager);
  assert.equal(receipt.data.report.expectedCash,1100);
  assert.deepEqual(await send(move,cashier,manager),receipt);
  assert.equal(receipt.data.audit.filter(e=>e.kind==='approve').length,1);
});
