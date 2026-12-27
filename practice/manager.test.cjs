'use strict';
// Contract checks for the client/manager route. Service/storage are mocked here.
// Full checkout and PostgreSQL evidence are collected by the suite browser test.
const {test,before,after}=require('node:test')
const assert=require('node:assert/strict')
const path=require('node:path'),fs=require('node:fs')
const {randomUUID}=require('node:crypto')
const draft='demo-cart',customer='demo-client',clerk='demo-operator',location='demo-lab'
const session=randomUUID(),ref=randomUUID(),amount=60000,shift=randomUUID()
const body={draft,customer,clerk,location,amount,ref}
const part={method:'card',ref,amount,uid:'mock-uid-71001'}
const seed={customer,user:clerk,location,other:'demo-supervisor',channel:'demo-web',region:'demo-region'}
let managerResolution,manager
before(async()=>{
  process.env.POS_DEMO_MANAGER='1'
  process.env.POS_SYNTHETIC_ONLY='1'
  process.env.POS_DEMO_BOOKS='1'
  process.env.POS_LAB_TERMINAL='1'
  ;({managerResolution}=await import('../components/lab/ManagerFlow.ts'))
  // No application DB, identity files or real device. Query state is provided below.
  const dir=fs.mkdtempSync(path.join(__dirname,'manager-contract-'))
  for(const n of ['manager.js','manifest.js','terminal.js'])fs.copyFileSync(path.join(__dirname,'medusa',n),path.join(dir,n))
  fs.writeFileSync(path.join(dir,'seed.json'),JSON.stringify(seed))
  manager=require(path.join(dir,'manager.js'))
})
function scenario(){
  const owner={draft,clerk,session,shift_id:shift,version:1,qty:1,line:'line',lines:[{id:'line',quantity:1}],
    parts:[{method:'cash',ref:randomUUID(),amount:40000},{...part}]}
  const tables={
    owners:[owner],shifts:[{id:shift,site:location,clerk,station:'demo-01'}],
    order:[{id:draft,customer_id:customer,version:1,status:'draft',is_draft_order:true,sales_channel_id:seed.channel,
      region_id:seed.region,currency_code:'ils'}],
    manager_authority:[{supervisor:seed.other,location,station:'demo-01',action:'remove-card',enabled:true}],
    manager_grants:[],manager_audit:[],order_change:[],draft_writes:[]
  }
  const trx=n=>{
    if(n==='order_item as i')return {
      join(){return this},where(){return this},whereNull(){return this},select(){return this},
      forUpdate(){return [{id:'line',quantity:1,unit_price:1000}]}
    }
    let rows=tables[n].slice()
    return {
      forUpdate(){return this},
      whereNull(k){rows=rows.filter(x=>x[k]==null);return this},
      where(c){
        if(c.expiry)rows=rows.filter(x=>!x.expired)
        else rows=rows.filter(x=>Object.entries(c).every(([k,v])=>x[k]===v))
        return this
      },
      whereIn(k,values){rows=rows.filter(x=>values.includes(x[k]));return this},
      first(){return rows[0]?structuredClone(rows[0]):undefined},
      update(u){for(const row of rows)Object.assign(row,u);return rows.length},
      insert(row){const c=structuredClone(row);if(c.context)c.context=JSON.parse(c.context);tables[n].push(c);return 1},
    }
  }
  trx.withSchema=()=>({table:trx})
  trx.raw=()=>({expiry:true})
  const call=payload=>manager.run(trx,draft,session,payload)
  const send=(phase,id,pin='823571')=>managerResolution(call,body,phase,id?{id,pin}:undefined)
  const ask=async()=>(await send('request')).id
  const approve=async()=>{
    const id=await ask()
    assert.deepEqual(await send('approve',id),{id,state:'approved'})
    return id
  }
  const use=(id,p=part)=>manager.consume(trx,owner,tables.shifts[0],p,randomUUID(),id)
  return {tables,owner,ask,send,approve,use,trx,call}
}
test('checkout clerk and manager bind only this one card removal and record no PIN or card UID',async()=>{
  const f=scenario()
  const id=await f.approve()
  assert.equal(await f.use(id),true)
  assert.equal(await f.use(id),false)
  assert.deepEqual(f.tables.manager_audit.map(e=>e.event),['requested','approved','used','not_approved'])
  assert.equal(f.tables.manager_audit[1].supervisor,seed.other)
  assert.equal(f.tables.manager_audit[2].actor,clerk)
  assert.equal(f.tables.manager_audit[2].amount,60000)
  assert.equal(f.tables.manager_audit[2].reason,'change-payment-method')
  assert.doesNotMatch(JSON.stringify(f.tables.manager_audit),/823571|mock-uid/)
  assert.equal(f.owner.clerk,clerk)
})
test('rejection, superseded request and invalid demo PIN stay closed',async()=>{
  const f=scenario()
  const prior=await f.ask(),id=await f.ask()
  assert.equal(await f.send('approve',prior),null)
  assert.deepEqual(await f.send('reject',id),{id,state:'denied'})
  assert.equal(await f.send('approve',id),null)
  assert.equal(await f.use(id),false)
  const next=await f.ask()
  assert.equal(await f.send('approve',next,'123456'),null)
  assert.equal(await f.send('approve',next),null)
  assert.equal(f.tables.manager_audit.filter(e=>e.event==='used').length,0)
})
test('changed amount invalidates original grant permanently',async()=>{
  const f=scenario(),id=await f.approve()
  assert.ok(!await f.use(id,{...part,amount:60001}))
  assert.ok(!await f.use(id))
  assert.equal(f.tables.manager_grants[0].state,'revoked')
  assert.equal(f.tables.manager_audit[2].attempted,60001)
})
for(const [name,change] of Object.entries({
  'other station':f=>f.tables.shifts[0].station='demo-02',
  'other location':f=>f.tables.shifts[0].site='different',
  'closed shift':f=>f.tables.shifts[0].closed=true,
  'other clerk':f=>f.owner.clerk='other',
  'other session':f=>f.owner.session=randomUUID(),
  'different split':f=>f.owner.parts[0].amount+=100,
  'new version':f=>f.owner.version++,
  'wrong privilege':f=>f.tables.manager_authority[0].action='refund',
  'expiry':f=>f.tables.manager_grants[0].expired=true,
  'permission revoked':f=>f.tables.manager_authority[0].enabled=false,
}))test(name+' cannot consume a previously approved grant',async()=>{
  const f=scenario(),id=await f.approve();change(f)
  assert.ok(!await f.use(id));assert.equal(f.tables.manager_audit.filter(e=>e.event==='used').length,0)
})
test('new customer before manager decision invalidates request',async()=>{
  const f=scenario(),id=await f.ask();f.tables.order[0].customer_id='alternate'
  assert.equal(await f.send('approve',id),null)
  assert.equal(f.tables.manager_grants[0].state,'revoked')
})
test('bad reply, charge identity mismatch, or missing acknowledgement cannot authorize the client',async()=>{
  const id=randomUUID(),ticket={id,pin:'823571'}
  for(const overrides of [{amount:60001},{state:'pending'},{id:randomUUID()},{extra:true},{reason:'refund'},
      {customer:'alternate'},{location:'other'},{clerk:'other'},{ref:randomUUID()},{currency:'usd'}]){
    const reply={...body,id,state:'approved',action:'remove-card',currency:'ils',reason:'change-payment-method',...overrides}
    assert.equal(await managerResolution(async()=>reply,body,'approve',ticket),null)
  }
  for(const cb of [()=>null,()=>undefined,()=>{throw Error('offline')}]){
    assert.equal(await managerResolution(cb,body,'approve',ticket),null)
  }
})
test('configuration flag off cannot grant a removal',async()=>{
  const f=scenario(),id=await f.approve()
  process.env.POS_DEMO_MANAGER='0'
  assert.equal(await f.send('request'),null)
  assert.equal(await f.use(id),false)
  process.env.POS_DEMO_MANAGER='1'
})
