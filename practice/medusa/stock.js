// The stock operation never calls a payment gateway or refund workflow.
// Compare order, payment and fulfillment evidence under the shift lock.
const M=require('./manifest')
const {consistent}=require('./posted')
const s=require('./seed.json')
const table=(trx,name)=>trx.withSchema('qa_pos').table(name)
const only=rows=>rows.length===1?rows[0]:null
const validKey=x=>typeof x==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x)
const enabled=()=>process.env.POS_SYNTHETIC_ONLY==='1'&&process.env.POS_DEMO_BOOKS==='1'&&process.env.POS_DEMO_RETURNS==='1'
const matches=(a,b)=>['sale','shift','clerk','customer','payment','fulfillment','location','amount'].every(k=>a[k]===b[k])&&M.same(a.lines,b.lines)
const hasEvents=async(trx,journal)=>{
 const events=await table(trx,'stock_events').where({sale:journal.sale})
 return events.length===(journal.receipt_id?2:1)&&events.some(x=>x.id===journal.request_id&&x.action==='request')&&
  (!journal.receipt_id||events.some(x=>x.id===journal.receipt_id&&x.action==='receive'))
}
// The optional proposal is constructed solely from stored records by the
// dedicated handover reader, before the final journal transaction.
async function inspect(trx,sale,shift,proposal){
 if(!shift||shift.clerk!==s.user||shift.site!==s.location||shift.station!=='demo-01')return null
 const owner=await table(trx,'owners').where({draft:sale,clerk:s.user,shift_id:shift.id,sealed:true,pending:true,review:false}).first()
 const scope=await M.scopeFor(trx,sale,s)
 if(!scope)return null
 const register=proposal??await table(trx,'register').where({order_id:sale,actor:s.user,state:'delivered'}).first()
 const doc=register?.doc
 if(!owner||owner.active||!register?.payment||doc?.type!=='demo-only'||doc.order!==sale||doc.location!==s.location||
    !doc.fulfillment||!doc.delivered_at||doc.currency!=='ils'||doc.qty!==owner.qty||
    doc.amount!==register.amount||register.amount!==owner.qty*M.unit(scope)||
    (owner.lines.length>1&&!M.matches(owner,doc.lines))||
    !proposal&&!await table(trx,'pickup_attempts').where({sale,status:'confirmed',actor:s.user,location:s.location,fulfillment_id:doc.fulfillment}).first()||
    !await M.prepared(trx,doc.fulfillment,owner.lines,scope))return null
 const attempts=await table(trx,'attempts').where({draft:sale,clerk:s.user,session:owner.session})
 const receipts=await table(trx,'receipts').where({order_id:sale})
 if(!consistent(owner,register,attempts,receipts))return null
 const saleRow=only((await trx.raw(`select o.id,o.version,pc.amount,pc.captured_amount,pc.refunded_amount,p.id as payment,
    os.totals->>'pending_difference' as balance, c.amount as captured, f.id as fulfillment
    from "order" o
    join order_summary os on os.order_id=o.id and os.version=o.version and os.deleted_at is null
    join order_payment_collection op on op.order_id=o.id and op.deleted_at is null
    join payment_collection pc on pc.id=op.payment_collection_id and pc.deleted_at is null and pc.currency_code='ils'
    join payment p on p.payment_collection_id=pc.id and p.provider_id='pp_system_default' and p.deleted_at is null and p.canceled_at is null
    join capture c on c.payment_id=p.id and c.deleted_at is null
    join order_fulfillment ofl on ofl.order_id=o.id and ofl.deleted_at is null
    join fulfillment f on f.id=ofl.fulfillment_id and f.deleted_at is null and f.canceled_at is null
    where o.id=? and o.status='completed' and o.deleted_at is null and o.currency_code='ils' and o.customer_id=?
      and o.sales_channel_id=? and o.region_id=? and f.location_id=? and f.delivered_at is not null`,
    [sale,s.customer,s.channel,s.region,s.location])).rows)
 if(!saleRow||saleRow.payment!==register.payment||saleRow.fulfillment!==doc.fulfillment||
    ['amount','captured_amount','captured'].some(k=>Number(saleRow[k])*100!==register.amount)||
    !M.matches(owner,await M.read(trx,saleRow,scope)))return null
 const lines=M.canonical(owner.lines)
 const context={sale,shift:shift.id,clerk:s.user,customer:s.customer,payment:register.payment,fulfillment:doc.fulfillment,
   location:s.location,lines,amount:register.amount}
 const journal=await table(trx,'stock_returns').where({sale}).first()
 if(journal&&(!matches(context,{...journal,shift:journal.shift_id})||!await hasEvents(trx,journal)))return null
 const records=await trx('return').where({order_id:sale}).whereNull('deleted_at')
 const edit=await trx('order_change').where({order_id:sale}).whereIn('status',['pending','requested']).whereNull('deleted_at').first()
 const detail=await trx('order_item').where({order_id:sale,version:saleRow.version}).whereNull('deleted_at')
 if(!M.same(lines,detail,'item_id')||detail.some(x=>Number(x.fulfilled_quantity)!==Number(x.quantity)||
   Number(x.delivered_quantity)!==Number(x.quantity)||Number(x.return_dismissed_quantity)!==0))return null
 const book={...context,closed:!!shift.closed,request:journal?.request_id??null,receipt:journal?.receipt_id??null,
  returned:journal?.return_id??null,state:'review'}
 const balance=saleRow.balance==null?NaN:Number(saleRow.balance)*100
 const moneyUnchanged=Number(saleRow.refunded_amount)===0&&!(await trx('refund').where({payment_id:register.payment}).whereNull('deleted_at').first())
 if(!journal){
   if(records.length||edit||!moneyUnchanged||balance!==0||detail.some(x=>Number(x.return_requested_quantity)||Number(x.return_received_quantity)))return null
   return {...book,state:'available'}
 }
 const r=only(records)
 if(!r||edit||r.id!==book.returned||r.location_id!==s.location||r.created_by!==s.user)return book
 const entries=await trx('return_item').where({return_id:r.id}).whereNull('deleted_at')
 if(!M.same(lines,entries,'item_id'))return book
 if(!book.receipt&&r.status==='requested'&&moneyUnchanged&&balance===-register.amount&&
    detail.every(x=>Number(x.return_requested_quantity)===Number(x.quantity)&&!Number(x.return_received_quantity))&&
    entries.every(x=>!Number(x.received_quantity)&&!Number(x.damaged_quantity))){
   if(journal.state==='requested')book.state='requested'
   else if(['opening','review'].includes(journal.state))book.state='match_request'
 }
 if(book.receipt&&r.status==='received'&&M.received(lines,entries)&&
    detail.every(x=>Number(x.return_received_quantity)===Number(x.quantity))){
   if(journal.state==='received')book.state='received'
   else if(['receiving','review'].includes(journal.state)&&moneyUnchanged&&balance===-register.amount)book.state='match_receive'
 }
 return book
}
async function lock(trx,sale){
 const h=await table(trx,'owners').where({draft:sale,clerk:s.user}).first()
 if(!h?.shift_id)return null
 return table(trx,'shifts').where({id:h.shift_id,clerk:s.user,site:s.location,station:'demo-01'}).forUpdate().first()
}
function valid(body){
 if(!body||Object.keys(body).sort().join(',')!=='action,amount,clerk,confirm,customer,fulfillment,id,lines,location,payment,request,returned,sale,shift')return false
 if(body.confirm!==true||!['request','receive','match_request','match_receive'].includes(body.action)||
    !validKey(body.id)||!validKey(body.shift)||!Number.isSafeInteger(body.amount)||body.amount<=0||
    !M.canonical(body.lines)||!body.lines.every(x=>Number.isSafeInteger(x.quantity)&&Object.keys(x).length===2))return false
 if(body.action==='request')return body.request===null&&body.returned===null
 return validKey(body.request)&&typeof body.returned==='string'&&body.returned.length>0&&
    ((body.action==='match_request')===(body.request===body.id))
}
const finished=(b,receive)=>receive?b.state==='received':['requested','received'].includes(b.state)
const reference=(b,receive)=>receive?b.receipt:b.request
const patch=(trx,sale)=>table(trx,'stock_returns').where({sale})
async function confirm(trx,b,receive){
 if(b.state!==(receive?'match_receive':'match_request'))return false
 return (await patch(trx,b.sale).whereIn('state',[receive?'receiving':'opening','review'])
   .where(receive?{receipt_id:b.receipt}:{request_id:b.request})
   .update({state:receive?'received':'requested',updated:trx.fn.now()}))===1
}
// The command id is unique across both operations. The losing caller can
// only re-read the final state. No workflow call is made from a retry.
async function claim(trx,sale,body){
 const shift=await lock(trx,sale)
 const b=await inspect(trx,sale,shift)
 if(!b||!matches(body,b))return null
 const receive=['receive','match_receive'].includes(body.action)
 const repair=body.action.startsWith('match_')
 if(body.action!=='request'&&(body.request!==b.request||body.returned!==b.returned))return null
 const event=await table(trx,'stock_events').where({id:body.id}).first()
 if(event){
   if(event.sale!==sale||event.action!==(receive?'receive':'request')||body.id!==reference(b,receive))return null
   if(finished(b,receive))return {done:true}
   if(!shift.closed&&repair&&await confirm(trx,b,receive))return {done:true}
   return null
 }
 if(repair||shift.closed||b.state!==(receive?'requested':'available'))return null
 if(receive){
   if(await patch(trx,sale).where({state:'requested'}).whereNull('receipt_id').update({
     state:'receiving',receipt_id:body.id,updated:trx.fn.now()})!==1)return null
 }else{
   await table(trx,'stock_returns').insert({sale,shift_id:shift.id,clerk:b.clerk,location:b.location,customer:b.customer,
     payment:b.payment,fulfillment:b.fulfillment,lines:JSON.stringify(b.lines),amount:b.amount,request_id:body.id,state:'opening'})
 }
 await table(trx,'stock_events').insert({sale,id:body.id,action:body.action})
 return {receive,lines:b.lines,returned:b.returned}
}
async function complete(db,sale,body,receive){
 return db.transaction(async trx=>{
   const shift=await lock(trx,sale)
   if(!shift||shift.closed)return false
   const b=await inspect(trx,sale,shift)
   if(!b||!matches(body,b)||reference(b,receive)!==body.id)return false
   return finished(b,receive)||await confirm(trx,b,receive)
 })
}
module.exports={validKey,matches,inspect,enabled,lock,valid,claim,complete,patch,table}
