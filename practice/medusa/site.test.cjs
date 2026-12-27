'use strict'
// Unit tests with a query double. Production checkout evidence requires a separate Medusa run.
const {test,after}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs'),path=require('node:path')
const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'site-test-'))
after(()=>fs.rmSync(root,{recursive:true,force:true}))
const s={user:'clerk',customer:'client',alternate:'shopper',location:'branch',channel:'store',region:'region',variant:'sku'}
fs.writeFileSync(path.join(root,'seed.json'),JSON.stringify(s))
for(const name of ['site.js','manifest.js'])fs.copyFileSync(path.join(__dirname,name),path.join(root,name))
const site=require(path.join(root,'site.js'))
const flags=['POS_SYNTHETIC_ONLY','POS_DEMO_BOOKS','POS_DEMO_SITE']
for(const flag of flags)process.env[flag]='1'
function body(channel='B2C',action='read',cart){
 return {action,channel,clerk:s.user,location:s.location,region:s.region,salesChannel:s.channel,...(cart?{cart}:{})}
}
function fixture(){
 const shift={id:'shift',site:s.location,clerk:s.user,station:'demo-01'}
 const rows={site_sessions:[],cart:[],cart_line_item:[],shifts:[shift],order:[],order_item:[],order_change:[],
   owners:[],draft_writes:[],register:[],order_payment_collection:[],payment_collection:[],payment:[],refund:[],
   capture:[],order_transaction:[],order_summary:[]}
 const col=k=>k.split('.').at(-1)
 function db(name){
   const all=rows[name.split(' ')[0]]
   let result=all.slice()
   const filter=fn=>{result=result.filter(fn);return q}
   const matches=(v,where)=>Object.entries(where).every(([k,x])=>v[col(k)]===x)
   const q={
    where:w=>filter(v=>matches(v,w)),whereNot:w=>filter(v=>!matches(v,w)),
    whereIn:(k,vs)=>filter(v=>vs.includes(v[col(k)])),whereNull:k=>filter(v=>v[col(k)]==null),
    whereNotNull:k=>filter(v=>v[col(k)]!=null),whereRaw:(_, [token])=>filter(v=>v.metadata?.pos_site_token===token),
    first:async()=>result[0],join:()=>q,select:()=>q,forUpdate:()=>q,then:ok=>ok(result),
    async insert(v){all.push({...v,context:JSON.parse(v.context)})},
    async update(patch){for(const v of result)Object.assign(v,patch);return result.length}
   }
   return q
 }
 db.withSchema=name=>{assert.equal(name,'qa_pos');return {table:db}}
 db.raw=async()=>({rows:[{tab:true}]})
 db.transaction=fn=>fn(db)
 const cartService={async createCarts(input){
   const id='cart_'+(rows.cart.length+1)
   rows.cart.push({...input,id})
   rows.cart_line_item.push({...input.items[0],id:'line'+id,cart_id:id})
 }}
 async function createDraft(input){
   const id='order_'+(rows.order.length+1)
   rows.order.push({...input,id,version:1})
   rows.order_item.push({...input.items[0],order_id:id,id:'line'+id,version:1,unit_price:1000})
 }
 const send=(request,overrides={})=>site.execute({body:request,db,cartService,createDraft,...overrides})
 async function start(channel='B2C'){
   const r=await send(body(channel,'save'))
   return send(body(channel,'start',r.cart))
 }
 function settle(){
   const order=rows.order[0],o=order.id
   Object.assign(order,{status:'completed',is_draft_order:false})
   rows.owners.push({draft:o,shift_id:shift.id,clerk:s.user,sealed:true,pending:true,review:false,active:false,line:rows.order_item[0].id,qty:1})
   rows.register.push({order_id:o,actor:s.user,amount:100000,payment:'pay',state:'paid',doc:{type:'demo-only',order:o,amount:100000,qty:1,currency:'ils'}})
   rows.order_payment_collection.push({order_id:o,payment_collection_id:'pc'})
   rows.payment_collection.push({id:'pc',status:'completed',currency_code:'ils',amount:1000,captured_amount:1000,refunded_amount:0})
   rows.payment.push({id:'pay',payment_collection_id:'pc',amount:1000,currency_code:'ils',provider_id:'pp_system_default',captured_at:1})
   rows.capture.push({id:'cap',payment_id:'pay',amount:1000})
   rows.order_transaction.push({order_id:o,reference:'capture',reference_id:'cap',currency_code:'ils',amount:1000})
   rows.order_summary.push({order_id:o,version:1,totals:{pending_difference:0,paid_total:1000}})
 }
 return {db,rows,send,start,settle,cartService,createDraft,shift}
}
const held=p=>assert.rejects(p,e=>e.status===409)
test('operations require all local flags and exact scope, with no browser price, identity or settlement claims',async()=>{
 const f=fixture()
 for(const patch of [{channel:'POS'},{clerk:'other'},{customer:'other'},{company:'other'},{salesChannel:'elsewhere'},
   {location:'other'},{region:'other'},{price:0},{paid:true},{action:'start'},{draft:'order_1'},{action:'capture'}])
   await held(f.send({...body(),...patch}))
 for(const flag of flags){
   process.env[flag]='0'
   try{await held(f.send(body('B2C','save')))}finally{process.env[flag]='1'}
 }
 assert.equal(f.rows.cart.length,0)
})
test('buyer contexts differ, wrong buyer cart is blocked, sale never consumes buyer quantities',async()=>{
 const f=fixture()
 const a=await f.send(body('B2B','save')),b=await f.send(body('B2C','save'))
 assert.notEqual(a.cart,b.cart);assert.notEqual(a.shopper,b.shopper)
 assert.equal(a.company,'synthetic-company');assert.equal(b.company,null)
 await held(f.send(body('B2B','start',b.cart)))
 const snapshot=structuredClone([f.rows.cart,f.rows.cart_line_item])
 assert.equal((await f.start('B2B')).status,'draft')
 assert.equal(f.rows.order_item[0].quantity,1)
 await held(f.start('B2C'))
 assert.equal((await f.send(body('B2C'))).status,'saved')
 assert.deepEqual([f.rows.cart,f.rows.cart_line_item],snapshot)
})
test('replaying after a lost reply recovers the same cart and draft by server token',async()=>{
 const f=fixture()
 await assert.rejects(f.send(body('B2C','save'),{cartService:{async createCarts(v){await f.cartService.createCarts(v);throw Error('lost')}}}),/lost/)
 assert.equal((await f.send(body())).status,'review')
 const saved=await f.send(body('B2C','save'))
 const request=body('B2C','start',saved.cart)
 await assert.rejects(f.send(request,{async createDraft(v){await f.createDraft(v);throw Error('lost')}}),/lost/)
 const next=await f.send(request)
 assert.equal(next.status,'draft')
 assert.deepEqual(await f.send(request),next)
 assert.equal(f.rows.cart.length,1);assert.equal(f.rows.order.length,1)
})
test('no shift or changed shift blocks sale or tender, ordinary drafts use the existing claim checks',async()=>{
 const f=fixture()
 f.shift.closed=1
 await held(f.start())
 f.shift.closed=null
 const {draft}=await f.start()
 const o=f.rows.order[0]
 assert.equal(await site.validForTender(f.db,draft,o),true)
 f.shift.closed=1
 assert.equal(await site.validForTender(f.db,draft,o),false)
 assert.equal(await site.validForTender(f.db,'ordinary',{metadata:{}}),true)
 assert.equal(await site.validForTender(f.db,'ordinary',{metadata:o.metadata}),false)
})
test('cart, draft, item or identity changes fail on both read and tender',async()=>{
 for(const [name,patch] of [['cart',{customer_id:'other'}],['cart',{completed_at:1}],['cart',{metadata:{}}],
   ['cart_line_item',{quantity:2}],['cart_line_item',{unit_price:1}],['cart_line_item',{variant_id:'other'}],
   ['order',{metadata:{}}],['order',{customer_id:'other'}],['order_item',{quantity:2}]]){
   const f=fixture(),{draft}=await f.start()
   Object.assign(f.rows[name][0],patch)
   assert.equal(await site.validForTender(f.db,draft,f.rows.order[0]),false,name)
   await held(f.send(body()))
 }
})
test('paid requires a single matching server capture and transaction, zero due, no refund or review',async()=>{
 const f=fixture()
 await f.start()
 f.settle()
 const read=async()=> (await f.send(body())).status
 assert.equal(await read(),'paid');assert.equal(await read(),'paid')
 assert.equal(f.rows.order.length,1)
 assert.equal((await f.start('B2B')).status,'draft')
 for(const name of ['capture','order_transaction','payment','order_payment_collection','order_summary']){
   const arr=f.rows[name],first=arr.pop()
   assert.equal(await read(),'review',name)
   arr.push(first,first)
   assert.equal(await read(),'review',name)
   arr.pop()
 }
 for(const [name,patch] of [['register',{doc:null}],['owners',{review:true}],['payment',{canceled_at:1}],
   ['order_transaction',{reference_id:'other'}],['payment_collection',{refunded_amount:1}],
   ['order_summary',{totals:{pending_difference:1,paid_total:1000}}]]){
   const prev=f.rows[name][0]
   f.rows[name][0]={...prev,...patch}
   assert.equal(await read(),'review',name)
   f.rows[name][0]=prev
 }
 f.rows.refund.push({payment_id:'pay'})
 assert.equal(await read(),'review')
})
test('delivered sale retains paid status only with the matching pickup and delivery marker',async()=>{
 const f=fixture()
 await f.start()
 f.settle()
 const reg=f.rows.register[0],order_id=reg.order_id,fulfillment_id='fulfillment_demo'
 const delivered_at='2026-01-01T12:00:00.000Z'
 reg.state='delivered'
 Object.assign(reg.doc,{fulfillment:fulfillment_id,location:s.location,delivered_at})
 f.rows.order_fulfillment=[{order_id,fulfillment_id}]
 f.rows.fulfillment=[{id:fulfillment_id,location_id:s.location,delivered_at:new Date(delivered_at)}]
 f.rows.pickup_attempts=[{sale:order_id,location:s.location,status:'confirmed',actor:s.user,fulfillment_id}]
 assert.equal((await f.send(body())).status,'paid')
 reg.doc.fulfillment='other'
 assert.equal((await f.send(body())).status,'review')
 reg.doc.fulfillment=fulfillment_id
 f.rows.pickup_attempts[0].status='pending'
 assert.equal((await f.send(body())).status,'review')
})
