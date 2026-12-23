import test from 'node:test';
import assert from 'node:assert/strict';
import {parseRegisterCart,validateRegisterPayment} from './register-cart.ts';

const ring = {id:'item-1',quantity:1,unitAgorot:100000};
const small = {id:'item-2',quantity:2,unitAgorot:14990};
const medium = {id:'item-3',quantity:1,unitAgorot:17990};
const cart = {customerId:'customer-2',lines:[medium,ring,small],totalAgorot:147970,cashAgorot:45001,cardAgorot:102969};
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
    const totalAgorot = line.quantity*line.unitAgorot;
    assert.throws(()=>parseRegisterCart({...cart,lines:[line],totalAgorot,cashAgorot:totalAgorot,cardAgorot:0}),
      /INVALID_REGISTER_(LINE|PRICE)/);
  }
  for (const totalAgorot of [0,'147970',147969,147971,147970.1])
    assert.throws(()=>parseRegisterCart({...cart,totalAgorot}));
});

test('each dynamic allocation reconciles to one manual capture, including cash or card only',()=>{
  for (const cashAgorot of [0,1,14989,14990]) {
    const split = {customerId:'customer-1',lines:[{...small,quantity:1}],totalAgorot:14990,
      cashAgorot,cardAgorot:14990-cashAgorot};
    assert.deepEqual(parseRegisterCart(split),split);
    assert.doesNotThrow(()=>validateRegisterPayment(split,[{...payment,capturedAgorot:14990}]));
  }
});

test('missing, unbalanced or malformed allocations never settle even with a full capture',()=>{
  const {customerId,lines,totalAgorot} = cart;
  for (const split of [{},{cashAgorot:totalAgorot},{cardAgorot:totalAgorot},
    ...[[-1,147971],[147971,-1],[1,147970],[0,147969],[1.5,147968.5],['0',147970],
      [147970,'0'],[null,147970],[NaN,0],[Infinity,-Infinity]].map(([cashAgorot,cardAgorot])=>({cashAgorot,cardAgorot}))]) {
    const invalid = {customerId,lines,totalAgorot,...split};
    assert.throws(()=>parseRegisterCart(invalid));
    assert.throws(()=>validateRegisterPayment(invalid,[payment]));
  }
});

test('only a single full ILS manual capture without any refunds can settle this sale',()=>{
  for (const rows of [null,[],payment,[payment,payment],[null],[{}],...[
    {extra:1},{provider_id:'other'},{currency_code:'usd'},{capturedAgorot:'147970'},
    {capturedAgorot:147969},{capturedAgorot:147971},{refundedAgorot:1},
    {refundedAgorot:147970},{refundedAgorot:'0'},{refundedAgorot:-1},
  ].map(change=>[{...payment,...change}])])
    assert.throws(()=>validateRegisterPayment(cart,rows));
});
