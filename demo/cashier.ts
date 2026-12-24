// Standalone single-order training lane, never mounted on a merchant API.
import type { ExecArgs, MedusaContainer } from '@medusajs/framework/types';
import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { withDemoLock, counts, stock, checkTransactions } from './cycle';
import { ensureSale, cashierMarker } from './sale';
import { ensureReturn } from './return';
import { readCycle } from './reconcile';
import { parseTender, reconcileTender } from './tenders';

type Action = {action:'status'} |
  {action:'sell', customer:'0002', barcode:'729000100001', cashAgorot:number, cardAgorot:number} |
  {action:'return', orderId:string, reason:'החזרת פריט תקין', approved:true};

async function processAction(container: MedusaContainer, input: Action) {
  return withDemoLock(async db => {
    const find = async () => (await db.query(`
      SELECT id, metadata->'pos_split' AS split FROM "order"
      WHERE metadata->>'pos_demo'=$1 AND deleted_at IS NULL`, [cashierMarker])).rows;
    const existing = await find();
    assert.ok(existing.length<=1);
    const prior = existing[0];
    const initial = await counts(db,cashierMarker);
    assert.equal(initial.orders,existing.length);
    assert.ok(Object.values(initial).every(v=>v===0 || v===1));
    if (!prior) {
      assert.deepEqual(await stock(db),[[12,0],[12,0],[12,0]]);
      if (input.action==='status') return {state:'ready',stock:12};
      assert.equal(input.action,'sell');
    }
    if (input.action==='sell') {
      assert.equal(input.customer,'0002');
      assert.equal(input.barcode,'729000100001');
      assert.equal(initial.returns,0);
      assert.equal(initial.refunds,0);
      if (prior) assert.deepEqual(parseTender(input),parseTender(prior.split));
    } else if (input.action==='return') {
      assert.equal(input.approved,true);
      assert.equal(input.reason,'החזרת פריט תקין');
      assert.equal(input.orderId,prior.id);
    } else assert.equal(input.action,'status');

    const split = parseTender(prior ? prior.split : input);
    // A failed register verification leaves a draft. Offer an explicit retry only
    // if it is still untouched, with no payment session, reservation or delivery.
    if (input.action==='status' && !initial.payments && !initial.fulfillments) {
      const {rows} = await db.query(`
        SELECT id FROM "order" o WHERE id=$1 AND is_draft_order AND status='draft'
        AND NOT EXISTS (SELECT 1 FROM order_payment_collection p WHERE p.order_id=o.id AND p.deleted_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM order_fulfillment f WHERE f.order_id=o.id AND f.deleted_at IS NULL)`,[prior.id]);
      assert.equal(rows.length,1);
      assert.deepEqual(await stock(db),[[12,0],[12,0],[12,0]]);
      return {state:'draft',orderId:prior.id,stock:12,...split};
    }
    const sale = await ensureSale(container,prior?.id ?? null,split,input.action!=='sell');
    assert.deepEqual(await find(),[{id:sale.orderId,split}]);
    if (input.action==='return') {
      if (!initial.returns) {
        await checkTransactions(db,sale.orderId,sale.paymentId,false);
        assert.deepEqual(await stock(db),[[12,0],[11,0],[12,0]]);
      }
      await ensureReturn(container,sale,true);
    }
    const current = await readCycle(container,sale);
    const totals = reconcileTender(split,current.capturedAgorot,current.refundedAgorot);
    const returned = totals.netAgorot===0;
    const qty = returned ? 12 : 11;
    assert.equal(current.fulfilled,1);
    assert.equal(current.returned,Number(returned));
    assert.equal(current.stocked,qty);
    assert.equal(current.reserved,0);
    assert.deepEqual(await stock(db),[[12,0],[qty,0],[12,0]]);
    assert.deepEqual(await counts(db,cashierMarker),{orders:1,payments:1,captures:1,fulfillments:1,
      returns:Number(returned),refunds:Number(returned)});
    await checkTransactions(db,sale.orderId,sale.paymentId,returned);
    return {state:returned?'returned':'sold',stock:qty,orderId:sale.orderId,...split};
  });
}

export default async function cashier({container}: ExecArgs) {
  if (process.env.POS_DEMO_CASHIER!=='yes') throw Error('CASHIER_DEMO_DISABLED');
  const {createCashierServer} = require(resolve('../demo/cashier-server.mjs'));
  const {shiftSummary} = require(resolve('../demo/shift.mjs'));
  const server = createCashierServer({run:async (input:Action)=>{
    try {
      const result = await processAction(container,input);
      const summary = result.state==='draft' ? null : shiftSummary(result);
      if (summary) console.log('DEMO_SHIFT',JSON.stringify(summary));
      return {...result,summary};
    } catch (error) {
      console.warn('DEMO_ACTION_BLOCKED',input.action,error instanceof Error ? error.name : 'Error');
      throw error;
    }
  }});
  server.listen(8790,'127.0.0.1');
  await once(server,'listening');
  console.log('DEMO_CASHIER_READY');
  await once(server,'close');
}
