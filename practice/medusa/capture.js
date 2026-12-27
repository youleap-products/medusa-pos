// Isolated Medusa, one site and one synthetic SKU. No processor calls here.
const {isDeepStrictEqual:eq}=require('node:util')
const R=require('./stock')
const M=require('./manifest')
const {consistent}=require('./posted')
const s=require('./seed.json')
const pickup=require('./pickup.json')
const table=R.table
const enabled=()=>R.enabled()&&process.env.POS_DEMO_CAPTURE==='1'
const one=rows=>rows.length===1?rows[0]:null
const minor=x=>typeof x==='string'&&/^\d+(?:\.\d{1,2}0*)?$/.test(x)?Math.round(Number(x)*100):NaN
const reject=()=>{throw Object.assign(Error('Capture evidence incomplete'),{code:'NOT_OWNER'})}
const exact=(a,b)=>eq(a,b)
const selected=(o,id)=>o?.id===id&&!o.is_draft_order&&!o.deleted_at&&o.currency_code==='ils'&&o.customer_id===s.customer&&
 o.sales_channel_id===s.channel&&o.region_id===s.region&&o.metadata?.pos_shipping_option_id===pickup.id
async function posted(trx,sale,owner,reg){
 const tries=await table(trx,'attempts').where({draft:sale,session:owner.session,clerk:s.user})
 const receipts=await table(trx,'receipts').where({order_id:sale})
 return consistent(owner,reg,tries,receipts)
}
async function bind(trx,sale,collection){
 const shift=await R.lock(trx,sale)
 if(!shift||shift.closed)reject()
 const owner=await table(trx,'owners').where({draft:sale,clerk:s.user,shift_id:shift.id}).first()
 const reg=await table(trx,'register').where({order_id:sale,actor:s.user,state:'pending'}).first()
 const order=await trx('order').where({id:sale,status:'pending'}).forUpdate().first()
 const scope=await M.scope(trx,order,s)
 if(!scope)reject()
 const link=one(await trx('order_payment_collection').where({order_id:sale}).whereNull('deleted_at'))
 const pc=await trx('payment_collection').where({id:collection,status:'not_paid',currency_code:'ils'}).whereNull('deleted_at').first()
 if(!owner||owner.active||!owner.pending||!owner.sealed||owner.review||!reg||reg.payment||reg.doc||
    !selected(order,sale)||link?.payment_collection_id!==collection||minor(pc?.amount)!==reg.amount||
    !M.matches(owner,await M.read(trx,order,scope))||!await posted(trx,sale,owner,reg)||
    (await M.unreserved(trx,owner.lines,scope))?.length!==0||await trx('payment').where({payment_collection_id:collection}).first())reject()
 await table(trx,'capture_intents').insert({sale,collection,shift_id:shift.id,clerk:s.user,site:s.location,
   customer:s.customer,pickup:pickup.id,amount:reg.amount,lines:JSON.stringify(owner.lines),parts:JSON.stringify(owner.parts)})
}
async function inspect(trx,sale,shift){
 if(!shift||shift.closed)return null
 const i=await table(trx,'capture_intents').where({sale,shift_id:shift.id,clerk:s.user,site:s.location,customer:s.customer,pickup:pickup.id}).first()
 if(!i)return null
 const owner=await table(trx,'owners').where({draft:sale,shift_id:shift.id,clerk:s.user,sealed:true,pending:true,review:false}).first()
 const reg=await table(trx,'register').where({order_id:sale,actor:s.user}).first()
 const o=await trx('order').where({id:sale}).first()
 const scope=await M.scope(trx,o,s)
 if(!scope)return null
 if(!owner||owner.active||!reg||!selected(o,sale)||!['pending','completed'].includes(o.status)||
    !eq(owner.parts,i.parts)||!eq(owner.lines,i.lines)||!M.matches(owner,await M.read(trx,o,scope))||
    reg.amount!==i.amount||owner.qty*M.unit(scope)!==i.amount||!await posted(trx,sale,owner,reg)||
    (await M.unreserved(trx,owner.lines,scope))?.length!==0||
    await table(trx,'draft_writes').where({draft:sale}).first()||
    await table(trx,'pickup_attempts').where({sale}).first()||
    await table(trx,'refund_attempts').where({sale}).first()||
    await trx('order_fulfillment').where({order_id:sale}).whereNull('deleted_at').first()||
    await trx('return').where({order_id:sale}).whereNull('deleted_at').first()||
    await trx('order_change').where({order_id:sale}).whereIn('status',['pending','requested']).whereNull('deleted_at').first())return null
 const link=one(await trx('order_payment_collection').where({order_id:sale}).whereNull('deleted_at'))
 if(link?.payment_collection_id!==i.collection)return null
 const pc=await trx('payment_collection').where({id:i.collection,currency_code:'ils',status:'completed'}).whereNull('deleted_at').first()
 const p=one(await trx('payment').where({payment_collection_id:i.collection}).whereNull('deleted_at'))
 if(!pc||!p||p.canceled_at||!p.captured_at||p.created_at<i.created||p.captured_at<i.created||
    p.provider_id!=='pp_system_default'||p.currency_code!=='ils'||minor(pc.refunded_amount)!==0||
    await trx('refund').where({payment_id:p.id}).whereNull('deleted_at').first())return null
 const cap=one(await trx('capture').where({payment_id:p.id}).whereNull('deleted_at'))
 const t=one(await trx('order_transaction').where({order_id:sale}).whereNull('deleted_at'))
 const os=one(await trx('order_summary').where({order_id:sale,version:o.version}).whereNull('deleted_at'))
 if(!cap||!t||t.reference!=='capture'||t.reference_id!==cap.id||t.currency_code!=='ils'||
    !os||os.totals?.pending_difference==null||Number(os.totals.pending_difference)!==0||
    [pc.amount,pc.authorized_amount,pc.captured_amount,p.amount,cap.amount,t.amount,String(os.totals?.paid_total)]
     .some(x=>minor(x)!==i.amount))return null
 const lines=M.canonical(i.lines)
 const doc={type:'demo-only',order:sale,amount:i.amount,qty:owner.qty,currency:'ils',...(lines.length>1?{lines}:{})}
 if(i.recorded){
   if(reg.state!=='paid'||reg.payment!==p.id||!eq(reg.doc,doc))return null
 }else if(!['pending','review'].includes(reg.state)||reg.payment||reg.doc||i.completing)return null
 if(o.status==='completed'&&!i.completing)return null
 const state=o.status==='completed'?'completed':i.completing?'closing':i.recorded?'posted':'captured'
 const parts=owner.parts.map(({ref,method,amount})=>({ref,method,amount}))
 return {doc,proof:{sale,shift:shift.id,clerk:s.user,location:s.location,customer:s.customer,pickup:pickup.id,
  collection:i.collection,payment:p.id,capture:cap.id,amount:i.amount,parts,lines,state}}
}
async function admit(trx,sale,command,expectedPayment){
 const shift=await R.lock(trx,sale)
 const found=await inspect(trx,sale,shift)
 if(!found)return null
 const {state,...id}=found.proof
 if(expectedPayment&&id.payment!==expectedPayment)return null
 if(command&&(!['match','finish'].includes(command.action)||
    !exact(command,{...id,action:command.action,confirm:true})))return null
 if(!command)return found.proof
 const intent=()=>table(trx,'capture_intents').where({sale,shift_id:id.shift,collection:id.collection})
 if(command.action==='match'){
   if(state!=='captured')return found.proof
   const n=await table(trx,'register').where({order_id:sale,actor:s.user}).whereIn('state',['pending','review'])
     .whereNull('payment').whereNull('doc').update({state:'paid',payment:id.payment,doc:JSON.stringify(found.doc)})
   if(n!==1||await intent().whereNull('recorded').update({recorded:trx.fn.now()})!==1)reject()
   const after=await inspect(trx,sale,shift)
   if(!after||!eq(after.proof,{...id,state:'posted'}))reject()
   return after.proof
 }
 if(state==='completed')return found.proof
 if(state!=='posted'||await intent().whereNull('completing').update({completing:trx.fn.now()})!==1)return null
 return {...id,state:'closing'}
}
async function original(trx,sale,action,payment){
 const proof=await admit(trx,sale,null,payment)
 if(!proof)return false
 const {state,...id}=proof
 if(action==='finish'&&state!=='posted')return false
 const result=await admit(trx,sale,{...id,action,confirm:true},payment)
 return action==='finish'?result?.state==='closing':!!result
}
module.exports={enabled,bind,admit,original}
