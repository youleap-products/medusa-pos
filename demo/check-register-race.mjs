// Requires two independent register processes for one north fixture on a fresh local database.
import assert from 'node:assert/strict';
import {parseRegisterCart} from './register-cart.ts';

if (process.env.POS_DEMO_REGISTER !== 'yes' || process.env.NODE_ENV === 'production')
  throw Error('LOCAL_DEMO_ONLY');

const origins=['http://127.0.0.1:8790','http://127.0.0.1:8791'];
const status={action:'status'};
const requests=[10000,10001].map(cashAgorot=>({action:'sell',...parseRegisterCart({
  customerId:'customer-3',lines:[
    {id:'item-2',quantity:2,unitAgorot:14990},
    {id:'item-3',quantity:1,unitAgorot:17990},
  ],
  totalAgorot:47970,cashAgorot,cardAgorot:47970-cashAgorot,
})}));

async function post(index,body) {
  const origin=origins[index];
  const response=await fetch(origin+'/register',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(60000),
    headers:{'content-type':'application/json',origin,'x-pos-demo':'cashier'},
    body:JSON.stringify(body),
  });
  assert.match(response.headers.get('content-type') ?? '',/^application\/json/);
  return {code:response.status,data:await response.json()};
}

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
console.log('PASS two register processes, one saved split, one capture and one delivery', results[loser].data.error);
