const dispatch=require(process.cwd()+'/dispatch.js')
const R=require(process.cwd()+'/stock.js')
const M=require(process.cwd()+'/manifest.js')
// Optional, single-site accounting fixture only. No real cash counts or policy.
const {ContainerRegistrationKeys:K}=require('@medusajs/framework/utils')
const s=require(process.cwd()+'/seed.json')
const {inspect}=require(process.cwd()+'/refund-book.js')
const scope=req=>process.env.POS_SYNTHETIC_ONLY==='1' && process.env.POS_DEMO_BOOKS==='1' && req.auth_context?.actor_id===s.user
const money=n=>Number.isSafeInteger(n)&&n>=0&&n<=100000000
const {randomUUID}=require('node:crypto')
const uuid=id=>typeof id==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
const sameTotals=(a,b)=>a && typeof a==='object' && !Array.isArray(a) &&
  Object.keys(a).length===Object.keys(b).length && Object.entries(b).every(([key,v])=>a[key]===v)
const fields=({id,opening,counted,totals,closed,opened,report,station})=>({
  id,opening,counted,totals,closed:!!closed,openedAt:opened,closedAt:closed,report,station
})
const table=(trx,name)=>trx.withSchema('qa_pos').table(name)
const latest=trx=>table(trx,'shifts').where({site:s.location,clerk:s.user,station:'demo-01'}).orderBy('seq','desc').forUpdate().first()
const variance=(trx,id)=>table(trx,'variances').where({shift_id:id}).orderBy('seq','desc')
   .select('id','expected','counted','reason','recorded').first()
