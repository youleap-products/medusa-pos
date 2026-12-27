const C=require(process.cwd()+'/capture.js')
const M=require(process.cwd()+'/manifest.js')
// Isolated, synthetic Medusa extension. A real processor must verify every tender independently.
const {Modules,ContainerRegistrationKeys:K}=require('@medusajs/framework/utils')
const flows=require('@medusajs/core-flows')
const s=require(process.cwd()+'/seed.json')
exports.POST=async(req,res)=>{
 const reject=(status)=>res.status(status).json({message:'Synthetic checkout could not be confirmed'})
 if(process.env.POS_SYNTHETIC_ONLY!=='1'||req.auth_context?.actor_id!==s.user)return reject(403)
 const id=req.params.id,parts=req.body?.tenders
 if(!Array.isArray(parts)||!parts.length||parts.length>8)return reject(400)
 const clean=[],references=new Set()
 for(const t of parts){
   if(!t||!['cash','card'].includes(t.method)||!Number.isSafeInteger(t.amount)||t.amount<=0)return reject(400)
   if(t.method==='card'){
     if(typeof t.caspit_uid!=='string'||!/^mock-uid-[0-9]+$/.test(t.caspit_uid)||references.has(t.caspit_uid))return reject(400)
     references.add(t.caspit_uid)
   }else if(t.caspit_uid!=null)return reject(400)
   clean.push({method:t.method,amount:t.amount,...(t.method==='card'?{uid:t.caspit_uid}:{})})
 }
 const c=req.scope,db=c.resolve(K.PG_CONNECTION)
 const order=await c.resolve(Modules.ORDER).retrieveOrder(id,{relations:['items','items.detail'],select:['id','is_draft_order','status','region_id','sales_channel_id','customer_id','total','currency_code','items.*','items.detail.*']})
 const scope=await M.scopeFor(db,id,s)
 if(!scope)return reject(409)
 const lines=M.fromMedusa(order.items,scope),amount=clean.reduce((v,t)=>v+t.amount,0),qty=M.units(lines)
 if(order.is_draft_order||order.status!=='pending'||order.region_id!==s.region||order.sales_channel_id!==s.channel||
    order.customer_id!==s.customer||order.currency_code!=='ils'||M.minor(order.total)!==amount||!Number.isSafeInteger(amount)||
    !lines||amount!==qty*M.unit(scope))return reject(409)
 const claim=()=>db.withSchema('qa_pos').table('register').where({order_id:id})
 try{
   await db.transaction(async trx=>{
     const current=await trx('order').where({id,status:'pending',is_draft_order:false,customer_id:s.customer,
       region_id:s.region,sales_channel_id:s.channel,currency_code:'ils'}).whereNull('deleted_at').forUpdate().first()
     if(!current||!M.same(lines,await M.read(trx,current,scope,true)))throw Object.assign(Error('Lines changed'),{code:'NOT_OWNER'})
     const q=()=>trx.withSchema('qa_pos').table('owners').where({draft:id,clerk:s.user})
     const owner=await q().forUpdate().first()
     if(!owner||owner.pending||owner.active||owner.review||!owner.sealed||!M.matches(owner,lines)||owner.session!==req.body.session||owner.parts.length!==clean.length||
       owner.parts.some((x,i)=>x.method!==clean[i].method || x.amount!==clean[i].amount ||
         x.uid!==clean[i].uid || x.ref!==parts[i].demoRef))throw Object.assign(Error('Owner mismatch'),{code:'NOT_OWNER'})
     await q().update({pending:true})
     await trx.withSchema('qa_pos').table('register').insert({order_id:id,state:'pending',amount,actor:s.user,parts:JSON.stringify(clean)})
     for(const uid of references)await trx.withSchema('qa_pos').table('receipts').insert({uid,order_id:id})
   })
 }catch(e){if(e.code==='23505'||e.code==='NOT_OWNER')return reject(409);throw e}
 try{
   const flow=async(name,input)=>(await flows[name](c).run({input})).result
   const missing=await M.unreserved(db,lines,scope)
   if(!missing)throw Error('reservation mismatch')
   if(missing.length)await flow('createReservationsWorkflow',{reservations:missing.map(line=>({
     line_item_id:line.id,inventory_item_id:scope.inventory,location_id:s.location,quantity:line.quantity,allow_backorder:false
   }))})
   if((await M.unreserved(db,lines,scope))?.length!==0)throw Error('unconfirmed reservations')
   // Admin draft edits create a payment collection. Reuse that exact record.
   // Creating another would show the order as partially captured after full payment.
   const collections=await db('order_payment_collection as oc')
      .join('payment_collection as pc','pc.id','oc.payment_collection_id')
      .where('oc.order_id',id).whereNull('oc.deleted_at').whereNull('pc.deleted_at').select('pc.*')
   const [col]=collections
   if(collections.length!==1||col.status!=='not_paid'||col.currency_code!=='ils'||
      M.minor(col.amount)!==amount||Number(col.captured_amount)||Number(col.authorized_amount)||
      await db('payment').where({payment_collection_id:col.id}).first())throw Error('collection mismatch')
   if(C.enabled())await db.transaction(trx=>C.bind(trx,id,col.id))
   const p=await flow('markPaymentCollectionAsPaid',{order_id:id,payment_collection_id:col.id})
   const row=await db('payment_collection').where({id:col.id}).first()
   if(p.provider_id!=='pp_system_default'||row.status!=='completed'||Number(row.captured_amount)*100!==amount)throw Error('payment mismatch')
   if(C.enabled()){
     if(!p.id||!await db.transaction(trx=>C.original(trx,id,'match',p.id)))throw Error('Verify capture')
   }else await claim().update({state:'paid',payment:p.id,doc:JSON.stringify({type:'demo-only',order:id,amount,qty,currency:'ils',...(lines.length>1?{lines}:{})})})
   return res.json({order_id:id,confirmed:true})
 }catch(e){await claim().where({state:'pending'}).update({state:'review'});console.error('qa-posting',e.message);return reject(409)}
}
