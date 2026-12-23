'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os'),{join}=require('node:path');
const {createEngine,canonicalDigest}=require('./engine.cjs');

const start=1_900_000_000_000;
function snapshot(overrides={}){
  return {tenantId:'demo-tenant',deviceId:'demo-register',branchId:'north',installationEpoch:'demo-installation',
    version:'v1',cursor:'c1',validUntil:start+86400000*30,policy:{cashEnabled:true,documentMode:'synthetic',validUntil:start+86400000*30},
    variants:[{id:'item-1',barcode:'729000100001',name:'טבעת דמו',unitAgorot:25000,quota:4},
      {id:'item-2',barcode:'729000100002',name:'עגיל דמו',unitAgorot:14990,quota:2}],
    grant:{operatorId:'cashier-demo',role:'cashier',grantId:'demo-grant',validUntil:start+86400000*30},...overrides};
}
// Engine contract only: disposable ordinary SQLite files. Encrypted adapter
// tests independently prove storage encryption and no plaintext fallback.
function openFixture(file){
  const native=new DatabaseSync(file);
  native.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1000; PRAGMA synchronous=FULL;');
  return {run:async(sql,args=[])=>native.prepare(sql).run(...args),
    get:async(sql,args=[])=>native.prepare(sql).get(...args),
    all:async(sql,args=[])=>native.prepare(sql).all(...args),
    exec:async sql=>native.exec(sql),close:async()=>native.close(),native};
}
function ack(e,changes={}){
  return {status:'synced',eventId:e.eventId,digest:e.digest,localSaleId:e.localSaleId,
    orderId:'order-'+e.localSaleId,tenderId:e.payload.tender.id,documentId:e.payload.document.id,
    stockMovements:e.payload.stockMovements,...changes};
}
async function context(t){
  const dir=mkdtempSync(join(tmpdir(),'hyp-local-engine-')),file=join(dir,'test.sqlite');
  let seq=0,clock=start,engine,db;
  const reopen=async()=>{
    if(engine)await engine.close();
    db=openFixture(file);
    engine=createEngine(db,{now:()=>clock,randomId:()=> 'test-'+(++seq)});
    await engine.init();return engine;
  };
  await reopen();
  t.after(async()=>{await engine.close();rmSync(dir,{recursive:true,force:true});});
  return {engine:()=>engine,db:()=>db,reopen,setTime:x=>clock=x,file};
}
async function ready(e,s=snapshot()){
  await e.provision(s);
  await e.unlock(s.grant.grantId);
  return e.openShift(1000);
}
const input=(cart,received=cart.totalAgorot)=>({cartId:cart.id,cartVersion:cart.version,cashAgorot:received});
const pay=async(e,cart,received=cart.totalAgorot)=>{
  const x=input(cart,received);await e.prepareCash(x);return e.commitCash(x);
};

