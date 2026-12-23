import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shiftSummary } from './shift.mjs';

const sold = {state:'sold',stock:11,orderId:'order_123',cashAgorot:40000,cardAgorot:60000};

test('no report for an untouched exercise',()=>{
  assert.equal(shiftSummary({state:'ready',stock:12}),null);
  assert.throws(()=>shiftSummary({...sold,state:'ready',stock:12}));
});

for (const cashAgorot of [0,40000,100000]) {
  test('X followed by a balanced Z after full original-tender refund, cash '+cashAgorot,()=>{
    const sale = {...sold,cashAgorot,cardAgorot:100000-cashAgorot};
    assert.deepEqual(shiftSummary(sale),{kind:'X',netAgorot:100000,expectedCashAgorot:cashAgorot});
    const after = {...sale,state:'returned',stock:12};
    const z = {kind:'Z',netAgorot:0,expectedCashAgorot:0};
    assert.deepEqual(shiftSummary(after),z);
    assert.deepEqual(shiftSummary(after),z);
  });
}

test('inconsistent stock, order or split cannot produce a report',()=>{
  for (const change of [{orderId:''},{orderId:'cust_123'},{stock:12},{state:'returned'},
      {state:'cancelled'},{cashAgorot:39999},{cardAgorot:'60000'}]) {
    assert.throws(()=>shiftSummary({...sold,...change}));
  }
  assert.throws(()=>shiftSummary(null));
});
