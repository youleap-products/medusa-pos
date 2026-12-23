'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createSyncWorker,digestOf}=require('./sync.cjs');
const {scope,ORDER_TIME,makeEvent,fakeEngine,openReceiver,receiverFile,expectedOne}=require('./sync-fixture.cjs');

test('outbound lost reply after durable receipt: worker and receiver reopen and reuse exactly one order and effects',async t=>{
  const file=receiverFile(t);
  const event=makeEvent();
  const engine=fakeEngine([event]);
  let receiver=openReceiver(file);
  let firstReply;
  const attempted=[];
  const first=createSyncWorker({engine,transport:{upload:async envelope=>{
    attempted.push(envelope);
    firstReply=receiver.receive(envelope);
    // Drop response AFTER COMMIT. Cashier did not authorize another charge.
    throw Error('SYNTHETIC_LOST_REPLY');
  }},now:()=>ORDER_TIME,random:()=>1});
  const waiting=await first.runOnce();
  assert.equal(waiting.phase,'waiting_retry');
  assert.equal(waiting.retryAt,ORDER_TIME+1000);
  assert.equal(engine.pending.size,1);
  assert.deepEqual(receiver.totals(),expectedOne);
  await first.stop();
  receiver.close();

  receiver=openReceiver(file);
  t.after(()=>receiver.close());
  const restarted=createSyncWorker({engine,transport:{upload:async envelope=>{
    attempted.push(envelope);
    return receiver.receive(envelope);
  }},now:()=>ORDER_TIME+1000});
  const status=await restarted.runOnce();
  assert.equal(status.pendingCount,0);
  assert.equal(engine.pending.size,0);
  assert.deepEqual(engine.acks,[firstReply]);
  assert.deepEqual(attempted,[event,event]);
  assert.deepEqual(receiver.totals(),expectedOne);
  assert.deepEqual(receiver.receive(event),firstReply);

  const changed={...event,payload:{...event.payload,snapshotVersion:2}};
  changed.digest=digestOf(changed.payload);
  assert.equal(receiver.receive(changed).reasonCode,'DIGEST_CONFLICT');
  const alias={...event,eventId:'demo-event-alias',sequence:2};
  assert.equal(receiver.receive(alias).reasonCode,'SALE_CONFLICT');
  const reusedSequence={...makeEvent(3),sequence:1};
  assert.equal(receiver.receive(reusedSequence).reasonCode,'SEQUENCE_CONFLICT');
  assert.equal(receiver.receive({...event,sequence:3}).reasonCode,'SEQUENCE_CONFLICT');
  assert.equal(receiver.receive({...event,occurredAt:event.occurredAt+1}).reasonCode,'SEQUENCE_CONFLICT');
  const wrongScope={...event,deviceId:'wrong-device'};
  assert.throws(()=>receiver.receive(wrongScope),/AUTH_REQUIRED/);
  // The same event ID from a *different authenticated device* on the same
  // tenant is a conflict as well, not a replay of the first device's receipt.
  for (const changedScope of [{deviceId:'other-device'},{branchId:'other-branch'},{installationEpoch:'other-installation'}]) {
    const authority={...scope,...changedScope};
    const alternate=openReceiver(file,authority);
    try {
      assert.equal(alternate.receive({...event,...authority}).reasonCode,'EVENT_SCOPE_CONFLICT');
    } finally {alternate.close();}
  }
  assert.deepEqual(receiver.receive(event),firstReply);
  assert.deepEqual({...receiver.totals(),observed:[1]},expectedOne);
  assert.deepEqual(receiver.totals().observed,[1,2]);
});

test('independent incompatible sale is quarantined while later sale and sequence gap stay observable',async t=>{
  const receiver=openReceiver(receiverFile(t));t.after(()=>receiver.close());
  const invalid=makeEvent(1,'demo-variant-1',{totalAgorot:1});
  const valid=makeEvent(3);
  const engine=fakeEngine([invalid,valid]);
  const worker=createSyncWorker({engine,transport:{upload:async event=>receiver.receive(event)}});
  const status=await worker.runOnce();
  assert.equal(status.pendingCount,0);
  assert.equal(status.quarantinedThisRun,1);
  assert.deepEqual(engine.quarantines,[{eventId:invalid.eventId,reasonCode:'INVALID_SYNTHETIC_SALE'}]);
  assert.equal(engine.acks.length,1);
  assert.equal(engine.acks[0].localSaleId,valid.localSaleId);
  assert.deepEqual(receiver.totals(),{...expectedOne,observed:[1,3]});
  assert.equal(receiver.receive(invalid).reasonCode,'INVALID_SYNTHETIC_SALE');
});

