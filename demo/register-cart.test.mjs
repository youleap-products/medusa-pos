import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRegisterCart,validateRegisterPayment} from './register-cart.ts';

const ring = {id:'item-1',quantity:1,unitAgorot:100000};
const small = {id:'item-2',quantity:2,unitAgorot:14990};
const medium = {id:'item-3',quantity:1,unitAgorot:17990};
const cart = {customerId:'customer-2',lines:[medium,ring,small],totalAgorot:147970};
const payment = {provider_id:'pp_system_default',currency_code:'ils',capturedAgorot:147970,refundedAgorot:0};

test('canonical cart retains the selected customer and prices without mutating input',()=>{
  for (const n of [1,9,10,99,100]) {
    const customerId = 'customer-'+n;
    const parsed = parseRegisterCart({...cart,customerId});
    assert.deepEqual(parsed,{...cart,customerId,lines:[ring,small,medium]});
    assert.notEqual(parsed.lines[0],ring);
    assert.doesNotThrow(()=>validateRegisterPayment(parsed,[payment]));
  }
  assert.equal(cart.lines[0],medium);
});

test('only the exact synthetic customer, line and cart fields are accepted',()=>{
  for (const customerId of [null,1,'guest','customer-0','customer-02','customer-101','customer-1 '])
    assert.throws(()=>parseRegisterCart({...cart,customerId}));
  for (const item of [null,{},[],{...cart,action:'sell'},{...cart,lines:[]},{...cart,lines:Array(1)},
    {...cart,lines:[ring,ring],totalAgorot:200000},{...cart,lines:[ring,small,{...medium,stock:1}]}])
    assert.throws(()=>parseRegisterCart(item));
});

test('reject repricing, invalid quantities and wrong totals even if supplied math agrees',()=>{
  for (const change of [{id:'item-4'},{unitAgorot:99999},{unitAgorot:'100000'},
    ...[0,-1,3,1.5,'1',NaN,Infinity].map(quantity=>({quantity}))]) {
    const line = {...ring,...change};
    assert.throws(()=>parseRegisterCart({...cart,lines:[line],totalAgorot:line.quantity*line.unitAgorot}));
  }
  for (const totalAgorot of [0,'147970',147969,147971,147970.1])
    assert.throws(()=>parseRegisterCart({...cart,totalAgorot}));
});

test('only a single full ILS manual capture without any refunds can settle this sale',()=>{
  for (const rows of [null,[],payment,[payment,payment],[null],[{}],...[
    {extra:1},{provider_id:'other'},{currency_code:'usd'},{capturedAgorot:'147970'},
    {capturedAgorot:147969},{capturedAgorot:147971},{refundedAgorot:1},
    {refundedAgorot:147970},{refundedAgorot:'0'},{refundedAgorot:-1},
  ].map(change=>[{...payment,...change}])])
    assert.throws(()=>validateRegisterPayment(cart,rows));
});
