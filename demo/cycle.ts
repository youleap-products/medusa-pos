// Execute only on the isolated, seeded store. Writes are through Medusa workflows.
// SQL is limited to the cross-process lock and independent checks on recorded rows.
import type { ExecArgs } from '@medusajs/framework/types';
import { Client } from 'pg';
import { strict as assert } from 'node:assert';
import { ensureSale } from './sale';
import { ensureReturn } from './return';
import { readCycle } from './reconcile';

const marker = 'you-pos-cycle-v1-north';

export async function stock(db: Client) {
  const {rows} = await db.query(`
    SELECT s.name, l.stocked_quantity::text AS qty, l.reserved_quantity::text AS held
    FROM inventory_level l JOIN inventory_item i ON i.id=l.inventory_item_id
    JOIN stock_location s ON s.id=l.location_id
    WHERE i.sku='DEMO-0001' AND i.deleted_at IS NULL AND l.deleted_at IS NULL
    AND s.deleted_at IS NULL ORDER BY s.name`);
  assert.deepEqual(rows.map(r=>r.name),['central','north','south'].map(b=>'You POS HYP Demo '+b));
  return rows.map(r=>[Number(r.qty),Number(r.held)]);
}

export async function counts(db: Client, marker: string) {
  const {rows} = await db.query(`
    WITH target AS (SELECT id FROM "order" WHERE metadata->>'pos_demo'=$1 AND deleted_at IS NULL),
    payments AS (SELECT p.id FROM payment p JOIN order_payment_collection l ON l.payment_collection_id=p.payment_collection_id
      JOIN target t ON t.id=l.order_id WHERE p.deleted_at IS NULL AND l.deleted_at IS NULL)
    SELECT (SELECT count(*) FROM target)::int AS orders,
      (SELECT count(*) FROM payments)::int AS payments,
      (SELECT count(*) FROM capture c JOIN payments p ON p.id=c.payment_id WHERE c.deleted_at IS NULL)::int AS captures,
      (SELECT count(*) FROM order_fulfillment f JOIN target t ON t.id=f.order_id WHERE f.deleted_at IS NULL)::int AS fulfillments,
      (SELECT count(*) FROM "return" r JOIN target t ON t.id=r.order_id WHERE r.deleted_at IS NULL)::int AS returns,
      (SELECT count(*) FROM refund r JOIN payments p ON p.id=r.payment_id WHERE r.deleted_at IS NULL)::int AS refunds`,[marker]);
  return rows[0];
}

export async function checkTransactions(db: Client, orderId: string, paymentId: string, refunded: boolean) {
  const {rows} = await db.query(`
    SELECT reference, currency_code, amount::text AS value,
      CASE WHEN reference='capture' THEN EXISTS(
        SELECT 1 FROM capture c WHERE c.id=t.reference_id AND c.payment_id=$2 AND c.amount=t.amount AND c.deleted_at IS NULL)
      WHEN reference='refund' THEN EXISTS(
        SELECT 1 FROM refund r WHERE r.id=t.reference_id AND r.payment_id=$2 AND r.amount=-t.amount
          AND r.status='succeeded' AND r.deleted_at IS NULL) ELSE false END AS linked
    FROM order_transaction t WHERE t.order_id=$1 AND t.deleted_at IS NULL ORDER BY reference`,[orderId,paymentId]);
  assert.deepEqual(rows.map(r=>[r.reference,r.currency_code,Number(r.value),r.linked]),
    refunded ? [['capture','ils',1000,true],['refund','ils',-1000,true]] : [['capture','ils',1000,true]]);
}

export async function withDemoLock<T>(run: (db: Client) => Promise<T>) {
  if (process.env.POS_DEMO_CYCLE!=='yes' || process.env.POS_DEMO_SEED!=='yes' ||
      process.env.NODE_ENV==='production') throw Error('DEMO_CYCLE_DISABLED');
  const url = new URL(process.env.DATABASE_URL || 'about:blank');
  if (url.protocol!=='postgres:' || url.hostname!=='127.0.0.1' || url.username!=='posdemo' ||
      url.pathname!=='/posdemo' || !url.password || url.search || url.hash) throw Error('LOCAL_DEMO_DB_ONLY');
  const db = new Client({connectionString:url.href,connectionTimeoutMillis:5000});
  await db.connect();
  try {
    const lock = await db.query('SELECT pg_try_advisory_lock(hashtext($1)) AS acquired',[marker]);
    if (!lock.rows[0].acquired) throw Error('DEMO_CYCLE_BUSY');
    const providers = await db.query('SELECT id FROM payment_provider UNION ALL SELECT id FROM fulfillment_provider ORDER BY id');
    assert.deepEqual(providers.rows.map(r=>r.id),['manual_manual','pp_system_default']);
    const stores = await db.query('SELECT name FROM store WHERE deleted_at IS NULL');
    assert.deepEqual(stores.rows,[{name:'You POS HYP Demo'}]);
    return await run(db);
  } finally { await db.end(); }
}

export default async function cycle({container}: ExecArgs) {
  await withDemoLock(async db => {
    const initial = await counts(db,marker);
    const baseline = [[12,0],[12,0],[12,0]];
    const soldStock = [[12,0],[11,0],[12,0]];
    const sold = {orders:1,payments:1,captures:1,fulfillments:1,returns:0,refunds:0};
    const closed = {...sold,returns:1,refunds:1};
    const before = await stock(db);
    assert.ok(Object.values(initial).every(v=>v===0 || v===1),'duplicate cycle data');
    if (!initial.orders || initial.refunds) assert.deepEqual(before,baseline);
    const existing = await db.query(`SELECT id FROM "order" WHERE metadata->>'pos_demo'=$1 AND deleted_at IS NULL`,[marker]);
    assert.equal(existing.rows.length,initial.orders);
    const sale = await ensureSale(container,existing.rows[0]?.id ?? null);
    if (!initial.returns) {
      assert.deepEqual(await counts(db,marker),sold);
      assert.deepEqual(await stock(db),soldStock);
      await checkTransactions(db,sale.orderId,sale.paymentId,false);
      const current = await readCycle(container,sale);
      assert.deepEqual(current,{stocked:11,reserved:0,capturedAgorot:100000,refundedAgorot:0,fulfilled:1,returned:0});
      console.log('DEMO_SALE', JSON.stringify(current));
      assert.equal((await ensureSale(container,sale.orderId)).orderId,sale.orderId);
      assert.deepEqual(await counts(db,marker),sold);
      assert.deepEqual(await stock(db),soldStock);
    }
    const receipt = await ensureReturn(container,sale);
    assert.ok(receipt.returnId);
    assert.equal((await ensureReturn(container,sale)).returnId,receipt.returnId);
    assert.deepEqual(await counts(db,marker),closed);
    assert.deepEqual(await stock(db),baseline);
    await checkTransactions(db,sale.orderId,sale.paymentId,true);
    const after = await readCycle(container,sale);
    assert.deepEqual(after,{stocked:12,reserved:0,capturedAgorot:100000,refundedAgorot:100000,fulfilled:1,returned:1});
    console.log('DEMO_BALANCED',JSON.stringify({...after,...closed,repeat:!!initial.refunds}));
  });
}
