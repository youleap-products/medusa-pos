// Evidence-only recovery for a synthetic delivery already recorded by Medusa.
// This route has no workflow, stock mutation or payment client.
const {ContainerRegistrationKeys:K}=require('@medusajs/framework/utils')
const R=require(process.cwd()+'/stock.js')
const M=require(process.cwd()+'/manifest.js')
const s=require(process.cwd()+'/seed.json')
const pickup=require(process.cwd()+'/pickup.json')
const permitted=req=>R.enabled()&&req.auth_context?.actor_id===s.user
async function snapshot(trx,sale,shift){
 if(!shift||shift.closed)return null
 const reg=await R.table(trx,'register').where({order_id:sale,actor:s.user}).first()
 const attempt=await R.table(trx,'pickup_attempts').where({sale,actor:s.user,location:s.location}).first()
 const completed=reg?.state==='delivered'
 if(!reg?.doc||!attempt)return null
 if(!completed&&(!['review','delivering'].includes(reg.state)||attempt.status!=='pending'||attempt.fulfillment_id||
    reg.doc.delivered_at||reg.doc.location||reg.doc.fulfillment))return null
 const order=await trx('order').where({id:sale}).whereNull('deleted_at').first()
 if(order?.metadata?.pos_shipping_option_id!==pickup.id)return null
 const items=await trx('order_fulfillment as o').join('fulfillment as f','f.id','o.fulfillment_id')
   .where({'o.order_id':sale}).whereNull('o.deleted_at').whereNull('f.deleted_at').select('f.*')
 const f=items[0]
 if(items.length!==1||!f.delivered_at||f.canceled_at||f.shipping_option_id!==pickup.id||f.location_id!==s.location||
    f.delivered_at<attempt.created_at)return null
 const delivered=f.delivered_at.toISOString()
 if(completed&&reg.doc.delivered_at!==delivered)return null
 const proposal={...reg,doc:{...reg.doc,fulfillment:f.id,location:f.location_id,delivered_at:delivered}}
 const scope=await M.scope(trx,order,s)
 if(!scope)return null
 const book=await R.inspect(trx,sale,shift,completed?undefined:proposal)
 if(!book||book.state!=='available'||book.fulfillment!==f.id||book.payment!==reg.payment||
    !M.same(book.lines,await M.unreserved(trx,book.lines,scope))||
    await R.table(trx,'stock_dispatch').where({sale,state:'waiting'}).first())return null
 const moves=await trx('order_change_action').where({order_id:sale,action:'DELIVER_ITEM'}).whereNull('deleted_at')
 if(moves.some(x=>x.reference_id!==f.id)||
   !M.same(book.lines,moves.map(x=>x.details),'reference_id'))return null
 const {state,request,receipt,returned,closed,...identity}=book
 return {doc:proposal.doc,proof:{...identity,delivered,state:completed?'matched':'recorded'}}
}
function matches(body,b){
 return body&&Object.keys(body).sort().join(',')==='amount,clerk,confirm,customer,delivered,fulfillment,lines,location,payment,sale,shift'&&
   body.confirm===true&&body.delivered===b.delivered&&R.matches(body,b)&&
   body.lines.every(line=>Number.isSafeInteger(line.quantity)&&Object.keys(line).length===2)
}
async function run(req,res,write){
 res.set('Cache-Control','private, no-store')
 if(!permitted(req))return res.sendStatus(403)
 if(Object.keys(req.query).length)return res.sendStatus(400)
 const sale=req.params.id,db=req.scope.resolve(K.PG_CONNECTION)
 const proof=await db.transaction(async trx=>{
   const shift=await R.lock(trx,sale)
   const found=await snapshot(trx,sale,shift)
   if(!found)return null
   if(!write)return found.proof
   if(!matches(req.body,found.proof))return null
   if(found.proof.state==='matched')return found.proof
   const n=await R.table(trx,'pickup_attempts').where({sale,actor:s.user,status:'pending',location:s.location}).whereNull('fulfillment_id')
      .update({status:'confirmed',fulfillment_id:found.proof.fulfillment})
   if(n!==1)throw Error('Demo pickup record changed')
   const m=await R.table(trx,'register').where({order_id:sale,actor:s.user,payment:found.proof.payment})
      .whereIn('state',['delivering','review']).update({state:'delivered',doc:JSON.stringify(found.doc)})
   const done=m===1?await snapshot(trx,sale,shift):null
   if(done?.proof.state!=='matched'||!matches(req.body,done.proof))throw Error('Delivery verification rolled back')
   return done.proof
 })
 return proof?res.json(proof):res.sendStatus(409)
}
exports.GET=(req,res)=>run(req,res,false)
exports.POST=(req,res)=>run(req,res,true)
