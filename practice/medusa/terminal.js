// An isolated, transactional terminal emulator. No access to the card network.
// A physical device cannot share this transaction. It needs its own durable,
// pre-dispatch outbox, provider inquiry, enrollment and reconciliation.
const {isDeepStrictEqual:eq}=require('node:util')
const M=require('./manifest')
const s=require('./seed.json')
const enabled=()=>process.env.POS_SYNTHETIC_ONLY==='1'&&process.env.POS_DEMO_BOOKS==='1'&&process.env.POS_LAB_TERMINAL==='1'
const lane='register-01-mock'
const table=(trx,name)=>trx.withSchema('qa_pos').table(name)
const uuid=x=>typeof x==='string'&&/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/.test(x)
function ticket(t,shift) {
  return {
    draft:t.draft,attempt:t.id,operation:t.operation,ref:t.part.ref,amount:t.part.amount,
    original:t.part.uid??null,location:s.location,shift:shift.id,clerk:s.user,
    customer:s.customer,currency:'ils',terminal:lane
  }
}
async function verified(trx,record,shift,uid){
  if(!enabled()||!shift)return false
  const e=await table(trx,'terminal_events').where({attempt:record.id,uid,draft:record.draft,shift_id:shift.id,
    reference:record.part.ref,operation:record.operation,amount:record.part.amount}).first()
  return !!e&&eq(e.context,ticket(record,shift))
}
async function run(trx,draft,session,id,write){
  if(!enabled()||!uuid(session)||!uuid(id))return null
  const o=await trx('order').where({id:draft}).whereNull('deleted_at').forUpdate().first()
  const owner=await table(trx,'owners').where({draft,session,clerk:s.user,active:id,review:false,sealed:false,pending:false}).forUpdate().first()
  if(!o||!owner||o.status!=='draft'||!o.is_draft_order||o.version!==owner.version||o.customer_id!==s.customer||
     o.sales_channel_id!==s.channel||o.region_id!==s.region||o.currency_code!=='ils')return null
  const shift=await table(trx,'shifts').where({id:owner.shift_id,site:s.location,clerk:s.user,station:'demo-01'}).whereNull('closed').forUpdate().first()
  if(!shift||await table(trx,'draft_writes').where({draft}).first()||
     await trx('order_change').where({order_id:draft}).whereIn('status',['pending','requested']).whereNull('deleted_at').first())return null
  const scope=await M.scope(trx,o,s)
  if(!scope)return null
  const t=await table(trx,'attempts').where({draft,session,clerk:s.user,id}).forUpdate().first()
  if(!t||t.part.method!=='card'||!Number.isSafeInteger(t.part.amount)||t.part.amount<=0||
     !['reserved','unknown'].includes(t.state)||!M.matches(owner,await M.read(trx,o,scope,true)))return null
  const context=ticket(t,shift)
  if(write&&!eq(write,context))return null
  const existing=await table(trx,'terminal_events').where({attempt:id}).first()
  if(existing)return await verified(trx,t,shift,existing.uid)?{...context,uid:existing.uid,result:'approved'}:null
  // A status read cannot create an event. Never issue from 'unknown'.
  if(!write||t.state!=='reserved')return null
  const ref=t.part.ref,amount=t.part.amount
  let uid
  if(t.operation==='take'){
    if(ref!==id||context.original!==null||owner.parts.reduce((a,b)=>a+b.amount,0)+amount>owner.qty*M.unit(scope))return null
    const stock=await trx('inventory_level').where({location_id:s.location,inventory_item_id:scope.inventory}).whereNull('deleted_at').forUpdate().first()
    const held=await M.heldFor(trx,draft,scope)
    if(!await M.available(trx,stock,owner.lines,held,scope))return null
    uid='mock-uid-'+(await trx.raw("select nextval('qa_pos.mock_terminal_uid') n")).rows[0].n
  }else if(t.operation==='remove'){
    const take=await table(trx,'attempts').where({draft,session,clerk:s.user,id:ref,operation:'take',state:'approved'}).first()
    if(!take||!take.uid||take.uid!==context.original||take.part.amount!==amount||
       !owner.parts.some(p=>eq(p,t.part))||!await verified(trx,take,shift,take.uid))return null
    uid=take.uid
  }else return null
  await table(trx,'terminal_events').insert({attempt:id,draft,shift_id:shift.id,reference:ref,
    operation:t.operation,amount,uid,context:JSON.stringify(context)})
  return {...context,uid,result:'approved'}
}
module.exports={enabled,verified,run,ticket,lane,uuid}
