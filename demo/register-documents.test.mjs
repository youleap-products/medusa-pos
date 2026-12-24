import test from 'node:test';
import assert from 'node:assert/strict';
import {createShiftLedger} from './shift-ledger.mjs';
import {registerDocuments} from './register-documents.mjs';

const orderId='order_north_1';
const cart={customerId:'customer-3',lines:[
  {id:'item-2',quantity:2,unitAgorot:14990},
  {id:'item-3',quantity:1,unitAgorot:17990},
],cashAgorot:10000,cardAgorot:37970,totalAgorot:47970};
const first={id:'one',itemId:'item-2',quantity:1,condition:'good',cashAgorot:4000,cardAgorot:10990};
const damaged={...first,id:'two',condition:'damaged',cashAgorot:6000,cardAgorot:8990};
const last={...first,id:'three',itemId:'item-3',cashAgorot:0,cardAgorot:17990};
const sale={orderId,cart,completed:[first,damaged],canceled:false,paid:true};

function fixture(t,order) {
  const ledger=createShiftLedger(':memory:');
  t.after(()=>ledger.close());
  ledger.run({action:'open',opening:5000});
  const approval={approverId:'manager-north',reason:'demo'};
  ledger.run({action:'in',id:'add',amount:600,...approval});
  ledger.run({action:'out',id:'take',amount:200,...approval});
  if (!order.canceled) {
    ledger.run({action:'sale',orderId,cashAgorot:cart.cashAgorot,cardAgorot:cart.cardAgorot});
    for (const {id,cashAgorot,cardAgorot} of order.completed)
      ledger.run({action:'refund',id,orderId,cashAgorot,cardAgorot,...approval});
  }
  return ledger;
}

test('X and Z preserve document IDs and separate drawer cash, sales and condition-specific partial returns',t=>{
  const ledger=fixture(t,sale);
  const x=registerDocuments({...sale,report:ledger.run({action:'X'}).report});
  assert.equal(x.closed,false);
  assert.equal(x.netAgorot,17990);
  assert.equal(x.netCashAgorot,0);
  assert.equal(x.netCardAgorot,17990);
  assert.equal(x.expectedCashAgorot,5400);
  assert.deepEqual(x.documents.map(d=>[d.kind,d.totalAgorot,d.condition]),[
    ['sale',47970,undefined],['refund',14990,'good'],['refund',14990,'damaged'],
  ]);
  assert.equal(new Set(x.documents.map(d=>d.id)).size,3);
  assert.ok(x.documents.every(d=>d.synthetic && d.orderId===orderId && !('customerId' in d)));
  const report=ledger.run({action:'Z',counted:5399,reason:'variance'}).report;
  const z=registerDocuments({...sale,report});
  assert.deepEqual(z,{...x,closed:true});
  assert.deepEqual(registerDocuments({...sale,report}),z);
});

test('full return preserves one sale and all refund documents at zero net',t=>{
  const full={...sale,completed:[first,damaged,last]};
  const ledger=fixture(t,full);
  const result=registerDocuments({...full,report:ledger.run({action:'Z',counted:5400}).report});
  assert.equal(result.documents.length,4);
  assert.equal(result.netAgorot,0);
  assert.equal(result.expectedCashAgorot,5400);
});

test('cancellation distinguishes an unpaid order from a captured reversal without recording shift activity',t=>{
  const cancel={...sale,completed:[],canceled:true};
  const report=fixture(t,cancel).run({action:'Z',counted:5400}).report;
  for (const paid of [false,true]) {
    const result=registerDocuments({...cancel,paid,report});
    assert.equal(result.documents.length,1);
    const [doc]=result.documents;
    assert.equal(doc.kind,'cancel');
    assert.equal(doc.synthetic,true);
    assert.equal(doc.stage,paid?'after-capture':'before-capture');
    assert.equal(doc.totalAgorot,paid?47970:0);
    assert.equal(doc.cashAgorot,paid?10000:0);
    assert.equal(doc.cardAgorot,paid?37970:0);
    assert.equal(result.netAgorot,0);
    assert.equal(result.expectedCashAgorot,5400);
  }
  assert.throws(()=>registerDocuments({...cancel,completed:[first],report}));
});

test('reconciliation refuses a wrong split even with matching net, damaged histories or a mismatched close',t=>{
  const report=fixture(t,sale).run({action:'Z',counted:5399,reason:'variance'}).report;
  for (const change of [{branchId:'south'},{registerId:'other'},{transactionCount:2},
    {cashSales:9999,cardSales:37971},{cashRefunds:9999,cardRefunds:19981},{cashCollections:1},
    {cashIn:601},{cashOut:201},{cashOut:-1},{opening:NaN},{expectedCash:5401},
    {reason:' '},{variance:0},{counted:5400},{netSales:17991},{kind:'X'}])
    assert.throws(()=>registerDocuments({...sale,report:{...report,...change}}),/REGISTER_DOCUMENT_MISMATCH/);
  for (const change of [{paid:false},{paid:'true'},{orderId:'other'},{completed:[first,first]},
    {completed:[first,damaged,last]},{completed:[first,{...damaged,quantity:2}]},
    {cart:{...cart,totalAgorot:47971}}])
    assert.throws(()=>registerDocuments({...sale,...change,report}));
});
