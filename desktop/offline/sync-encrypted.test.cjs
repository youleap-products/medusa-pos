'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {createSyncWorker,validEnvelope}=require('./sync.cjs');
const {scope,ORDER_TIME,openReceiver,expectedOne}=require('./sync-fixture.cjs');

// Actual local engine + native encrypted database; the receiver is still a
// synthetic fixture, not a real Medusa endpoint or supplier.
test('encrypted local sale for 500 survives lost import reply and restart; reconcile original before covered snapshot; next basket uses 270',async t=>{
  const {randomBytes}=require('node:crypto');
  const {createEngine}=require('./engine.cjs');
  const {openEncryptedDb}=require('./db.cjs');
  const dir=mkdtempSync(join(tmpdir(),'hyp-encrypted-sync-fixture-'));
  const key=randomBytes(32);
  const localFile=join(dir,'local.sqlite');
  const receiverPath=join(dir,'receiver.sqlite');
  let engine,receiver;
  let clock=ORDER_TIME+1000;
  async function openLocal(create=false) {
    engine=createEngine(await openEncryptedDb(localFile,key,{create}),{now:()=>clock});
    await engine.init();
    return engine;
  }
  async function closeLocal() {if(engine){await engine.close();engine=null;}}
  function closeReceiver() {if(receiver){receiver.close();receiver=null;}}
  t.after(async()=>{
    try {await closeLocal();closeReceiver();} finally {key.fill(0);rmSync(dir,{recursive:true,force:true});}
  });
  const snapshot={
    ...scope,version:'catalog-v1',cursor:'cursor-1',validUntil:clock+1000000,
    policy:{cashEnabled:true,documentMode:'synthetic',validUntil:clock+1000000},
    grant:{operatorId:'demo-cashier',role:'cashier',grantId:'demo-grant',validUntil:clock+1000000},
    variants:[{id:'demo-variant-1',barcode:'12345',name:'Synthetic item',unitAgorot:25000,quota:10}],
  };
  await openLocal(true);
  await engine.provision(snapshot);
  await engine.unlock('demo-grant');
  await engine.openShift(0);
  await engine.scan('12345');
  await engine.scan('12345');
  const initial=await engine.state();
  assert.equal(initial.cart.totalAgorot,50000);
  const input={cartId:initial.cart.id,cartVersion:initial.cart.version,cashAgorot:50000};
  const prepared=await engine.prepareCash(input);
  assert.ok(prepared.pendingCash);
  const saved=await engine.commitCash(input);
  assert.equal(saved.receipt.totalAgorot,50000);
  const event=(await engine.pendingEvents(25))[0];
  assert.ok(validEnvelope(event));
  assert.equal(event.payload.totalAgorot,50000);
  assert.equal((await engine.state()).pendingCount,1);
  // Same cart/version cannot create a different sale on replay.
  assert.equal((await engine.commitCash(input)).receipt.localSaleId,saved.receipt.localSaleId);
  await closeLocal();

  clock+=1000;
  await openLocal();
  const afterRestart=await engine.unlock('demo-grant');
  assert.equal(afterRestart.shift.cashSalesAgorot,50000);
  assert.equal(afterRestart.pendingCount,1);
  assert.deepEqual(await engine.pendingEvents(25),[event]);
  assert.equal(afterRestart.latestReceipt.totalAgorot,50000);
  const snapshot2={
    ...snapshot,version:'catalog-v2',cursor:'cursor-2',
    variants:[{...snapshot.variants[0],unitAgorot:27000}],
  };
  receiver=openReceiver(receiverPath);
  let attempts=[];
  let pulls=0;
  const first=createSyncWorker({engine,now:()=>clock,random:()=>1,transport:{
    pull:async(cursor)=>{
      pulls++;
      assert.equal(cursor,'cursor-1');
      return {status:'snapshot',snapshot:snapshot2};
    },
    upload:async e=>{
      attempts.push(e);
      receiver.receive(e);
      throw Error('SYNTHETIC_RESPONSE_LOST_AFTER_RECEIVER_COMMIT');
    }
  }});
  first.setOnline(false);
  await first.runOnce();
  assert.equal(attempts.length,0);
  first.setOnline(true);
  assert.equal((await first.runOnce()).phase,'waiting_retry');
  assert.deepEqual(attempts,[event]);
  assert.deepEqual(receiver.totals(),expectedOne);
  assert.equal((await engine.state()).pendingCount,1);
  assert.equal((await engine.state()).latestReceipt.totalAgorot,50000);
  assert.equal(pulls,0); // failed upload did not attempt to apply server coverage
  assert.equal(await engine.syncCursor(),'cursor-1');
  await first.stop();
  await closeLocal();closeReceiver();

  clock+=1000;
  await openLocal();
  await engine.unlock('demo-grant');
  receiver=openReceiver(receiverPath);
  // Server already committed this event before the lost ACK. Its baseline
  // now includes the movements. A pull-first restart cannot apply it, because
  // the local outbox is still pending: reproduce that guard explicitly.
  const covered={...snapshot2,baseCursor:'cursor-1',variants:[{...snapshot2.variants[0],quota:8}],
    coveredMovementIds:event.payload.stockMovements.map(m=>m.id)};
  await assert.rejects(engine.applySnapshot(covered,'cursor-1'),/UNCONFIRMED_COVERAGE/);
  assert.equal(await engine.syncCursor(),'cursor-1');
  assert.equal((await engine.state()).pendingCount,1);
  const order=[];
  const resumed=createSyncWorker({engine,now:()=>clock,transport:{
    pull:async cursor=>{
      order.push('pull');
      assert.equal(cursor,'cursor-1');
      assert.equal((await engine.state()).pendingCount,0);
      return {status:'snapshot',snapshot:covered};
    },
    upload:async e=>{order.push('upload');attempts.push(e);return receiver.receive(e);}
  }});
  assert.equal((await resumed.runOnce()).pendingCount,0);
  const state=await engine.state();
  assert.equal(state.pendingCount,0);
  assert.equal(state.latestReceipt.totalAgorot,50000);
  assert.equal(state.shift.cashSalesAgorot,50000);
  assert.deepEqual(attempts,[event,event]);
  assert.deepEqual(order,['upload','pull']);
  assert.deepEqual(receiver.totals(),expectedOne);
  assert.equal(await engine.syncCursor(),'cursor-2');
  assert.equal(state.catalog[0].quota,8);
  const next=await engine.scan('12345');
  assert.equal(next.cart.totalAgorot,27000);
  assert.equal(next.cart.lines[0].unitAgorot,27000);
  // Repeated delivery of the same snapshot must not subtract the stock
  // already accounted for by the new baseline from our local quota again.
  const updated=await engine.applySnapshot(covered);
  assert.equal(updated.catalog[0].quota,8);
  assert.equal(updated.cart.totalAgorot,27000);
  await resumed.stop();
});
