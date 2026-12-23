import test from 'node:test';
import assert from 'node:assert/strict';
import { validateRefund } from './register-refund.mjs';

const bracelet = {id:'item-2',quantity:2,unitAgorot:14990};
const necklace = {id:'item-3',quantity:1,unitAgorot:17990};
const cart = {cashAgorot:10000,cardAgorot:37970,lines:[bracelet,necklace]};
const first = {id:'A_1',itemId:'item-2',quantity:1,condition:'good',cashAgorot:4000,cardAgorot:10990};
const damaged = {...first,id:'B-2',condition:'damaged',cashAgorot:6000,cardAgorot:8990};
const last = {...first,id:'C',itemId:'item-3',cashAgorot:0,cardAgorot:17990};

test('partial and remaining units reconcile to both original tenders and replay after the final refund',()=>{
  const saved = [];
  const original = structuredClone(cart);
  for (const request of [first,damaged,last]) {
    const result = validateRefund(cart,saved,request);
    assert.deepEqual(result,{replay:false,request});
    assert.notEqual(result.request,request);
    saved.push(result.request);
  }
  for (const request of saved) {
    const reverse = Object.fromEntries(Object.entries(request).reverse());
    assert.deepEqual(validateRefund(cart,saved,reverse),{replay:true,request});
  }
  assert.deepEqual(cart,original);
  assert.deepEqual(saved,[first,damaged,last]);
});

test('full quantity works in one request including all-card or all-cash sales',()=>{
  for (const cashAgorot of [0,1,10000,29980]) {
    const cardAgorot = 29980-cashAgorot;
    const sale = {customerId:'customer-3',lines:[bracelet],cashAgorot,cardAgorot,totalAgorot:29980};
    const request = {...first,quantity:2,cashAgorot,cardAgorot};
    assert.deepEqual(validateRefund(sale,[],request),{replay:false,request});
    assert.throws(()=>validateRefund(sale,[],{...request,cardAgorot:cardAgorot+1,cashAgorot:cashAgorot-1}));
  }
});

test('changing condition, quantity, SKU or allocation on an existing ID is a conflict',()=>{
  for (const change of [{condition:'damaged'},{quantity:2},{itemId:'item-3'},
    {cashAgorot:3999,cardAgorot:10991}])
    assert.throws(()=>validateRefund(cart,[first],{...first,...change}),/REFUND_CONFLICT/);
});

test('new IDs cannot over-return stock, exceed a tender by one agora, or change the price',()=>{
  const extra = {...first,id:'next',cashAgorot:0,cardAgorot:14990};
  assert.throws(()=>validateRefund(cart,[first,damaged],extra),/REFUND_LIMIT/);
  assert.throws(()=>validateRefund(cart,[first],{...damaged,cashAgorot:6001,cardAgorot:8989}),/REFUND_LIMIT/);
  assert.throws(()=>validateRefund(cart,[last,extra],{...damaged,cashAgorot:9999,cardAgorot:4991}),/REFUND_LIMIT/);
  for (const delta of [-1,1])
    assert.throws(()=>validateRefund(cart,[],{...first,cardAgorot:first.cardAgorot+delta}),/INVALID_REFUND_REQUEST/);
});

test('malformed requests fail before any settlement',()=>{
  const invalid = [null,{},[],{...first,unitAgorot:1},{...first,approved:true}];
  for (const [key,values] of Object.entries({
    id:['','x'.repeat(65),'abc!','a b',42],itemId:['item-1',null],quantity:[0,-1,1.5,'1',NaN,Infinity],
    condition:['GOOD','lost',false],cashAgorot:['4000',-1,4000.1,null],cardAgorot:[Number.MAX_SAFE_INTEGER+1,NaN],
  })) for (const value of values) invalid.push({...first,[key]:value});
  for (const input of invalid) assert.throws(()=>validateRefund(cart,[],input));
});

test('inconsistent sources or histories fail closed even when the requested ID is already present',()=>{
  for (const source of [null,{}, {...cart,totalAgorot:1},{...cart,cashAgorot:10001},
    {...cart,lines:[bracelet,bracelet]}, {...cart,lines:[{...bracelet,unitAgorot:14990.1},necklace]},
    {cashAgorot:0,cardAgorot:0,lines:[]}])
    assert.throws(()=>validateRefund(source,[],first),/INVALID_REFUND_CART/);
  for (const history of [null,{},[first,null],[first,first],[first,{...damaged,id:first.id}],
    [first,{...damaged,quantity:2}],[first,damaged,{...first,id:'excess'}]])
    assert.throws(()=>validateRefund(cart,history,first),/INVALID_REFUND_HISTORY/);
});
