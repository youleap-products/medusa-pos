// Opt-in web mount of the real pilot register, isolated from the fixed training exercise.
import type {ExecArgs} from '@medusajs/framework/types';
import type {Client} from 'pg';
import {strict as assert} from 'node:assert';
import {readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {once} from 'node:events';
import {withDemoLock,counts} from './cycle';
import {parseRegisterCart,validateRegisterPayment} from './register-cart';
import {submitRegisterSale} from './register-sale';

const marker = 'you-pos-register-v1-north';
type Cart = ReturnType<typeof parseRegisterCart>;
type Action = {action:'status'} | ({action:'sell'} & Cart);

// Use the seed's exact quantities as a check on all locations, including unsold lines.
async function checkLevels(db:Client, cart?:Cart, reserved=false) {
  const {rows} = await db.query(`
    SELECT i.sku,s.name,l.stocked_quantity,l.reserved_quantity
    FROM inventory_level l JOIN inventory_item i ON i.id=l.inventory_item_id
    JOIN stock_location s ON s.id=l.location_id
    WHERE i.sku IN ('DEMO-0001','DEMO-0002','DEMO-0003') AND i.deleted_at IS NULL
      AND s.deleted_at IS NULL AND l.deleted_at IS NULL`);
  assert.equal(rows.length,9);
  for (const [index,branch] of ['north','central','south'].entries()) {
    for (const n of [1,2,3]) {
      const record=rows.find(r=>r.sku==='DEMO-000'+n && r.name==='You POS HYP Demo '+branch);
      const units=cart?.lines.find(l=>l.id==='item-'+n)?.quantity ?? 0;
      const start=n===1 ? 12 : 2+n+index;
      assert.equal(Number(record.stocked_quantity),start-(index===0 && !reserved ? units : 0));
      assert.equal(Number(record.reserved_quantity),index===0 && reserved ? units : 0);
    }
  }
}

type Phase = 'reserved' | 'captured' | 'fulfilled';
async function reconcile(db:Client, orderId:string, cart:Cart, phase:Phase) {
  const paid=phase==='reserved' ? 0 : 1;
  const fulfilled=phase==='fulfilled';
  assert.deepEqual(await counts(db,marker),{
    orders:1,payments:paid,captures:paid,fulfillments:fulfilled ? 1 : 0,returns:0,refunds:0,
  });
  await checkLevels(db,cart,!fulfilled);
  if (!paid) {
    // A payment session or transaction without a capture needs manual review.
    const {rows}=await db.query(`
      SELECT 1 FROM order_transaction WHERE order_id=$1 AND deleted_at IS NULL
      UNION ALL
      SELECT 1 FROM payment_session s JOIN order_payment_collection l
        ON s.payment_collection_id=l.payment_collection_id
      WHERE l.order_id=$1 AND l.deleted_at IS NULL AND s.deleted_at IS NULL`,[orderId]);
    assert.equal(rows.length,0);
    return;
  }
  const {rows} = await db.query(`
    SELECT p.provider_id,p.currency_code,c.amount * 100 AS captured
    FROM payment p JOIN order_payment_collection l ON l.payment_collection_id=p.payment_collection_id
    JOIN capture c ON c.payment_id=p.id AND c.deleted_at IS NULL
    JOIN order_transaction t ON t.order_id=l.order_id AND t.reference='capture' AND t.reference_id=c.id
      AND t.amount=c.amount AND t.currency_code=p.currency_code AND t.deleted_at IS NULL
    WHERE l.order_id=$1 AND l.deleted_at IS NULL AND p.deleted_at IS NULL AND p.canceled_at IS NULL
      AND (SELECT count(*) FROM order_transaction WHERE order_id=$1 AND deleted_at IS NULL)=1`,[orderId]);
  // The counts assertion above also requires zero refund rows for this order.
  validateRegisterPayment(cart,rows.map(({captured,...p})=>({...p,capturedAgorot:Number(captured),refundedAgorot:0})));
}

export default async function register({container}:ExecArgs) {
  if (process.env.POS_DEMO_REGISTER!=='yes') throw Error('REGISTER_DEMO_DISABLED');
  const {createCashierServer}=require(resolve('../demo/cashier-server.mjs'));
  const {createShiftLedger}=require(resolve('../demo/shift-ledger.mjs'));
  const {createShiftAuth}=require(resolve('../demo/shift-auth.mjs'));
  const auth=createShiftAuth();
  const fixture=process.env.POS_DEMO_SHIFT_FIXTURE || 'north';
  assert.match(fixture,/^[A-Za-z0-9_-]{1,60}$/);
  const ledger=createShiftLedger('.medusa/shift-'+fixture+'.sqlite');
  const {registerReport}=require(resolve('../demo/register-report.mjs'));
  const bundle=await readFile('.medusa/register.js');
  async function checkout(db:Client,input:Action) {
    const shift=ledger.view();
    if (shift.state==='new' || (input.action==='sell' && shift.state!=='open')) throw Error('SHIFT_CONFLICT');
    const find=async ()=>(await db.query(`SELECT id,metadata->'pos_cart' AS cart FROM "order"
      WHERE metadata->>'pos_demo'=$1 AND deleted_at IS NULL`,[marker])).rows.map(({id,cart})=>{
      // Only persisted v1 orders without either tender field were all-cash.
      const legacy=cart && !Object.hasOwn(cart,'cashAgorot') && !Object.hasOwn(cart,'cardAgorot');
      return {id,cart:legacy ? {...cart,cashAgorot:cart.totalAgorot,cardAgorot:0} : cart};
    });
    const prior=await find();
    assert.ok(prior.length<=1);
    if (!prior.length) {
      assert.equal(shift.report.transactionCount,0);
      await checkLevels(db);
      if (input.action==='status') return {state:'ready'};
    }
    const {action,...payload}=input;
    const cart=parseRegisterCart(action==='status' ? prior[0].cart : payload);
    if (prior.length && !isDeepStrictEqual(cart,prior[0].cart)) {
      throw Error('REGISTER_CART_CONFLICT');
    }
    const {orderId,state}=await submitRegisterSale(container,prior[0]?.id ?? null,cart,action==='status',
      (id,phase)=>reconcile(db,id,cart,phase));
    assert.deepEqual(await find(),[{id:orderId,cart}]);
    if (state==='pending') {
      assert.equal(action,'status');
      return {state,orderId,...cart};
    }
    if (state==='draft') {
      assert.equal(action,'status');
      assert.deepEqual(await counts(db,marker),{orders:1,payments:0,captures:0,fulfillments:0,returns:0,refunds:0});
      await checkLevels(db);
      return {state,orderId,...cart};
    }
    await reconcile(db,orderId,cart,'fulfilled');
    const receipt={state:'sold',orderId,...cart};
    const summary=registerReport(receipt);
    // Repair the small gap between a completed Medusa sale and journaling its split.
    // Replaying the same order is idempotent even after Z. Never submit another capture.
    const saved=ledger.run({action:'sale',orderId,cashAgorot:cart.cashAgorot,cardAgorot:cart.cardAgorot});
    assert.equal(saved.report.transactionCount,1);
    assert.equal(saved.report.cashSales,summary.expectedCashAgorot);
    assert.equal(saved.report.cardSales,summary.cardAgorot);
    console.log('REGISTER_X',JSON.stringify(summary));
    return receipt;
  }

  type ShiftInput = {action:'status'|'open'|'in'|'out'|'X'|'Z'};
  const shift=(input:ShiftInput)=>withDemoLock(async db=>{
    const current=ledger.view();
    if (input.action==='status') return current;
    if (input.action==='X' || input.action==='Z') {
      // Both paths hold the same PostgreSQL advisory lock. Never close over an
      // unfinished draft or a payment awaiting delivery or reconciliation.
      const snapshot=await checkout(db,{action:'status'});
      if (snapshot.state!=='sold' && snapshot.state!=='ready') throw Error('SHIFT_CONFLICT');
    }
    try { return ledger.run(input); }
    catch { throw Error('SHIFT_CONFLICT'); }
  });
  const server=createCashierServer({
    register:{bundle,parse:parseRegisterCart,auth,shift},
    run:(input:Action)=>withDemoLock(db=>checkout(db,input)),
  });
  server.listen(8790,'127.0.0.1');
  await once(server,'listening');
  const port=server.address().port;
  const file='.medusa/shift-'+port+'.json';
  const temp=file+'.'+process.pid+'.tmp';
  await writeFile(temp,JSON.stringify(auth.pins),{flag:'wx',mode:0o600});
  await rename(temp,file);
  console.log('REGISTER_READY');
  await once(server,'close');
  ledger.close();
  await unlink(file).catch(()=>{});
}