test('offline 500 ILS sale, durable basket, restart, stable retry and one shift/stock/document effect',async t=>{
  const c=await context(t),e=c.engine();
  assert.equal((await e.state()).blockedReason,'NOT_PROVISIONED');
  await ready(e);
  await e.scan('729000100001');
  let s=await e.scan('729000100001');
  assert.equal(s.cart.totalAgorot,50000);
  s=await e.remove('item-1');assert.equal(s.cart.totalAgorot,25000);
  s=await e.scan('729000100001');
  const cart=s.cart;
  let recovered=await c.reopen();
  assert.equal((await recovered.state()).cart,null);
  s=await recovered.unlock('demo-grant');
  assert.deepEqual(s.cart,cart);
  const [one,two]=await Promise.all([pay(recovered,cart,51000),pay(recovered,cart,51000)]);
  assert.deepEqual(one.receipt,two.receipt);
  const sold=one.receipt;
  assert.equal(sold.totalAgorot,50000);
  assert.equal(sold.tender.changeAgorot,1000);
  assert.equal(sold.document.kind,'synthetic');
  assert.equal(one.state.shift.expectedCashAgorot,51000);
  assert.equal(one.state.cart.totalAgorot,0);
  assert.notEqual(one.state.cart.id,cart.id);
  assert.equal(one.state.catalog.find(v=>v.id==='item-1').quota,2);
  assert.equal(one.state.pendingCount,1);
  await assert.rejects(recovered.commitCash(input(cart,52000)),/SALE_REPLAY_CONFLICT/);
  recovered=await c.reopen();
  s=await recovered.unlock('demo-grant');
  assert.equal(s.shift.cashSalesAgorot,50000);
  let events=await recovered.pendingEvents();
  assert.equal(events.length,1);
  assert.equal(events[0].digest,canonicalDigest(events[0].payload));
  assert.equal(events[0].sequence,1);
  assert.equal(events[0].localSaleId,sold.localSaleId);
  assert.deepEqual(events[0].payload,sold);
  const closed=await recovered.closeShift(51000);
  assert.equal(closed.shift.varianceAgorot,0);
  assert.equal(closed.shift.pendingCount,1);
  assert.equal(closed.cart,null);
  assert.equal(closed.shift.closedAt,start);
  await assert.rejects(recovered.closeShift(51000),/NO_OPEN_SHIFT/);
  await recovered.openShift(0);
  s=await recovered.scan('729000100002');
  await pay(recovered,s.cart);
  events=await recovered.pendingEvents();
  assert.deepEqual(events.map(v=>v.sequence),[1,2]);
  for(const table of ['offline_sale','offline_shift_entry','offline_tender','offline_document','offline_stock_movement','offline_outbox']){
    assert.equal(c.db().native.prepare('SELECT count(*) AS n FROM '+table).get().n,2,table);
  }
});
test('prepared synthetic cash attempt survives restart, rejects edits and mismatched confirmation, preserves original sale identity',async t=>{
  const c=await context(t),e=c.engine();await ready(e);
  const {cart}=await e.scan('729000100001'),x=input(cart,26000);
  await assert.rejects(e.commitCash(x),/CASH_NOT_PREPARED/);
  const prepared=await e.prepareCash(x);
  const attempt=prepared.pendingCash;
  assert.equal(attempt.cashAgorot,26000);
  assert.equal(prepared.pendingCount,0);
  assert.equal(prepared.shift.cashSalesAgorot,0);
  const r=await c.reopen();
  assert.equal((await r.state()).pendingCash,null); // locked renderer exposes no basket
  const unlocked=await r.unlock('demo-grant');
  assert.deepEqual(unlocked.pendingCash,attempt);
  assert.equal(unlocked.blockedReason,'CASH_RECONCILIATION_REQUIRED');
  assert.deepEqual((await r.prepareCash(x)).pendingCash,attempt);
  await assert.rejects(r.prepareCash({...x,cashAgorot:27000}),/CASH_RECONCILIATION_REQUIRED/);
  await assert.rejects(r.commitCash({...x,cashAgorot:27000}),/CASH_RECONCILIATION_REQUIRED/);
  await assert.rejects(r.scan('729000100002'),/CASH_RECONCILIATION_REQUIRED/);
  await assert.rejects(r.remove('item-1'),/CASH_RECONCILIATION_REQUIRED/);
  await assert.rejects(r.closeShift(0),/CASH_RECONCILIATION_REQUIRED/);
  // An already prepared cash outcome may not be discarded by a later catalog update.
  await r.applySnapshot(snapshot({version:'v2',cursor:'c2',baseCursor:'c1',
    variants:[{id:'item-2',barcode:'729000100002',name:'עגיל דמו',unitAgorot:14990,quota:2}]}));
  const confirmed=await r.commitCash(x);
  assert.equal(confirmed.receipt.localSaleId,attempt.id);
  assert.equal(confirmed.receipt.totalAgorot,25000);
  assert.equal(confirmed.state.pendingCash,null);
  assert.deepEqual((await r.commitCash(x)).receipt,confirmed.receipt);
  assert.equal((await r.pendingEvents()).length,1);
});

