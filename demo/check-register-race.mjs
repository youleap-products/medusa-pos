// Requires two independent register processes for one north fixture on a fresh local database.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseRegisterCart} from './register-cart.ts';

if (process.env.POS_DEMO_REGISTER !== 'yes' || process.env.NODE_ENV === 'production')
  throw Error('LOCAL_DEMO_ONLY');

const origins=['http://127.0.0.1:8790','http://127.0.0.1:8791'];
const pins=await Promise.all(origins.map(async origin=>{
  const file=new URL('../store/.medusa/shift-'+new URL(origin).port+'.json',import.meta.url);
  let cashier;
  try { ({cashier}=JSON.parse(await readFile(file,'utf8'))); }
  catch { throw Error('LOCAL_SHIFT_FIXTURE_REQUIRED'); }
  if (typeof cashier!=='string' || !/^\d{8}$/.test(cashier)) throw Error('LOCAL_SHIFT_FIXTURE_REQUIRED');
  return cashier;
}));
const status={action:'status'};
const requests=[10000,10001].map(cashAgorot=>({action:'sell',...parseRegisterCart({
  customerId:'customer-3',lines:[
    {id:'item-2',quantity:2,unitAgorot:14990},
    {id:'item-3',quantity:1,unitAgorot:17990},
  ],
  totalAgorot:47970,cashAgorot,cardAgorot:47970-cashAgorot,
})}));

async function post(index,body,path='/register') {
  const origin=origins[index];
  const response=await fetch(origin+path,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(60000),
    headers:{'content-type':'application/json',origin,'x-pos-demo':'cashier','x-cashier-pin':pins[index]},
    body:JSON.stringify(body),
  });
  assert.match(response.headers.get('content-type') ?? '',/^application\/json/);
  return {code:response.status,data:await response.json()};
}

async function shift(index,body) {
  const result=await post(index,body,'/shift');
  assert.equal(result.code,200);
  return result.data;
}
const opening=5000;
for (const i of [0,1]) assert.equal((await shift(i,status)).state,'new');
const opened=await shift(0,{action:'open',opening});
assert.equal(opened.state,'open');
assert.ok(opened.report.shiftId);
const peer=await shift(1,status);
assert.equal(peer.state,'open');
assert.equal(peer.report.shiftId,opened.report.shiftId);
assert.equal(peer.report.expectedCash,opening);
assert.equal(peer.report.transactionCount,0);

for (const i of [0,1]) assert.deepEqual(await post(i,status),{code:200,data:{state:'ready'}});
const results=await Promise.all([post(0,requests[0]),post(1,requests[1])]);
assert.deepEqual(results.map(r=>r.code).sort(),[200,409]);
const winner=results.findIndex(r=>r.code===200);
const loser=1-winner;
const receipt=results[winner];
const {action,...cart}=requests[winner];
assert.match(receipt.data.orderId,/^order_[a-zA-Z0-9_-]+$/);
assert.deepEqual(receipt.data,{state:'sold',orderId:receipt.data.orderId,...cart});
assert.ok(['BUSY','REGISTER_CART_CONFLICT'].includes(results[loser].data.error));
for (const i of [0,1]) {
  assert.deepEqual(await post(i,status),receipt);
  assert.deepEqual(await post(i,requests[loser]),{code:409,data:{error:'REGISTER_CART_CONFLICT'}});
  assert.deepEqual(await post(i,requests[winner]),receipt);
}
const snapshot=await shift(winner,{action:'X'});
for (const view of [snapshot,await shift(loser,status)]) {
  const {report,audit}=view;
  assert.equal(view.state,'open');
  assert.equal(report.kind,'X');
  assert.equal(report.shiftId,opened.report.shiftId);
  assert.equal(report.id,snapshot.report.id);
  assert.equal(report.transactionCount,1);
  assert.equal(report.cashSales,cart.cashAgorot);
  assert.equal(report.cardSales,cart.cardAgorot);
  assert.equal(report.expectedCash,opening+cart.cashAgorot);
  assert.deepEqual(audit.filter(e=>e.kind==='sale').map(e=>e.id),[receipt.data.orderId]);
}
console.log('PASS two register processes, one saved split, one capture, one delivery and one shared shift sale',results[loser].data.error);
