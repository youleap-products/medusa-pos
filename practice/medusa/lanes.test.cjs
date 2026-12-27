// Fast contract tests. This test has no connection to a database, payment provider or browser.
const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'), path=require('node:path'), os=require('node:os')
const {randomUUID:id}=require('node:crypto')
const scratch=fs.mkdtempSync(path.join(os.tmpdir(),'lane-fixture-'))
const seed={location:'stock-demo',user:'test-clerk',customer:'customer-demo',channel:'channel-demo',
 region:'region-demo',variant:'sku-demo',inventory:'inventory-demo'}
for(const filename of ['lanes.js','manifest.js']) fs.copyFileSync(path.join(__dirname,filename),path.join(scratch,filename))
fs.writeFileSync(path.join(scratch,'seed.json'),JSON.stringify(seed))
const L=require(path.join(scratch,'lanes.js'))
process.env.POS_SYNTHETIC_ONLY='1'
process.env.POS_DEMO_BOOKS='1'
process.env.POS_DEMO_LANES='1'
const body=(lane='kiosk')=>({action:'share',station:id(),ticket:id(),lane,location:seed.location,barcode:'00123456',amount:100000,quantity:1})
const approved=(ticket,action='import')=>({...ticket,action,confirm:true})
const hold=p=>assert.rejects(p,e=>e.code==='LANE_HOLD')
function fixture(){
 const shift={id:id(),site:seed.location,clerk:seed.user,station:'demo-01'}
 const data={shifts:[shift],lane_handoffs:[],order:[],order_item:[],register:[],owners:[],order_fulfillment:[],
  payment:[],order_payment_collection:[],capture:[],order_transaction:[],refund:[],return:[],fulfillment_item:[]}
 // Small query-double mirrors the alias columns projected by the fixture.
 const key=k=>k.split('.').pop()
 function db(name){
   const rows=data[name.split(' ')[0]]
   assert.ok(rows,name)
   let selected=rows.slice(),insert
   const q={
    where(k,v){const filters=typeof k==='string'?{[k]:v}:k;selected=selected.filter(row=>Object.entries(filters).every(([a,b])=>row[key(a)]===b));return q},
    whereNull(k){return q.where(key(k),undefined)},
    whereRaw(_sql,[ticket]){selected=selected.filter(row=>row.metadata.pos_demo_lane===ticket);return q},
    first:async()=>selected[0]&&{...selected[0]},
    forUpdate:()=>q,join:()=>q,select:()=>q,
    insert(v){insert=v;return q},
    onConflict(){return q},
    async ignore(){if(!rows.some(row=>row.ticket===insert.ticket))rows.push(insert)},
    async update(columns){for(const row of selected)Object.assign(row,columns);return selected.length},
    then(ok){ok(selected)}
   }
   return q
 }
 db.withSchema=name=>{assert.equal(name,'qa_pos');return {table:db}}
 db.raw=async()=>({rows:[{tab:true}]});db.transaction=async fn=>fn(db);db.fn={now:()=>Date.now()}
 let calls=0
 async function create(input){
   calls++
   const draft='order_SYN'+calls
   const line={id:'line'+calls,quantity:1,variant_id:seed.variant,unit_price:1000}
   data.order.push({...input,id:draft,display_id:calls,version:1,items:[line],total:1000})
   data.order_item.push({...line,order_id:draft,version:1})
   return draft
 }
 return {db,data,shift,create,calls:()=>calls,send:(v,issue=create)=>L.run(db,v,issue)}
}
test('explicit local flags, fixed product and exact scope required',async()=>{
 const f=fixture(),v=body()
 for(const bad of [{lane:'other'},{amount:99999},{barcode:'123456'},{quantity:2},{station:'abc'},{ticket:'extra'},{customer:'other'},{location:'elsewhere'},{action:'exitStatus'},{action:'import'}]){
   assert.equal(L.verifyBody({...v,...bad}),false)
 }
 process.env.POS_DEMO_LANES='0'
 try{await hold(f.send(v))}finally{process.env.POS_DEMO_LANES='1'}
 assert.equal(f.calls(),0)
})
test('kiosk opens one real-draft contract, old replies and competing station cannot issue another',async()=>{
 const f=fixture(),v=body()
 assert.equal((await f.send(v)).state,'ready')
 const r=await f.send(approved(v))
 assert.equal(r.state,'imported');assert.equal(r.number,1)
 assert.equal((await f.send(approved(v))).draft,r.draft)
 await hold(f.send(approved({...v,station:id()})))
 await hold(f.send(approved({...v,lane:'self'})))
 assert.equal(f.calls(),1)
 const o=f.data.order[0]
 assert.equal(o.customer_id,seed.customer);assert.equal(o.is_draft_order,true);assert.equal(o.items[0].variant_id,seed.variant)
 assert.equal(await L.validForTender(f.db,r.draft,o),true)
 f.shift.closed='now'
 assert.equal(await L.validForTender(f.db,r.draft,o),false)
 await hold(f.send(approved(v)))
})
test('interrupted creation is read by ticket, never replayed',async()=>{
 const f=fixture(),v=body()
 await f.send(v)
 await assert.rejects(f.send(approved(v),async input=>{await f.create(input);throw Error('dropped')}),/dropped/)
 assert.equal((await f.send(approved(v))).draft,'order_SYN1');assert.equal(f.calls(),1)
 const g=fixture();await g.send(v)
 await assert.rejects(g.send(approved(v),async ()=>{throw Error('offline')}),/offline/)
 await hold(g.send(approved(v)))
 assert.equal(g.calls(),0)
})
test('seller verification, buyer amount, caller scope and manifest are all required',async()=>{
 const f=fixture(),v=body('seller')
 assert.equal((await f.send(v)).state,'seller')
 await hold(f.send(approved(v)));await hold(f.send(approved(v,'accept')))
 assert.equal((await f.send(approved(v,'verify'))).state,'buyer')
 await hold(f.send(approved(v)))
 await hold(f.send(approved({...v,amount:95000},'accept')))
 assert.equal((await f.send(approved(v,'accept'))).state,'ready')
 const r=await f.send(approved(v))
 const o=f.data.order[0]
 assert.equal(await L.validForTender(f.db,r.draft,o),true)
 for(const change of [{total:950},{items:[{...o.items[0],quantity:2}]},{customer_id:'wrong'},{id:'different'}])
   assert.equal(await L.validForTender(f.db,r.draft,{...o,...change}),false)
 f.data.order_item[0].unit_price=900
 assert.equal(await L.validForTender(f.db,r.draft,o),false)
 f.data.order_item[0].unit_price=1000
 f.data.lane_handoffs[0].accepted=null
 assert.equal(await L.validForTender(f.db,r.draft,o),false)
})
test('self scan by display number needs proof of payment and an existing matching fulfillment',async()=>{
 const f=fixture(),v=body('self')
 await f.send(v)
 const r=await f.send(approved(v))
 const query={action:'exitStatus',location:seed.location,number:r.number,station:v.station}
 const status=()=>f.send(query)
 await hold(f.send({...query,number:9999}));assert.equal((await status()).state,'unpaid')
 const o=f.data.order[0],t=f.data.lane_handoffs[0]
 o.status='completed';o.is_draft_order=false
 const row={actor:seed.user,order_id:o.id,amount:100000,state:'paid',doc:{order:o.id,amount:100000,type:'demo-only',qty:1},payment:'pm_1'}
 f.data.register.push(row);f.data.owners.push({draft:o.id,shift_id:t.shift_id,clerk:seed.user,sealed:true})
 await hold(status()) // a register label is not proof of a Medusa capture
 f.data.order_payment_collection.push({id:'pc_1',order_id:o.id,status:'completed',currency_code:'ils',amount:1000,captured_amount:1000,refunded_amount:0})
 f.data.payment.push({id:'pm_1',payment_collection_id:'pc_1',captured_at:'now',amount:1000,currency_code:'ils',provider_id:'pp_system_default'})
 f.data.capture.push({payment_id:'pm_1',id:'cap_1',amount:1000})
 f.data.order_transaction.push({order_id:o.id,reference_id:'cap_1',reference:'capture',amount:1000,currency_code:'ils'})
 assert.equal((await status()).state,'prepare')
 const shipment={order_id:o.id,id:'f_1',location_id:seed.location}
 f.data.order_fulfillment.push(shipment)
 await hold(status())
 f.data.fulfillment_item.push({fulfillment_id:'f_1',line_item_id:t.line,quantity:1,inventory_item_id:seed.inventory})
 assert.equal((await status()).state,'exit')
 shipment.delivered_at='now'
 await hold(status())
 row.state='delivered';row.doc.fulfillment='f_1'
 assert.equal((await status()).state,'delivered')
 assert.equal((await status()).fulfillment,undefined)
 f.data.refund.push({payment_id:'pm_1'})
 await hold(status())
})