test('wrong correlation, pending receiver result and unexpected errors keep the original event pending',async()=>{
  let clock=ORDER_TIME;
  const event=makeEvent();
  const engine=fakeEngine([event]);
  const attempts=[];
  const responses=[
    {status:'synced',eventId:'different-id',digest:event.digest,localSaleId:event.localSaleId},
    {status:'pending',eventId:event.eventId,digest:event.digest,localSaleId:event.localSaleId},
    {status:'synced',eventId:event.eventId,digest:event.digest,localSaleId:event.localSaleId,orderId:'demo-order'},
  ];
  const worker=createSyncWorker({engine,transport:{upload:async e=>{attempts.push(e);return responses.shift();}},
    now:()=>clock,random:()=>1});
  let state=await worker.runOnce();
  assert.equal(engine.pending.size,1);
  assert.equal(state.phase,'waiting_retry');
  assert.equal(state.retryAt,ORDER_TIME+1000);
  await worker.runOnce();assert.equal(attempts.length,1);
  clock=state.retryAt;
  state=await worker.runOnce();
  assert.equal(engine.pending.size,1);
  assert.equal(state.retryAt,clock+2000);
  clock=state.retryAt;
  await worker.runOnce();
  assert.equal(engine.pending.size,0);
  assert.deepEqual(attempts,[event,event,event]);
});

test('authorization pause survives reconnect until explicit renewal; offline makes no dispatch',async()=>{
  const event=makeEvent();
  const engine=fakeEngine([event]);
  let calls=0;
  const worker=createSyncWorker({engine,transport:{upload:async e=>{
    calls++;
    if (calls===1) throw Object.assign(Error('private body omitted'),{status:401});
    return {eventId:e.eventId,digest:e.digest,localSaleId:e.localSaleId,status:'synced'};
  }}});
  worker.setOnline(false);
  await worker.runOnce();assert.equal(calls,0);
  worker.setOnline(true);
  assert.equal((await worker.runOnce()).authorizationPaused,true);
  assert.equal(calls,1);
  worker.setOnline(false);worker.setOnline(true);
  await worker.runOnce();assert.equal(calls,1);
  worker.resumeAuthorization();
  await worker.runOnce();
  assert.equal(calls,2);assert.equal(engine.pending.size,0);
});

test('pending sale is reconciled before expired cursor refresh; invalid refresh retains the old cursor',async()=>{
  const event=makeEvent();
  const engine=fakeEngine([event],'expired');
  const calls=[];
  const worker=createSyncWorker({engine,transport:{
    pull:async(cursor,{full})=>{
      calls.push([cursor,full]);
      return cursor===null?{status:'snapshot',snapshot:{cursor:'fresh',version:2}}:{status:'cursor_expired'};
    },
    upload:async e=>{
      assert.equal(await engine.syncCursor(),'expired');
      assert.deepEqual(e,event);
      calls.push(['upload']);
      return {...{eventId:e.eventId,digest:e.digest,localSaleId:e.localSaleId},status:'synced'};
    },
  }});
  assert.equal((await worker.runOnce()).pendingCount,0);
  assert.deepEqual(calls,[['upload'],['expired',false],[null,true]]);
  assert.deepEqual(engine.snapshots,[{cursor:'fresh',version:2}]);

  const incomplete=fakeEngine([event],'old');
  let uploads=0;
  const invalid=createSyncWorker({engine:incomplete,transport:{
    pull:async cursor=>cursor===null?{status:'unchanged'}:{status:'cursor_expired'},
    upload:async e=>{uploads++;return {status:'synced',eventId:e.eventId,digest:e.digest,localSaleId:e.localSaleId};},
  }});
  assert.equal((await invalid.runOnce()).phase,'waiting_retry');
  assert.equal(uploads,1);assert.equal(incomplete.pending.size,0);
  assert.equal(await incomplete.syncCursor(),'old');
  assert.deepEqual(incomplete.snapshots,[]);
});

