// Run after check-register.py (without --close-shift) with both local north processes live.
import {readFile} from 'node:fs/promises';
import {isDeepStrictEqual as same} from 'node:util';

function check(ok,code) {
  if (!ok) throw Error(code);
}

check(process.env.POS_DEMO_REGISTER==='yes' && process.env.NODE_ENV!=='production','LOCAL_DEMO_ONLY');
const origins=['http://127.0.0.1:8790','http://127.0.0.1:8791'];
const pins=await Promise.all(origins.map(async origin=>{
  const file=new URL('../store/.medusa/shift-'+new URL(origin).port+'.json',import.meta.url);
  try {
    const {cashier,manager}=JSON.parse(await readFile(file,'utf8'));
    if ([cashier,manager].every(v=>typeof v==='string' && /^\d{8}$/.test(v)) && cashier!==manager)
      return {cashier,manager};
  } catch { /* Keep local fixture contents and paths out of failures. */ }
  throw Error('LOCAL_SHIFT_FIXTURE_REQUIRED');
}));

async function post(i,path,body) {
  const origin=origins[i];
  const headers={origin,'content-type':'application/json','x-pos-demo':'cashier','x-cashier-pin':pins[i].cashier};
  if (body.action==='return') headers['x-manager-pin']=pins[i].manager;
  try {
    const response=await fetch(origin+path,{
      method:'POST',headers,body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(60000),
    });
    check(response.headers.get('x-pos-station')==='demo-north-'+(8790+i),'WRONG_STATION');
    check(response.headers.get('content-type')?.startsWith('application/json'),'INVALID_RESPONSE');
    return {code:response.status,data:await response.json()};
  } catch { throw Error('LOCAL_DEMO_REQUEST_FAILED'); }
}

async function read(i,path,body={action:'status'}) {
  const {code,data}=await post(i,path,body);
  check(code===200,'LOCAL_DEMO_READ_FAILED');
  return data;
}

// The second station has independent authentication and cannot reuse the first session.
const foreign=await fetch(origins[1]+'/shift',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
  headers:{origin:origins[1],'content-type':'application/json','x-pos-demo':'cashier','x-cashier-pin':pins[0].cashier},
  body:JSON.stringify({action:'status'}),
});
check(foreign.status===403,'STATION_PIN_ACCEPTED_BY_PEER');
const sale=await read(0,'/register');
const {orderId}=sale;
check(/^order_[a-zA-Z0-9_-]{1,128}$/.test(orderId) && same(sale,{
  state:'sold',orderId,customerId:'customer-3',totalAgorot:47970,cashAgorot:10000,cardAgorot:37970,
  lines:[{id:'item-2',quantity:2,unitAgorot:14990},{id:'item-3',quantity:1,unitAgorot:17990}],
}),'WRONG_SALE_FIXTURE');
check(same(await read(1,'/register'),sale),'REGISTERS_DISAGREE');
const history=i=>read(i,'/returns',{action:'status',orderId});
for (const i of [0,1]) {
  const shift=await read(i,'/shift');
  check(shift.state==='open' && shift.report.expectedCash===15000 && shift.report.transactionCount===1,
    'WRONG_SHIFT_FIXTURE');
  check(same(await history(i),{completed:[],pending:null}),'FRESH_RETURN_FIXTURE_REQUIRED');
}

const requests=origins.map((_,i)=>({
  id:'refund-race-'+i,itemId:'item-3',quantity:1,condition:'good',cashAgorot:0,cardAgorot:17990,
}));
const refund=(i,request)=>post(i,'/returns',{action:'return',orderId,request});
const results=await Promise.all(requests.map((request,i)=>refund(i,request)));
const winner=results.findIndex(r=>r.code===200);
check(winner!==-1,'NO_REFUND_SETTLED');
const peer=1-winner;
check(results[peer].code===409 && ['BUSY','REFUND_CONFLICT'].includes(results[peer].data.error),
  'COMPETING_REFUND_NOT_BLOCKED');
const saved={completed:[requests[winner]],pending:null};
check(same(results[winner].data,saved),'WRONG_REFUND_SETTLED');
for (const i of [0,1]) check(same(await history(i),saved),'REFUND_HISTORY_DISAGREES');
check(same(await refund(peer,requests[winner]),results[winner]),'PEER_REPLAY_FAILED');
for (const i of [0,1]) {
  check(same(await refund(i,requests[peer]),{code:409,data:{error:'REFUND_CONFLICT'}}),'OVER_REFUND_ALLOWED');
  check(same(await history(i),saved),'REFUND_HISTORY_CHANGED');
}

const closed=await post(peer,'/shift',{action:'Z',counted:15000,reason:''});
check(closed.code===200 && closed.data.state==='closed','SHIFT_NOT_CLOSED');
const {report,audit}=closed.data;
check(report.kind==='Z' && report.expectedCash===15000 && report.counted===15000 && report.variance===0 &&
  report.transactionCount===1 && report.cashRefunds===0 && report.cardRefunds===17990 && report.netSales===29980,
  'UNBALANCED_Z');
const refunds=audit.filter(e=>e.kind==='refund');
check(refunds.length===1 && refunds[0].id==='refund/'+requests[winner].id && refunds[0].saleId===orderId &&
  refunds[0].approverId==='manager-north' && refunds[0].amount===17990,'INVALID_REFUND_AUDIT');
check(same(audit.filter(e=>e.kind==='sale').map(e=>e.id),[orderId]) && audit.filter(e=>e.kind==='Z').length===1,
  'DUPLICATE_SALE_OR_CLOSE');
check(same(await read(winner,'/shift'),closed.data),'PEER_CLOSURE_DISAGREES');
const docs=await read(peer,'/documents');
check(docs.closed && docs.documents.length===2 && docs.netAgorot===29980 &&
  docs.documents[1].requestId===requests[winner].id && same(docs,await read(winner,'/documents')),
  'PEER_DOCUMENT_MISMATCH');
console.log('PASS two refund processes, one settlement, peer replay and balanced Z');
