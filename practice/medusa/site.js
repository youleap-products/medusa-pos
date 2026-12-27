'use strict'
// Private fixture, not an endpoint for web shoppers. Staff authority comes from
// the Medusa actor. Strip prices, cart IDs and payment state from browser input.
const {randomUUID}=require('node:crypto')
const {isDeepStrictEqual:eq}=require('node:util')
const M=require('./manifest')
const enabled=()=>process.env.POS_SYNTHETIC_ONLY==='1'&&process.env.POS_DEMO_BOOKS==='1'&&process.env.POS_DEMO_SITE==='1'
const seed=()=>require('./seed.json')
const table=(db,n='site_sessions')=>db.withSchema('qa_pos').table(n)
const only=rows=>rows.length===1?rows[0]:null
const block=()=>{throw Object.assign(Error('Recheck synthetic site sale'),{status:409})}
function context(channel,s) {
 if(!['B2B','B2C'].includes(channel))return null
 const business=channel==='B2B'
 return {channel,clerk:s.user,location:s.location,region:s.region,salesChannel:s.channel,
   company:business?'synthetic-company':null,shopper:business?s.customer:s.alternate,
   customer:s.customer,qty:business?2:1}
}
function validInput(body,s) {
 if(!body||!['read','save','start'].includes(body.action))return false
 const c=context(body.channel,s)
 if(!c)return false
 const expected={action:body.action,channel:c.channel,clerk:c.clerk,location:c.location,
    salesChannel:c.salesChannel,region:c.region}
 if(body.action==='start'){
   if(typeof body.cart!=='string'||!/^cart_[a-zA-Z0-9]+$/.test(body.cart))return false
   expected.cart=body.cart
 }
 return eq(body,expected)
}
// Demo data has one store and one station. The reservations survive process
// restarts, including a crash after the Medusa write but before pointer storage.
async function init(db) {
 await db.transaction(async trx=>{
   await trx.raw('select pg_advisory_xact_lock(913131)')
   await trx.raw(`create table if not exists qa_pos.site_sessions(
     channel text primary key check(channel in ('B2B','B2C')),
     context jsonb not null, token uuid not null unique, cart text unique, item text unique,
     shift uuid references qa_pos.shifts(id), draft text unique, line text unique,
     check((cart is null)=(item is null)),check((draft is null)=(line is null)),
     check(shift is null or cart is not null),check(draft is null or shift is not null))`)
 })
}
function identity(c,token) {
 return {pos_site_token:token,pos_site_channel:c.channel,pos_site_company:c.company??'consumer'}
}
function sameMeta(meta,c,token) {
 return Object.entries(identity(c,token)).every(([k,v])=>meta?.[k]===v)
}
function sameOrder(o,c,s,row) {
 return !!o&&!o.deleted_at&&o.id===row.draft&&o.currency_code==='ils'&&o.region_id===s.region&&
   o.customer_id===c.customer&&o.sales_channel_id===s.channel&&sameMeta(o.metadata,c,row.token)
}
function buyerMatches(cart,item,c,s,row) {
 return !!cart&&!!item&&!cart.deleted_at&&!cart.completed_at&&!item.deleted_at&&
   cart.id===row.cart&&item.id===row.item&&item.cart_id===cart.id&&
   cart.customer_id===c.shopper&&cart.currency_code==='ils'&&cart.region_id===s.region&&
   cart.sales_channel_id===s.channel&&sameMeta(cart.metadata,c,row.token)&&
   item.variant_id===s.variant&&Number(item.unit_price)===1000&&Number(item.quantity)===c.qty
}
async function preserved(trx,c,s,row) {
 if(!row?.cart||!row.item||!eq(c,row.context))return false
 const cart=await trx('cart').where({id:row.cart}).first()
 const item=only(await trx('cart_line_item').where({cart_id:row.cart}).whereNull('deleted_at'))
 return buyerMatches(cart,item,c,s,row)
}
async function originalLine(trx,o,s,row) {
 const lines=await M.read(trx,o,s)
 return !!lines&&lines.length===1&&lines[0].id===row.line&&lines[0].quantity===1
}
async function validForTender(trx,draft,order) {
 const labelled=!!order?.metadata && ['pos_site_token','pos_site_channel','pos_site_company'].some(k=>Object.hasOwn(order.metadata,k))
 if(!enabled())return !labelled
 if(!(await trx.raw("select to_regclass('qa_pos.site_sessions') as tab")).rows[0].tab)return !labelled
 const row=await table(trx).where({draft}).first()
 if(!row)return !labelled
 const s=seed(),c=context(row.channel,s)
 if(!c||!sameOrder(order,c,s,row)||!order.is_draft_order||order.status!=='draft')return false
 const shift=await table(trx,'shifts').where({id:row.shift,clerk:c.clerk,site:c.location,station:'demo-01'}).whereNull('closed').first()
 return !!shift&&await originalLine(trx,order,s,row)&&await preserved(trx,c,s,row)
}
async function paid(trx,o,row,c) {
 if(o.is_draft_order||o.status!=='completed')return false
 const owner=await table(trx,'owners').where({draft:o.id,clerk:c.clerk,shift_id:row.shift,sealed:true,pending:true,review:false}).first()
 if(!owner||owner.active||owner.qty!==1||owner.line!==row.line)return false
 const record=await table(trx,'register').where({order_id:o.id,actor:c.clerk,amount:100000}).first()
 if(!record?.payment||!['paid','delivered'].includes(record.state))return false
 const doc={type:'demo-only',order:o.id,amount:100000,qty:1,currency:'ils'}
 if(record.state==='delivered'){
   const link=only(await trx('order_fulfillment').where({order_id:o.id}).whereNull('deleted_at'))
   if(!link)return false
   const shipment=await trx('fulfillment').where({id:link.fulfillment_id,location_id:c.location}).whereNull('deleted_at').first()
   if(!shipment?.delivered_at||shipment.canceled_at||
      !await table(trx,'pickup_attempts').where({sale:o.id,location:c.location,actor:c.clerk,status:'confirmed',fulfillment_id:shipment.id}).first())return false
   Object.assign(doc,{fulfillment:shipment.id,location:c.location,delivered_at:new Date(shipment.delivered_at).toISOString()})
 }
 if(!eq(record.doc,doc))return false
 const linked=only(await trx('order_payment_collection').where({order_id:o.id}).whereNull('deleted_at'))
 if(!linked)return false
 const pc=await trx('payment_collection').where({id:linked.payment_collection_id,status:'completed',currency_code:'ils'}).whereNull('deleted_at').first()
 if(!pc||Number(pc.amount)!==1000||Number(pc.captured_amount)!==1000||pc.refunded_amount==null||Number(pc.refunded_amount)!==0)return false
 const payment=only(await trx('payment').where({payment_collection_id:pc.id}).whereNull('deleted_at'))
 if(!payment||payment.id!==record.payment||!payment.captured_at||payment.canceled_at||
   payment.provider_id!=='pp_system_default'||payment.currency_code!=='ils'||Number(payment.amount)!==1000)return false
 if(await trx('refund').where({payment_id:payment.id}).whereNull('deleted_at').first())return false
 const capture=only(await trx('capture').where({payment_id:payment.id}).whereNull('deleted_at'))
 const txn=only(await trx('order_transaction').where({order_id:o.id}).whereNull('deleted_at'))
 const summary=only(await trx('order_summary').where({order_id:o.id,version:o.version}).whereNull('deleted_at'))
 return !!capture&&Number(capture.amount)===1000&&!!txn&&txn.reference==='capture'&&txn.reference_id===capture.id&&
   Number(txn.amount)===1000&&txn.currency_code==='ils'&&summary?.totals?.pending_difference!=null&&
   Number(summary.totals.pending_difference)===0&&Number(summary.totals.paid_total)===1000
}
async function read(db,c,s){
 return db.transaction(async trx=>{
   await trx.raw('set transaction isolation level repeatable read, read only')
   const row=await table(trx).where({channel:c.channel}).first()
   const response={...c,cart:null,draft:null,status:'empty',unit:100000,currency:'ils'}
   if(!row)return response
   if(!eq(row.context,c))block()
   if(!row.cart)return {...response,status:'review'}
   if(!await preserved(trx,c,s,row))block()
   response.cart=row.cart
   if(!row.shift)return {...response,status:'saved'}
   if(!row.draft)return {...response,status:'review'}
   const order=await trx('order').where({id:row.draft}).first()
   if(!sameOrder(order,c,s,row)||!await originalLine(trx,order,s,row))block()
   const available=order.is_draft_order&&order.status==='draft'&&
     !!await table(trx,'shifts').where({id:row.shift,clerk:c.clerk,site:c.location,station:'demo-01'}).whereNull('closed').first()&&
     !await table(trx,'owners').where({draft:row.draft}).first()&&
     !await table(trx,'draft_writes').where({draft:row.draft}).first()&&
     !await trx('order_change').where({order_id:row.draft}).whereIn('status',['pending','requested']).whereNull('deleted_at').first()
   const status=available?'draft':await paid(trx,order,row,c)?'paid':'review'
   return {...response,draft:row.draft,status}
 })
}
async function reserve(db,c,s,body){
 return db.transaction(async trx=>{
   await trx.raw('select pg_advisory_xact_lock(913132)')
   const row=await table(trx).where({channel:c.channel}).forUpdate().first()
   if(body.action==='save'){
     if(row)return null
     const token=randomUUID()
     await table(trx).insert({channel:c.channel,context:JSON.stringify(c),token})
     return {token}
   }
   if(!row||row.cart!==body.cart||!await preserved(trx,c,s,row))block()
   if(row.shift)return null
   const shift=await table(trx,'shifts').where({site:s.location,clerk:s.user,station:'demo-01'}).whereNull('closed').forUpdate().first()
   if(!shift)block()
   const others=await table(trx).whereNot({channel:c.channel}).whereNotNull('shift')
   for(const other of others){
     if(!other.draft)block()
     const order=await trx('order').where({id:other.draft}).first()
     if(!order||!await paid(trx,order,other,other.context))block()
   }
   if(await table(trx).where({channel:c.channel,token:row.token}).whereNull('shift').update({shift:shift.id})!==1)block()
   return {token:row.token,shift:shift.id}
 })
}
async function bind(db,c,s){
 // After a lost response, reconcile the same marker only. Never create twice.
 await db.transaction(async trx=>{
   const row=await table(trx).where({channel:c.channel}).forUpdate().first()
   if(!row||!eq(row.context,c))block()
   const q=()=>table(trx).where({channel:c.channel,token:row.token})
   if(!row.cart){
     const cart=only(await trx('cart').whereRaw("metadata->>'pos_site_token'=?",[row.token]).whereNull('deleted_at'))
     if(!cart)return
     const item=only(await trx('cart_line_item').where({cart_id:cart.id}).whereNull('deleted_at'))
     if(!buyerMatches(cart,item,c,s,{...row,cart:cart.id,item:item?.id}))block()
     if(await q().whereNull('cart').update({cart:cart.id,item:item.id})!==1)block()
   }else if(row.shift&&!row.draft){
     const order=only(await trx('order').whereRaw("metadata->>'pos_site_token'=?",[row.token]).whereNull('deleted_at'))
     if(!order)return
     const lines=await M.read(trx,order,s)
     if(!order.is_draft_order||order.status!=='draft'||!sameOrder(order,c,s,{...row,draft:order.id})||
       !lines||lines.length!==1||lines[0].quantity!==1)block()
     if(await q().whereNull('draft').update({draft:order.id,line:lines[0].id})!==1)block()
   }
 })
}
async function execute({db,body,cartService,createDraft}){
 const s=seed()
 if(!enabled()||!validInput(body,s))block()
 const c=context(body.channel,s)
 await init(db)
 if(body.action!=='read'){
   const grant=await reserve(db,c,s,body)
   if(grant){
     const fixed={region_id:s.region,sales_channel_id:s.channel,currency_code:'ils',metadata:identity(c,grant.token)}
     if(body.action==='save'){
       await cartService.createCarts({...fixed,customer_id:c.shopper,
         items:[{title:'POS synthetic unit',variant_id:s.variant,quantity:c.qty,unit_price:1000}]})
     }else{
       await createDraft({...fixed,customer_id:c.customer,email:'client@example.invalid',
         status:'draft',is_draft_order:true,no_notification:true,items:[{variant_id:s.variant,quantity:1}]})
     }
   }
   await bind(db,c,s)
 }
 return read(db,c,s)
}
module.exports={enabled,validInput,execute,validForTender,context,identity,sameOrder,buyerMatches,paid}
