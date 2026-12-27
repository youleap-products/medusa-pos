'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { performance } = require('node:perf_hooks')
const { DatabaseSync } = require('node:sqlite')

const [enginePath, scratch, storage = 'plain'] = process.argv.slice(2)
const encrypted = storage === 'sqlcipher'
const key = require('node:crypto').randomBytes(32)
const { createEngine } = require(path.resolve(enginePath))
const database = path.join(scratch, 'benchmark.sqlite')
const variants = 100000
const now = Date.UTC(2026,11,27)
const expires = now + 30*86400000
const barcode = i => '729' + String(i).padStart(10,'0')

async function time(fn) {
  const start=performance.now()
  const result=await fn()
  return {ms:performance.now()-start,result}
}
const p95 = samples => Number(samples.toSorted((a,b)=>a-b)[Math.ceil(samples.length*.95)-1].toFixed(3))
async function open() {
  let db
  if (encrypted) {
    const { openEncryptedDb } = require(path.join(path.dirname(path.resolve(enginePath)), 'db.cjs'))
    db = await openEncryptedDb(database, key, { create: !fs.existsSync(database) })
  } else {
    const native=new DatabaseSync(database)
    native.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;')
    db = {
      run:async(sql,args=[])=>native.prepare(sql).run(...args),
      get:async(sql,args=[])=>native.prepare(sql).get(...args),
      all:async(sql,args=[])=>native.prepare(sql).all(...args),
      exec:async(sql)=>native.exec(sql),
      close:async()=>native.close()
    }
  }
  return { db, engine:createEngine(db,{now:()=>now}) }
}
async function main(){
  let current=await open()
  const scanTimes=[],commitTimes=[],lookupTimes=[],engineRestartTimes=[]
  try {
    await current.engine.init()
    const snapshot={
      tenantId:'benchmark-demo',deviceId:'demo-device',branchId:'demo-branch',installationEpoch:'demo-epoch',
      version:'v1',cursor:'c1',validUntil:expires,
      policy:{cashEnabled:true,documentMode:'synthetic',validUntil:expires},
      grant:{operatorId:'demo-cashier',role:'cashier',grantId:'demo-grant',validUntil:expires},
      variants:Array.from({length:variants},(_,i)=>({id:'item-'+i,barcode:barcode(i),
        name:'Synthetic product '+i,unitAgorot:12345,quota:10}))
    }
    const installation=await time(()=>current.engine.provision(snapshot))
    await current.engine.unlock('demo-grant')
    await current.engine.openShift(10000)
    for(let i=0;i<110;i++){
      const index=(i*9973)%variants
      const lookup=await time(()=>current.db.get('SELECT id FROM offline_variant WHERE barcode=?',[barcode(index)]))
      assert.equal(lookup.result.id,'item-'+index)
      const added=await time(()=>current.engine.scan(barcode(index)))
      assert.equal(added.result.cart.totalAgorot,12345)
      await current.engine.remove('item-'+index)
      if(i>=10){lookupTimes.push(lookup.ms);scanTimes.push(added.ms)}
    }
    for(let i=0;i<45;i++){
      const {cart}=await current.engine.scan(barcode(10000+i))
      const input={cartId:cart.id,cartVersion:cart.version,cashAgorot:cart.totalAgorot}
      await current.engine.prepareCash(input)
      const paid=await time(()=>current.engine.commitCash(input))
      assert.equal(paid.result.receipt.totalAgorot,12345)
      if(i>=5)commitTimes.push(paid.ms)
    }
    for(let i=0;i<22;i++){
      await current.engine.close()
      const restarted=await time(async()=>{
        current=await open()
        await current.engine.init()
        return current.engine.unlock('demo-grant')
      })
      assert.equal(restarted.result.pendingCount,45)
      if(i>=2)engineRestartTimes.push(restarted.ms)
    }
    const emitted={
      mode:'synthetic',platform:process.platform,arch:process.arch,node:process.version,
      cpu:os.cpus()[0]?.model,storage:encrypted?'disposable SQLCipher database, native binding':'disposable SQLite WAL synchronous FULL',variants,
      snapshot_install_ms:Number(installation.ms.toFixed(2)),
      samples:{indexed_barcode_lookup:lookupTimes.length,basket_add:scanTimes.length,
        local_commit:commitTimes.length,engine_reopen_and_unlock:engineRestartTimes.length},
      p95_ms:{indexed_barcode_lookup:p95(lookupTimes),basket_add:p95(scanTimes),
        local_commit:p95(commitTimes),engine_reopen_and_unlock:p95(engineRestartTimes)},
      scope:'Indexed SQL lookup, service calls and DB reopen in a Linux process. No UI, network or pilot device.'
    }
    process.stdout.write(JSON.stringify(emitted,null,2)+'\n')
  } finally {
    await current.engine.close()
    for (const suffix of ['', '-wal', '-shm'])fs.rmSync(database+suffix,{force:true})
  }
}
main().catch(e=>{ console.error(e);process.exitCode=1 })
