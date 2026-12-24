'use strict';
// Actual encrypted database, real process termination, no terminal/network.
const test=require('node:test');
const assert=require('node:assert/strict');
const {fork}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {randomBytes}=require('node:crypto');
const {openEncryptedDb}=require('./db.cjs');
const {createEngine}=require('./engine.cjs');
const {demoSnapshot}=require('./launch.cjs');

async function stopAt(filename,key,phase) {
  const child=fork(__filename,['crash-worker',filename,phase],{stdio:['ignore','ignore','pipe','ipc'],execArgv:[]});
  let log='';
  child.stderr.on('data',b=>{log=(log+b).slice(-1000);});
  const exited=once(child,'exit');
  const ready=once(child,'message');
  const timer=setTimeout(()=>child.kill('SIGKILL'),10000);
  try{
    child.send(key.toString('hex')); // disposable test key sent via IPC, not command line/disk
    const [message]=await Promise.race([ready,exited.then(()=>{throw Error('worker exited before crash boundary '+log);})]);
    assert.deepEqual(message,{phase,ready:true});
    assert.equal(child.kill('SIGKILL'),true);
    const [code,signal]=await exited;
    assert.equal(code,null);assert.equal(signal,'SIGKILL');
  }finally{
    clearTimeout(timer);
    if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exited;}
  }
}
async function open(filename,key) {
  const db=await openEncryptedDb(filename,key);
  const engine=createEngine(db);
  await engine.init();
  return {db,engine};
}
if(process.argv[2]==='crash-worker'){
  (async()=>{
    const [raw]=await once(process,'message');
    const key=Buffer.from(raw,'hex');
    const [, , , filename,phase]=process.argv;
    let keep;
    try{
      if(phase==='prepared'){
        keep=await open(filename,key);
        const {engine}=keep;
        await engine.unlock('demo-grant');
        await engine.openShift(0);
        await engine.scan('729000100001');
        await engine.scan('729000100001');
        const cart=(await engine.state()).cart;
        await engine.prepareCash({cartId:cart.id,cartVersion:cart.version,cashAgorot:50000});
      }else if(phase==='committed'){
        keep=await open(filename,key);
        const {engine}=keep;
        await engine.unlock('demo-grant');
        const {pendingCash}=await engine.state();
        const result=await engine.commitCash({cartId:pendingCash.cartId,cartVersion:pendingCash.cartVersion,cashAgorot:pendingCash.cashAgorot});
        assert.equal(result.receipt.totalAgorot,50000);
      }else if(phase==='uncommitted'){
        const db=await openEncryptedDb(filename,key);
        keep=db;
        await db.exec('BEGIN IMMEDIATE');
        await db.run("UPDATE offline_outbox SET status='synced'");
        // Intentionally no commit or graceful close.
      }else throw Error('phase');
      process.send({phase,ready:true});
      setInterval(()=>{assert.ok(keep);},1000);
    }finally{key.fill(0);}
  })().catch(error=>{console.error(error.message);process.exit(1);});
}else{
  test('encrypted register survives forced termination after cash preparation, commit and partial outbox write',async t=>{
    const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pos-encrypted-crash-'));
    const filename=path.join(dir,'local.db'),key=randomBytes(32);
    t.after(()=>{key.fill(0);fs.rmSync(dir,{recursive:true,force:true});});
    const db=await openEncryptedDb(filename,key,{create:true});
    const engine=createEngine(db);
    await engine.init();
    await engine.provision(demoSnapshot());
    await engine.close();
    await stopAt(filename,key,'prepared');
    {
      const {engine}=await open(filename,key);
      try{
        await engine.unlock('demo-grant');
        const state=await engine.state();
        assert.equal(state.pendingCash.cashAgorot,50000);
        assert.equal(state.pendingCount,0); // preparation is not a sale
        await assert.rejects(engine.scan('729000100002'));
      }finally{await engine.close();}
    }
    await stopAt(filename,key,'committed');
    let original;
    {
      const {engine}=await open(filename,key);
      try{
        await engine.unlock('demo-grant');
        const state=await engine.state();
        assert.equal(state.pendingCash,null);
        assert.equal(state.pendingCount,1);
        assert.equal(state.shift.cashSalesAgorot,50000);
        assert.equal(state.cart.totalAgorot,0);
        [original]=await engine.pendingEvents();
        assert.equal(original.payload.totalAgorot,50000);
      }finally{await engine.close();}
    }
    await stopAt(filename,key,'uncommitted');
    const {engine:restored}=await open(filename,key);
    try {
      await restored.unlock('demo-grant');
      assert.deepEqual(await restored.pendingEvents(),[original]);
      assert.equal((await restored.state()).shift.cashSalesAgorot,50000);
    }finally{await restored.close();}
  });
}