test('refresh retains old basket amounts, rejects changed same-version pricing, overlay survives ack until coverage',async t=>{
  const c=await context(t),e=c.engine();await ready(e);
  await e.scan('729000100001');const old=(await e.scan('729000100001')).cart;
  const next=snapshot({version:'v2',cursor:'c2',baseCursor:'c1',variants:[{id:'item-1',barcode:'729000100001',name:'טבעת דמו',unitAgorot:27000,quota:4}]});
  await assert.rejects(e.applySnapshot({...next,version:'v1'}),/PRICE_VERSION_CONFLICT/);
  await e.applySnapshot(next);
  assert.equal((await e.state()).cart.totalAgorot,50000);
  await assert.rejects(e.scan('729000100001'),/SNAPSHOT_CHANGED/);
  const done=await pay(e,old);
  assert.equal(done.receipt.totalAgorot,50000);
  let s=await e.scan('729000100001');assert.equal(s.cart.totalAgorot,27000);
  await e.remove('item-1');
  const [event]=await e.pendingEvents();
  const mv=event.payload.stockMovements[0].id;
  const baseline={...next,cursor:'c3',baseCursor:'c2',variants:[{...next.variants[0],quota:2}],coveredMovementIds:[mv]};
  await assert.rejects(e.applySnapshot(baseline),/UNCONFIRMED_COVERAGE/);
  assert.equal(await e.syncCursor(),'c2');
  await assert.rejects(e.acknowledge(event.eventId,event.digest,ack(event,{documentId:'wrong'})),/ACK_EFFECT_MISMATCH/);
  await e.acknowledge(event.eventId,event.digest,ack(event));
  await e.acknowledge(event.eventId,event.digest,ack(event));
  await assert.rejects(e.acknowledge(event.eventId,event.digest,ack(event,{orderId:'different'})),/ACK_CONFLICT/);
  assert.equal((await e.state()).catalog[0].quota,2);
  assert.equal((await e.state()).pendingCount,0);
  s=await e.applySnapshot(baseline);
  assert.equal(s.catalog[0].quota,2);
  assert.equal((await e.applySnapshot(baseline)).catalog[0].quota,2);
  await assert.rejects(e.applySnapshot({...baseline,cursor:'c4',baseCursor:'c1'}),/STALE_SNAPSHOT/);
  await assert.rejects(e.applySnapshot({...baseline,cursor:'c4',baseCursor:'c3',deviceId:'other-device'}),/IDENTITY_MISMATCH/);
});
test('invalid, ambiguous, unavailable, expired or insufficient operations fail closed with no sale',async t=>{
  const c=await context(t),e=c.engine();
  await assert.rejects(e.provision(snapshot({variants:[{id:'bad',barcode:'1',name:'bad',unitAgorot:1.5,quota:1}]})),/INVALID_VARIANT/);
  const v=snapshot();v.variants.push({id:'same-barcode',barcode:v.variants[0].barcode,name:'אפשרות ב',unitAgorot:1,quota:1});
  await ready(e,v);
  await assert.rejects(e.scan('729000100001'),/AMBIGUOUS_BARCODE/);
  await assert.rejects(e.scan('unknown'),/BARCODE_NOT_FOUND/);
  let s=await e.scan('729000100001','same-barcode');
  await assert.rejects(e.scan('729000100001','same-barcode'),/QUOTA_EXCEEDED/);
  await assert.rejects(pay(e,s.cart,0),/INSUFFICIENT_CASH/);
  await assert.rejects(e.prepareCash({...s.cart,cashAgorot:1}),/INVALID_TENDER/);
  await assert.rejects(e.closeShift(0),/CART_NOT_EMPTY/);
  c.setTime(v.validUntil);
  await assert.rejects(pay(e,s.cart),/GRANT_EXPIRED/);
  c.setTime(start);
  // Even without an intervening view, the rejected expired attempt records
  // the clock high-water mark. Rolling back time cannot revive that policy.
  await assert.rejects(e.unlock('demo-grant'),/CLOCK_ROLLBACK/);
  assert.equal((await e.state()).pendingCount,0);
});
test('snapshot policy blocks synthetic receipt absent, preserves original cart and permits independent sale after quarantine',async t=>{
  const c=await context(t),e=c.engine();await ready(e);
  let s=await e.scan('729000100001');
  const first=await pay(e,s.cart);
  const [event]=await e.pendingEvents();
  await e.quarantine(event.eventId,event.digest,'INCOMPATIBLE_PAYLOAD');
  assert.equal((await e.state()).reviewCount,1);
  assert.equal((await e.pendingEvents()).length,0);
  await assert.rejects(e.acknowledge(event.eventId,event.digest,ack(event)),/REVIEW_REQUIRED/);
  s=await e.scan('729000100002');
  const done=await pay(e,s.cart);
  assert.notEqual(done.receipt.localSaleId,first.receipt.localSaleId);
  assert.equal((await e.pendingEvents())[0].sequence,2);
  await assert.rejects(e.applySnapshot(snapshot({version:'v2',cursor:'c2',baseCursor:'c1',policy:{cashEnabled:true,documentMode:'official',validUntil:start+100}})),/INVALID_SNAPSHOT/);
  await e.applySnapshot(snapshot({version:'v2',cursor:'c2',baseCursor:'c1',policy:{cashEnabled:false,documentMode:'synthetic',validUntil:start+100}}));
  await assert.rejects(e.scan('729000100001'),/CASH_DISABLED/);
});
test('five invalid unlock attempts persist cooldown across restart and expired grant cannot reopen',async t=>{
  const c=await context(t),e=c.engine();await e.provision(snapshot());
  for(let i=0;i<5;i++)await assert.rejects(e.unlock('wrong'),/UNLOCK_DENIED/);
  const reopened=await c.reopen();
  await assert.rejects(reopened.unlock('demo-grant'),/UNLOCK_RATE_LIMIT/);
  c.setTime(start+30001);
  assert.equal((await reopened.unlock('demo-grant')).unlocked,true);
});
test('injected disk error before local commit rolls back all records, no completed receipt',async t=>{
  const c=await context(t),e=c.engine();await ready(e);
  const s=await e.scan('729000100001');
  const db=c.db(),run=db.run;
  db.run=async(sql,args)=>{if(sql.startsWith('INSERT INTO offline_outbox'))throw Error('SYNTHETIC_DISK_FULL');return run(sql,args);};
  await assert.rejects(pay(e,s.cart),/SYNTHETIC_DISK_FULL/);
  db.run=run;
  const recovered=await c.reopen(),view=await recovered.unlock('demo-grant');
  assert.deepEqual(view.cart,s.cart);
  assert.equal(view.pendingCash.cartId,s.cart.id);
  assert.equal(view.latestReceipt,null);
  assert.equal(view.shift.expectedCashAgorot,1000);
  assert.equal(view.pendingCount,0);
  for(const table of ['offline_sale','offline_shift_entry','offline_tender','offline_document','offline_stock_movement','offline_outbox']){
    assert.equal(c.db().native.prepare('SELECT count(*) AS n FROM '+table).get().n,0,table);
  }
  assert.equal((await pay(recovered,s.cart)).receipt.totalAgorot,25000);
  assert.equal((await recovered.pendingEvents())[0].sequence,1);
});


