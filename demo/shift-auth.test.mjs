import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createShiftAuth} from './shift-auth.mjs';

function denied(fn) {
  assert.throws(fn,{name:'Error',message:'SHIFT_ACCESS_DENIED'});
}

test('north accepts only the designated operator for each role',()=>{
  const auth = createShiftAuth();
  const {cashier,manager,south} = auth.pins;
  assert.equal(new Set([cashier,manager,south]).size,3);
  for (const pin of [cashier,manager,south]) assert.match(pin,/^[0-9]{8}$/);
  denied(()=>auth.cashier(manager));
  denied(()=>auth.cashier(south));
  denied(()=>auth.manager(cashier));
  denied(()=>auth.manager(south));
  assert.equal(auth.cashier(cashier),'cashier-north');
  assert.equal(auth.manager(manager),'manager-north');
  assert.equal(JSON.stringify(auth),'{}');
  assert.ok(Object.isFrozen(auth) && Object.isFrozen(auth.pins));
});

test('authentication rejects malformed credentials without coercion or disclosing them',()=>{
  const auth = createShiftAuth();
  const pin = auth.pins.cashier;
  for (const invalid of [null,undefined,Number(pin),[pin],Buffer.from(pin),pin+' ',pin+'\n',pin.slice(1),
    '１２３４５６７８', {toString(){throw Error('must not coerce');}}]) {
    denied(()=>auth.cashier(invalid));
    assert.equal(auth.cashier(pin),'cashier-north');
  }
});

for (const role of ['cashier','manager']) {
  test(role+' cooldown is isolated, resets on success, and does not extend on blocked requests',()=>{
    let at=100;
    const auth = createShiftAuth({now:()=>at});
    const other = role==='cashier' ? 'manager' : 'cashier';
    const wrong = ()=>auth[role](auth.pins.south);
    const correct = ()=>auth[role](auth.pins[role]);
    for (let i=0;i<4;i++) denied(wrong);
    assert.equal(correct(),role+'-north');
    for (let i=0;i<5;i++) denied(wrong);
    denied(correct);
    assert.equal(auth[other](auth.pins[other]),other+'-north');
    at+=29_999;
    denied(correct);
    at++;
    assert.equal(correct(),role+'-north');
  });
}
