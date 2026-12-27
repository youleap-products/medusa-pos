// Disposable lab only. The shared basket hands one real Medusa draft to the existing POS.
const M = require('./manifest')
const s = require('./seed.json')
const {isDeepStrictEqual:eq}=require('node:util')
const enabled=()=>process.env.POS_SYNTHETIC_ONLY==='1'&&process.env.POS_DEMO_BOOKS==='1'&&process.env.POS_DEMO_LANES==='1'
const uuid=v=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v)
const table=(db,name='lane_handoffs')=>db.withSchema('qa_pos').table(name)
const reject=()=>{throw Object.assign(Error('Check the original handoff.'),{code:'LANE_HOLD'})}
const one=rows=>rows.length===1?rows[0]:null
const price=100000
const known=['self','kiosk','seller']
async function installed(db){
 return !!(await db.raw("select to_regclass('qa_pos.lane_handoffs') as tab")).rows[0].tab
}
async function ensure(db){
 if(await installed(db))return
 await db.transaction(async trx=>{
  await trx.raw('select pg_advisory_xact_lock(1965801)')
  await trx.raw(`create table if not exists qa_pos.lane_handoffs (
    ticket uuid primary key, lane text not null check(lane in ('self','kiosk','seller')),
    actor text not null, site text not null, shift_id uuid not null references qa_pos.shifts(id),
    amount integer not null check(amount=100000), customer text not null, variant text not null,
    offered timestamptz not null default clock_timestamp(), verified timestamptz, accepted timestamptz,
    station uuid, issuing timestamptz, draft text unique, line text unique, imported timestamptz,
    check ((station is null)=(issuing is null)), check((draft is null)=(imported is null)),
    check(accepted is null or verified is not null)
  )`)
 })
}
function correct(row){
 return row&&known.includes(row.lane)&&row.actor===s.user&&row.customer===s.customer&&row.variant===s.variant&&row.amount===price&&row.site===s.location
}
function approved(row){return correct(row)&&(row.lane!=='seller'||!!(row.verified&&row.accepted))}
function inScope(o,t){
 return o&&!o.deleted_at&&o.customer_id===s.customer&&o.region_id===s.region&&o.sales_channel_id===s.channel&&o.currency_code==='ils'&&o.metadata?.pos_demo_lane===t.ticket
}
const draftOrder=(o,t)=>inScope(o,t)&&o.is_draft_order&&o.status==='draft'
const openShift=(db,row)=>table(db,'shifts').where({clerk:s.user,site:s.location,station:'demo-01',...(row?{id:row.shift_id}:{})}).whereNull('closed').first()
async function validForTender(trx,draft,order){
 const o=await trx('order').where({id:draft}).first()
 if(!o)return false
 const tagged=!!o.metadata?.pos_demo_lane
 if(!await installed(trx))return !tagged
 const row=await table(trx).where({draft}).first()
 if(!row)return !tagged
 if(!enabled()||!approved(row)||!row.imported||!row.station||!draftOrder(o,row)||!await openShift(trx,row))return false
 const lines=[{id:row.line,quantity:1}]
 return order.id===draft&&order.customer_id===s.customer&&Number(order.total)*100===row.amount&&
   M.same(lines,M.fromMedusa(order.items,s))&&M.same(lines,await M.read(trx,o,s))
}
function view(t){
 return {ticket:t.ticket,lane:t.lane,amount:t.amount,location:t.site,clerk:t.actor,barcode:'00123456',quantity:1,
   state:t.draft?'imported':t.issuing?'checking':approved(t)?'ready':t.verified?'buyer':'seller'}
}
function verifyBody(v){
 if(!v||v.location!==s.location||!uuid(v.station))return false
 const common={location:s.location,station:v.station,action:v.action}
 if(v.action==='exitStatus')return Number.isSafeInteger(v.number)&&v.number>0&&eq(v,{...common,number:v.number})
 if(!uuid(v.ticket)||!known.includes(v.lane))return false
 const offer={...common,ticket:v.ticket,lane:v.lane,amount:price,barcode:'00123456',quantity:1}
 if(v.action==='share'||v.action==='status')return eq(v,offer)
 return ['verify','accept','import'].includes(v.action)&&eq(v,{...offer,confirm:true})
}
async function link(db,ticket,station,id){
 return db.transaction(async trx=>{
   const t=await table(trx).where({ticket,station}).forUpdate().first()
   if(!approved(t)||!await openShift(trx,t)||t.draft&&t.draft!==id)reject()
   const o=await trx('order').where({id}).first()
   if(!draftOrder(o,t))reject()
   const line=one(await M.read(trx,o,s)||[])
   if(line?.quantity!==1||t.line&&line.id!==t.line)reject()
   if(!t.draft)await table(trx).where({ticket}).update({draft:id,line:line.id,imported:trx.fn.now()})
   return {...view({...t,draft:id}),draft:id,number:Number(o.display_id)}
 })
}
async function run(db,v,create){
 if(!enabled()||!verifyBody(v))reject()
 await ensure(db)
 if(v.action==='exitStatus')return exitStatus(db,v.number)
 const {ticket,station,lane}=v
 const stage=await db.transaction(async trx=>{
   const shift=await openShift(trx)
   if(!shift)reject()
   if(v.action==='share'){
     await table(trx).insert({ticket,lane,site:s.location,actor:s.user,customer:s.customer,variant:s.variant,amount:price,shift_id:shift.id})
        .onConflict('ticket').ignore()
   }
   const row=await table(trx).where({ticket}).forUpdate().first()
   if(!correct(row)||row.lane!==lane||shift.id!==row.shift_id)reject()
   if(v.action==='status'||v.action==='share')return {reply:view(row)}
   if(v.action==='verify'||v.action==='accept'){
     if(lane!=='seller'||row.issuing||v.action==='accept'&&!row.verified)reject()
     const field=v.action==='verify'?'verified':'accepted'
     if(!row[field])await table(trx).where({ticket}).update({[field]:trx.fn.now()})
     return {reply:view({...row,[field]:true})}
   }
   if(!approved(row)||row.station&&row.station!==station)reject()
   if(row.issuing)return {lookup:true,id:row.draft}
   await table(trx).where({ticket}).update({station,issuing:trx.fn.now()})
   return {create:true}
 })
 if(stage.reply)return stage.reply
 if(stage.create){
   const id=await create({status:'draft',is_draft_order:true,no_notification:true,region_id:s.region,sales_channel_id:s.channel,customer_id:s.customer,
    currency_code:'ils',email:'client@example.invalid',metadata:{pos_demo_lane:ticket},items:[{variant_id:s.variant,quantity:1}]})
   return link(db,ticket,station,id)
 }
 // A missing workflow reply does not grant a second creation. Read the exact tagged draft.
 const existing=one(await db('order').whereRaw("metadata->>'pos_demo_lane'=?",[ticket]).whereNull('deleted_at').select('id'))
 if(!existing||stage.id&&stage.id!==existing.id)reject()
 return link(db,ticket,station,existing.id)
}
async function exitStatus(db,number){
 return db.transaction(async trx=>{
   const o=one(await trx('order').where({display_id:number}).whereNull('deleted_at').forUpdate())
   if(!o)reject()
   const t=await table(trx).where({draft:o.id,lane:'self'}).first()
   if(!correct(t)||!inScope(o,t)||!M.same([{id:t.line,quantity:1}],await M.read(trx,o,s)))reject()
   const base={...view(t),number,draft:o.id,state:'unpaid'}
   const reg=await table(trx,'register').where({order_id:o.id,actor:s.user}).first()
   if(!reg||!['paid','delivered'].includes(reg.state)||o.status!=='completed'||o.is_draft_order)return base
   const owner=await table(trx,'owners').where({draft:o.id,shift_id:t.shift_id,clerk:s.user}).first()
   if(!owner?.sealed||owner.review||owner.active||reg.amount!==price||reg.doc?.order!==o.id||
      reg.doc?.type!=='demo-only'||reg.doc.amount!==price||reg.doc.qty!==1||
      await trx('return').where({order_id:o.id}).whereNull('deleted_at').first())reject()
   const col=one(await trx('order_payment_collection as x').join('payment_collection as p','p.id','x.payment_collection_id')
    .where('x.order_id',o.id).whereNull('x.deleted_at').whereNull('p.deleted_at').select('p.*'))
   if(!col||col.status!=='completed'||col.currency_code!=='ils'||Number(col.refunded_amount)!==0||Number(col.captured_amount)*100!==price||Number(col.amount)*100!==price)reject()
   const p=one(await trx('payment').where({payment_collection_id:col.id}).whereNull('deleted_at'))
   if(!p||!p.captured_at||p.canceled_at||p.id!==reg.payment||p.provider_id!=='pp_system_default'||p.currency_code!=='ils'||Number(p.amount)*100!==price||
      await trx('refund').where({payment_id:p.id}).whereNull('deleted_at').first())reject()
   const cap=one(await trx('capture').where({payment_id:p.id}).whereNull('deleted_at'))
   const event=one(await trx('order_transaction').where({order_id:o.id}).whereNull('deleted_at'))
   if(!cap||Number(cap.amount)*100!==price||event?.reference_id!==cap.id||event.reference!=='capture'||event.currency_code!=='ils'||Number(event.amount)*100!==price)reject()
   const shipments=await trx('order_fulfillment as x').join('fulfillment as f','f.id','x.fulfillment_id')
     .where('x.order_id',o.id).whereNull('x.deleted_at').whereNull('f.deleted_at').select('f.*')
   if(!shipments.length&&reg.state==='paid')return {...base,state:'prepare'}
   const f=one(shipments)
   if(!f||f.location_id!==s.location||f.canceled_at||!await M.prepared(trx,f.id,[{id:t.line,quantity:1}],s))reject()
   if(reg.state==='delivered'&&f.delivered_at&&reg.doc.fulfillment===f.id)return {...base,state:'delivered'}
   if(reg.state!=='paid'||f.delivered_at)reject()
   return {...base,state:'exit',fulfillment:f.id}
 })
}
module.exports={enabled,verifyBody,validForTender,run}