test('snapshot cannot switch operator while a shift, basket or prepared cash remains active',async t=>{
  const c=await context(t),e=c.engine();await ready(e);
  const updated=snapshot({version:'v2',cursor:'c2',baseCursor:'c1',grant:{
    operatorId:'cashier-demo-2',role:'cashier',grantId:'demo-grant-2',validUntil:start+86400000*30}});
  await assert.rejects(e.applySnapshot(updated),/OPERATOR_CONFLICT/);
  const s=await e.scan('729000100001');
  await assert.rejects(e.applySnapshot(updated),/OPERATOR_CONFLICT/);
  const x=input(s.cart);
  const prepared=await e.prepareCash(x);
  await assert.rejects(e.applySnapshot(updated),/OPERATOR_CONFLICT/);
  assert.equal(await e.syncCursor(),'c1');
  assert.deepEqual((await e.state()).pendingCash,prepared.pendingCash);
  const receipt=await e.commitCash(x);
  assert.equal(receipt.receipt.operatorId,'cashier-demo');
  await e.closeShift(26000);
  assert.equal((await e.applySnapshot(updated)).unlocked,false);
  const unlocked=await e.unlock('demo-grant-2');
  assert.equal(unlocked.shift,null);
  assert.equal(unlocked.cart,null);
  assert.equal(unlocked.latestReceipt,null);
  assert.equal((await e.openShift(0)).shift.expectedCashAgorot,0);
});

test('a second local sale cannot acknowledge using a remote order already linked to the first, including after restart',async t=>{
  const c=await context(t),e=c.engine();await ready(e);
  let s=await e.scan('729000100001');
  await pay(e,s.cart);
  s=await e.scan('729000100002');
  await pay(e,s.cart);
  const [first,second]=await e.pendingEvents();
  const firstAck=ack(first,{orderId:'remote-order-one'});
  await e.acknowledge(first.eventId,first.digest,firstAck);
  const r=await c.reopen();
  await r.unlock('demo-grant');
  assert.deepEqual(await r.acknowledge(first.eventId,first.digest,firstAck),{status:'synced'});
  await assert.rejects(r.acknowledge(second.eventId,second.digest,ack(second,{orderId:firstAck.orderId})),/ACK_ORDER_CONFLICT/);
  assert.equal((await r.state()).pendingCount,1);
  assert.deepEqual(await r.pendingEvents(),[second]);
  await r.acknowledge(second.eventId,second.digest,ack(second,{orderId:'remote-order-two'}));
  assert.equal((await r.state()).pendingCount,0);
});
