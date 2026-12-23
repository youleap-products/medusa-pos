import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerReport } from './register-report.mjs';
import { createPilotShift } from '../utils/shifts/pilotShift.ts';

const receipt = {
  state:'sold', orderId:'order_demo2', customerId:'customer-2',
  lines:[{id:'item-1',quantity:1,unitAgorot:100000},{id:'item-2',quantity:2,unitAgorot:14990}],
  totalAgorot:129980,cashAgorot:40000,cardAgorot:89980,
};

test('X counts a multi-line receipt once and returns only the reconciled preview on each read',()=>{
  const expected = {kind:'X',netAgorot:129980,expectedCashAgorot:40000,cardAgorot:89980};
  assert.deepEqual(registerReport(receipt),expected);
  assert.deepEqual(registerReport({...receipt,operatorId:'other',expectedCashAgorot:0}),expected);
});

test('only a completed sale with a balanced split is included in the preview',()=>{
  for (const edit of [{state:'draft'},{state:'pending'},{cardAgorot:89979},{cashAgorot:undefined},{state:'returned'},{orderId:'other'},{totalAgorot:129981},
    {lines:[receipt.lines[0],receipt.lines[0]],totalAgorot:200000}])
    assert.throws(()=>registerReport({...receipt,...edit}));
});

test('only the cash tender enters the drawer, including cash-only and card-only sales',()=>{
  for (const cashAgorot of [0,1,receipt.totalAgorot]) {
    const cardAgorot = receipt.totalAgorot - cashAgorot;
    assert.deepEqual(registerReport({...receipt,cashAgorot,cardAgorot}),
      {kind:'X',netAgorot:receipt.totalAgorot,expectedCashAgorot:cashAgorot,cardAgorot});
  }
});

test('local manager permissions bind a refund to its original split and reconcile X with one Z',()=>{
  const shift = createPilotShift({
    branchId:'north',registerId:'demo-north',operatorId:'cashier-demo',
    approvers:[
      {branchId:'north',role:'cashier',id:'cashier-demo'},
      {branchId:'south',role:'manager',id:'south-manager',canRefundCard:true},
      {branchId:'north',role:'manager',id:'north-cash-only'},
      {branchId:'north',role:'manager',id:'north-manager',canRefundCard:true},
    ],
  });
  shift.open(0);
  shift.sale(receipt.orderId,receipt.cashAgorot,receipt.cardAgorot);
  shift.sale(receipt.orderId,receipt.cashAgorot,receipt.cardAgorot);
  const request = {kind:'refund',id:'test-refund',saleId:receipt.orderId,cash:receipt.cashAgorot,card:receipt.cardAgorot};
  for (const actor of ['cashier-demo','south-manager','north-cash-only'])
    assert.throws(()=>shift.approve(actor,request,'demo'));
  assert.throws(()=>shift.refund(request,{approverId:'north-manager',reason:'demo'}));
  const x = shift.x();
  assert.equal(x.transactionCount,1);
  assert.equal(x.expectedCash,receipt.cashAgorot);
  assert.equal(x.cardSales,receipt.cardAgorot);
  assert.equal(x.netSales,receipt.totalAgorot);
  assert.throws(()=>shift.sale(receipt.orderId,receipt.cashAgorot+1,receipt.cardAgorot-1));
  assert.equal(shift.audit().some(e=>e.kind==='approve'),false);
  const approve = r=>shift.approve('north-manager',r,'demo');
  const changed = approve(request);
  assert.throws(()=>shift.refund({...request,cash:39999,card:89981},changed));
  assert.throws(()=>shift.refund(request,changed));
  const excessCard = {...request,cash:39999,card:89981};
  assert.throws(()=>shift.refund(excessCard,approve(excessCard)));
  const partial = {...request,id:'first',cash:10000,card:4990};
  const grant = approve(partial);
  shift.refund(partial,grant);
  assert.throws(()=>shift.refund(partial,grant));
  assert.throws(()=>approve(partial));
  const after = shift.x();
  assert.equal(after.expectedCash,30000);
  assert.equal(after.netSales,receipt.totalAgorot-14990);
  assert.equal(after.cardRefunds,4990);
  assert.throws(()=>shift.refund(request,approve(request)));
  const remainder = {...request,cash:30000,card:84990};
  shift.refund(remainder,approve(remainder));
  const z = shift.close(0);
  assert.equal(z.kind,'Z');
  assert.equal(z.cashRefunds,x.cashSales);
  assert.equal(z.cardRefunds,x.cardSales);
  assert.equal(z.netSales,0);
  assert.equal(z.expectedCash,0);
  assert.equal(z.variance,0);
  assert.equal(shift.close(0),z);
  assert.throws(()=>shift.close(1));
  assert.equal(shift.audit().filter(e=>e.kind==='Z').length,1);
  assert.deepEqual(shift.audit().filter(e=>e.kind==='refund').map(e=>[e.saleId,e.approverId,e.amount]),[
    [receipt.orderId,'north-manager',14990],[receipt.orderId,'north-manager',114990],
  ]);
});