const reply=(res,shift)=>res.json({clerk:s.user,location:s.location,station:'demo-01',currency:'ils',shift})
async function summary(trx,shift){
 const rows=await trx.raw(`
   select h.draft,o.version,h.line,h.lines,h.qty,h.active,h.review,h.parts,r.state,r.amount,r.payment, o.status,pc.captured_amount,pc.refunded_amount,
     p.provider_id,pc.currency_code,pc.id as collection,o.customer_id,o.sales_channel_id,o.region_id,
     a.status as preparation,a.fulfillment_id,a.actor as preparer,a.location as site,r.actor,r.doc,r.parts as posted,
     (select count(*)::int from order_payment_collection op where op.order_id=h.draft and op.deleted_at is null and op.payment_collection_id=pc.id) as linked,
     (select count(*)::int from capture c where c.payment_id=p.id and c.deleted_at is null and c.amount*100=r.amount) as captured,
     (select count(*)::int from refund f where f.payment_id=p.id and f.deleted_at is null) as credited,
     (select sum(t.amount)*100 from order_transaction t where t.order_id=h.draft and t.deleted_at is null) as net,
     os.totals->>'pending_difference' balance,
     exists(select from "return" t where t.order_id=h.draft and t.deleted_at is null and t.status not in ('received','canceled')) as returning,
     exists(select from qa_pos.draft_writes w where w.draft=h.draft) as writing
   from qa_pos.owners h
   left join qa_pos.pickup_attempts a on a.sale=h.draft
   left join qa_pos.register r on r.order_id=h.draft
   left join "order" o on o.id=h.draft and o.deleted_at is null
   left join order_summary os on os.order_id=o.id and os.version=o.version and os.deleted_at is null
   left join payment p on p.id=r.payment and p.canceled_at is null and p.deleted_at is null
   left join payment_collection pc on pc.id=p.payment_collection_id and pc.deleted_at is null
   where h.shift_id=?`,[shift.id])
 const credits=await trx.withSchema('qa_pos').table('refund_attempts').where({shift_id:shift.id})
 const totals={sales:0,cash:0,card:0,cashRefund:0,cardRefund:0,unresolved:0,expected:shift.opening}
 for(const row of rows.rows){
   if(row.active||row.review||row.status!=='completed'||!['paid','delivered'].includes(row.state)||!row.payment||
      row.actor!==s.user||row.customer_id!==s.customer||row.sales_channel_id!==s.channel||row.region_id!==s.region||
      row.linked!==1||row.captured!==1||row.provider_id!=='pp_system_default'||row.currency_code!=='ils'||
      row.doc?.type!=='demo-only'||row.doc.order!==row.draft||row.doc.amount!==row.amount||
      !Array.isArray(row.posted)||row.posted.length!==row.parts.length||
      !row.parts.every((v,i)=>v.method===row.posted[i].method&&v.amount===row.posted[i].amount&&v.uid===row.posted[i].uid)||
      Number(row.captured_amount)*100!==row.amount||row.parts.reduce((n,t)=>n+t.amount,0)!==row.amount){
     totals.unresolved++
     continue
   }
   const order={id:row.draft,version:row.version}
   const scope=await M.scope(trx,order,s)
   if(!scope||!M.matches(row,await M.read(trx,order,scope))||row.doc.qty!==row.qty||row.amount!==row.qty*M.unit(scope)||
      (row.lines.length>1&&!M.matches(row,row.doc.lines))||
      (row.preparation&&row.state!=='delivered')||
      (row.state==='delivered'&&(row.preparation!=='confirmed'||row.fulfillment_id!==row.doc.fulfillment||
         row.preparer!==s.user||row.site!==s.location||!await M.prepared(trx,row.fulfillment_id,row.lines,scope)))){
     totals.unresolved++
     continue
   }
   if(R.enabled()&&row.state==='delivered'){
     const stock=await dispatch.view(trx,row.draft,shift)
     if(!stock||!['available','received'].includes(stock.state))totals.unresolved++
   }
   totals.sales++
   for(const t of row.parts)totals[t.method]+=t.amount
   const refunds=credits.filter(x=>x.sale===row.draft&&x.state==='refunded')
   // Net amounts and counts alone miss a swap of two equal-value refunds.
   // Cross-check each payment, tender, return and order entry before closing.
   if(refunds.length){
     const book=await inspect(trx,row.draft,shift)
     if(!book||book.history.length!==refunds.length)totals.unresolved++
     else for(const receipt of book.history)totals[receipt.method+'Refund']+=receipt.amount
   }
   const refunded=refunds.reduce((n,x)=>n+x.amount,0)
   if(row.credited!==refunds.length||row.net==null||Number(row.net)!==row.amount-refunded||row.writing||row.returning||row.balance==null||Number(row.balance)!==0||
      Math.round(Number(row.refunded_amount)*100)!==refunded)totals.unresolved++
 }
 for(const t of credits){
   if(t.state!=='refunded'||!rows.rows.some(row=>row.draft===t.sale))totals.unresolved++
 }
 totals.expected+=totals.cash-totals.cashRefund
 return totals
}
exports.GET=async(req,res)=>{
 res.set('Cache-Control','private, no-store')
 if(!scope(req))return res.sendStatus(403)
 const db=req.scope.resolve(K.PG_CONNECTION)
 // Explicit historical lookup. Never let an unrecognized report fall back
 // to the current shift, or use a recomputation as a replacement for a report.
 if(Object.keys(req.query).length){
   const byReport=Object.hasOwn(req.query,'report')
   const byOpenShift=Object.hasOwn(req.query,'before')
   const id=byReport?req.query.report:req.query.before
   if(Object.keys(req.query).length!==1||!(byReport||byOpenShift)||!uuid(id))return res.sendStatus(400)
   const record=await db.transaction(async trx=>{
     await trx.raw('set transaction isolation level repeatable read, read only')
     const shifts=()=>table(trx,'shifts').where({site:s.location,clerk:s.user,station:'demo-01'})
     let row
     if(byReport)row=await shifts().where({report:id}).whereNotNull('closed').first()
     else{
       const active=await shifts().orderBy('seq','desc').first()
       // Never silently switch the register to another active shift.
       if(!active||active.closed||active.id!==id)return null
       row=await shifts().where('seq','<',active.seq).orderBy('seq','desc').first()
       if(!row)return active.previous==null?{before:id,shift:null}:null
       if(!row.report||row.id!==active.previous||!row.closed||row.closed>active.opened)return null
     }
     if(!row)return null
     const previous=await shifts().where('seq','<',row.seq).orderBy('seq','desc').first()
     const totals=await summary(trx,row)
     const linked=(previous?.id??null)===row.previous&&(!previous||!!previous.closed&&previous.closed<=row.opened)
     const matched=linked&&row.opened<=row.closed&&totals.unresolved===0&&
       sameTotals(row.totals,totals)&&row.counted===totals.expected
     return {...(byOpenShift?{before:id}:{}),shift:fields(row),previous:previous?.report??null,matched,recomputed:totals}
   })
   if(!record)return res.sendStatus(404)
   return res.json({...record,clerk:s.user,location:s.location,station:'demo-01',currency:'ils'})
 }
 const snapshot=await db.transaction(async trx=>{
  const shift=await latest(trx)
  if(!shift)return null
  const discrepancy=await variance(trx,shift.id)
  return {...fields(shift),variance:discrepancy??null,totals:shift.closed?shift.totals:await summary(trx,shift)}
 })
 return reply(res,snapshot)
}
exports.POST=async(req,res)=>{
 res.set('Cache-Control','private, no-store')
 if(!scope(req))return res.sendStatus(403)
 const {clerk,location,station,action,amount,id,confirm,previous,seen,varianceId,reason,note}=req.body||{}
 if(location!==s.location||clerk!==s.user||station!=='demo-01'||confirm!==true||!money(amount)||!uuid(id)||
    !['open','close','variance'].includes(action))return res.sendStatus(400)
 if(action==='open'&&previous!==null&&!uuid(previous))return res.sendStatus(400)
 if(action==='variance'&&(!uuid(note)||!['cash_change','recount','unexplained'].includes(reason)))return res.sendStatus(400)
 const db=req.scope.resolve(K.PG_CONNECTION)
 try{
  const result=await db.transaction(async trx=>{
   // Serialize opening with closing, including when no prior shift exists.
   const locationRow=await trx('stock_location').where({id:location}).whereNull('deleted_at').forUpdate().first()
   if(!locationRow)return null
   const shifts=()=>table(trx,'shifts')
   const current=await latest(trx)
   if(action==='open'){
    if(current?.id===id)return !current.closed&&current.opening===amount&&current.previous===previous?fields(current):null
    if((current&&!current.closed)||(current?.id??null)!==previous)return null
    const [row]=await shifts().insert({id,previous,clerk,station,site:location,opening:amount,opened:trx.raw('clock_timestamp()')}).returning('*')
    return fields(row)
   }
   if(!current||current.id!==id)return null
   const last=await variance(trx,id)
   if(action==='variance'&&last?.id===note){
     return !current.closed&&last.counted===amount&&last.reason===reason&&sameTotals(seen,await summary(trx,current))?
       {...fields(current),variance:last}:null
   }
   if((last?.id??null)!==varianceId)return null
   if(current.closed)return action==='close'&&current.counted===amount&&sameTotals(seen,current.totals)?fields(current):null
   const totals=await summary(trx,current)
   if(totals.unresolved||!sameTotals(seen,totals))return null
   if(action==='variance'){
     if(amount===totals.expected)return null
     await table(trx,'variances').insert({id:note,shift_id:id,actor:clerk,counted:amount,expected:totals.expected,reason})
     return {...fields(current),variance:await variance(trx,id)}
   }
   if(totals.expected!==amount)return null
   const [row]=await shifts().where({id}).whereNull('closed').update({
      counted:amount,totals:JSON.stringify(totals),closed:trx.raw('clock_timestamp()'),report:randomUUID()
   }).returning('*')
   return fields(row)
  })
  if(!result)return res.sendStatus(409)
  return reply(res,result)
 }catch(err){if(err.code==='23505')return res.sendStatus(409);throw err}
}
