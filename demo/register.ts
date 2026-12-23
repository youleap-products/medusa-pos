// Opt-in web mount of the real pilot register, isolated from the fixed training exercise.
import type {ExecArgs} from '@medusajs/framework/types';
import type {Client} from 'pg';
import {strict as assert} from 'node:assert';
import {readFile} from 'node:fs/promises';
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
  const {registerReport}=require(resolve('../demo/register-report.mjs'));
  const bundle=await readFile('.medusa/register.js');
  const server=createCashierServer({register:{bundle,parse:parseRegisterCart},run:(input:Action)=>withDemoLock(async db=>{
    const find=async ()=>(await db.query(`SELECT id,metadata->'pos_cart' AS cart FROM "order"
      WHERE metadata->>'pos_demo'=$1 AND deleted_at IS NULL`,[marker])).rows.map(({id,cart})=>{
      // Only persisted v1 orders without either tender field were all-cash.
      const legacy=cart && !Object.hasOwn(cart,'cashAgorot') && !Object.hasOwn(cart,'cardAgorot');
      return {id,cart:legacy ? {...cart,cashAgorot:cart.totalAgorot,cardAgorot:0} : cart};
    });
    const prior=await find();
    assert.ok(prior.length<=1);
    if (!prior.length) {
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
    console.log('REGISTER_X',JSON.stringify(registerReport(receipt)));
    return receipt;
  })});
  server.listen(8790,'127.0.0.1');
  await once(server,'listening');
  console.log('REGISTER_READY');
  await once(server,'close');
}
