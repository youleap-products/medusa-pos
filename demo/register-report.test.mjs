import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerReport } from './register-report.mjs';
import { createPilotShift } from '../utils/shifts/pilotShift.ts';

const receipt = {
  state:'sold', orderId:'order_demo2', customerId:'customer-2',
  lines:[{id:'item-1',quantity:1,unitAgorot:100000},{id:'item-2',quantity:2,unitAgorot:14990}],
  totalAgorot:129980,
};

test('X counts a multi-line receipt once and returns only the reconciled preview on each read',()=>{
  const expected = {kind:'X',netAgorot:129980,expectedCashAgorot:129980};
  assert.deepEqual(registerReport(receipt),expected);
  assert.deepEqual(registerReport({...receipt,operatorId:'other',expectedCashAgorot:0}),expected);
});

test('a draft, invalid order identity or changed amount never counts as a cash sale',()=>{
  for (const edit of [{state:'draft'},{state:'returned'},{orderId:'other'},{totalAgorot:129981},
    {lines:[receipt.lines[0],receipt.lines[0]],totalAgorot:200000}])
    assert.throws(()=>registerReport({...receipt,...edit}));
});

test('cashier cannot self-approve or forge a refund and a distinct local manager can approve it once',()=>{
  const shift = createPilotShift({
    branchId:'north',registerId:'demo-north',operatorId:'cashier-demo',
    approvers:[
      {branchId:'north',role:'cashier',id:'cashier-demo'},
      {branchId:'south',role:'manager',id:'south-manager'},
      {branchId:'north',role:'manager',id:'north-manager'},
    ],
  });
  shift.open(0);
  shift.sale(receipt.orderId,receipt.totalAgorot,0);
  shift.sale(receipt.orderId,receipt.totalAgorot,0);
  const request = {kind:'refund',id:'test-refund',saleId:receipt.orderId,cash:receipt.totalAgorot,card:0};
  for (const actor of ['cashier-demo','south-manager'])
    assert.throws(()=>shift.approve(actor,request,'demo'));
  assert.throws(()=>shift.refund(request,{approverId:'north-manager',reason:'demo'}));
  const x = shift.x();
  assert.equal(x.transactionCount,1);
  assert.equal(x.expectedCash,129980);
  assert.equal(shift.audit().some(e=>e.kind==='approve'),false);
  const grant = shift.approve('north-manager',request,'demo');
  shift.refund(request,grant);
  assert.throws(()=>shift.refund(request,grant));
  assert.equal(shift.x().expectedCash,0);
  assert.equal(shift.audit().filter(e=>e.kind==='refund').length,1);
});