test('timeout/abort retain identity, collapse concurrent runs, and use bounded exponential backoff',async()=>{
  const event=makeEvent();
  const engine=fakeEngine([event]);
  let calls=0,clock=ORDER_TIME;
  const worker=createSyncWorker({engine,transport:{upload:async(_, {signal})=>{
    calls++;
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));
  }},timeoutMs:5,now:()=>clock,random:()=>1,backoffMs:10000});
  const a=worker.runOnce(),b=worker.runOnce();
  assert.equal(a,b);
  let state=await a;
  assert.equal(state.lastError,'SYNC_TIMEOUT');
  assert.equal(calls,1);assert.equal(engine.pending.size,1);
  const delays=[10000];
  for(let i=0;i<5;i++){
    clock=state.retryAt;state=await worker.runOnce();delays.push(state.retryAt-clock);
  }
  assert.deepEqual(delays,[10000,20000,40000,60000,60000,60000]);
  worker.setOnline(false);assert.equal((await worker.runOnce()).phase,'offline');
  const before=calls;
  worker.setOnline(true);
  const interrupted=worker.runOnce();
  await new Promise(resolve=>setImmediate(resolve));
  worker.setOnline(false);
  await interrupted;
  assert.equal(calls,before+1);
  assert.equal(engine.pending.size,1);
  await worker.stop();
});

test('bounded batch progresses without replay; tampered payload fails closed before dispatch',async()=>{
  const events=Array.from({length:100},(_,i)=>makeEvent(i+1));
  const engine=fakeEngine(events);
  const received=[];
  let pulls=0;
  const worker=createSyncWorker({engine,transport:{pull:async()=>{pulls++;assert.equal(engine.pending.size,0);return {status:'unchanged'};},upload:async e=>{
    received.push(e.eventId);
    return {status:'synced',eventId:e.eventId,digest:e.digest,localSaleId:e.localSaleId};
  }},batchLimit:25});
  const state=await worker.runOnce();
  assert.equal(received.length,25);
  assert.equal(state.pendingCountIsLowerBound,true);
  assert.equal(pulls,0);
  for(let n=0;n<3;n++)await worker.runOnce();
  assert.equal(engine.pending.size,0);
  assert.equal(pulls,1);
  assert.equal(new Set(received).size,100);
  const broken=makeEvent();
  broken.payload.totalAgorot++;
  const invalid=fakeEngine([broken]);
  let calls=0;
  const bad=createSyncWorker({engine:invalid,transport:{upload:async()=>{calls++;}}});
  assert.equal((await bad.runOnce()).phase,'waiting_retry');
  assert.equal(calls,0);assert.equal(invalid.pending.size,1);
});

test('continuous worker wakes at commit, polls for full snapshots and stops without a new dispatch',async()=>{
  const engine=fakeEngine([], 'cursor-1');
  let pulls=0,uploads=0;
  const worker=createSyncWorker({engine,transport:{
    pull:async()=>{pulls++;return {status:'unchanged'};},
    upload:async e=>{uploads++;return {status:'synced',eventId:e.eventId,digest:e.digest,localSaleId:e.localSaleId};},
  },pollMs:15,timeoutMs:100});
  async function until(predicate) {
    const until=Date.now()+1000;
    while(!predicate()){
      if(Date.now()>=until)throw Error('SYNTHETIC_WORKER_DEADLINE');
      await new Promise(resolve=>setTimeout(resolve,2));
    }
  }
  try {
    worker.start();
    await until(()=>pulls>=1);
    const event=makeEvent();
    engine.pending.set(event.eventId,event);
    worker.wake();
    await until(()=>uploads===1&&engine.pending.size===0);
    await until(()=>pulls>=2);
  } finally {await worker.stop();}
  assert.equal(worker.status().running,false);
  assert.equal(worker.status().phase,'stopped');
  const previous=pulls;
  await new Promise(resolve=>setTimeout(resolve,30));
  assert.equal(pulls,previous);
});

