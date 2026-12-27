const gate=require(process.cwd()+'/dispatch.js')
// Local synthetic orders only. The journal owns dispatch. The customer and
// the stock site are never supplied to a workflow from the request body.
const {ContainerRegistrationKeys:K}=require('@medusajs/framework/utils')
const flows=require('@medusajs/core-flows')
const s=require(process.cwd()+'/seed.json')
const R=require(process.cwd()+'/stock.js')
const allowed=req=>R.enabled()&&req.auth_context?.actor_id===s.user
const conflict=res=>res.status(409).json({message:'Verify the stock return before continuing.'})
exports.GET=async(req,res)=>{
 res.set('Cache-Control','private, no-store')
 if(!allowed(req))return res.sendStatus(403)
 const sale=req.params.id,db=req.scope.resolve(K.PG_CONNECTION)
 const query=Object.keys(req.query)
 if(query.length&&(query.length!==1||query[0]!=='attempt'||!R.validKey(req.query.attempt)))return res.sendStatus(400)
 const found=await db.transaction(async trx=>{
   const shift=await R.lock(trx,sale)
   if(!shift)return false
   return query.length?gate.status(trx,sale,shift,req.query.attempt):gate.view(trx,sale,shift)
 })
 if(found===false)return res.sendStatus(404)
 return found?res.json(found):conflict(res)
}
exports.POST=async(req,res)=>{
 res.set('Cache-Control','private, no-store')
 if(!allowed(req))return res.sendStatus(403)
 const sale=req.params.id,db=req.scope.resolve(K.PG_CONNECTION),body=req.body
 const stopping=['stop_request','stop_receive'].includes(body?.action)
 const original=stopping?{...body,action:body.action.slice(5)}:body
 if(!R.valid(original)||Object.keys(req.query).length)return res.sendStatus(400)
 const reply=()=>res.json({sale,id:body.id,recorded:true})
 let result
 try{
   if(stopping){
     const proof=await db.transaction(trx=>gate.stop(trx,sale,original))
     return proof?res.json({sale,id:body.id,stopped:true}):conflict(res)
   }
   result=await db.transaction(trx=>gate.admit(trx,sale,body))
   if(result?.waiting)result=await db.transaction(trx=>gate.issue(trx,sale,body))
 }catch(e){if(e.code==='23505')return conflict(res);throw e}
 if(!result)return conflict(res)
 if(result.done)return reply()
 const run=async(key,input)=>(await flows[key](req.scope).run({input})).result
 const {receive,lines:items}=result
 try{
   if(!receive){
     const created=await run('beginReturnOrderWorkflow',{order_id:sale,location_id:s.location,created_by:s.user,no_notification:true})
     const return_id=created.return_id
     if(created.order_id!==sale||!return_id||await R.patch(db,sale).where({request_id:body.id,state:'opening'}).whereNull('return_id')
       .update({return_id,updated:db.fn.now()})!==1)throw Error('Opening not verified')
     await run('requestItemReturnWorkflow',{return_id,items})
     await run('confirmReturnRequestWorkflow',{return_id,confirmed_by:s.user})
   }else{
     const return_id=result.returned
     await run('beginReceiveReturnWorkflow',{return_id})
     await run('receiveItemReturnRequestWorkflow',{return_id,items})
     await run('confirmReturnReceiveWorkflow',{return_id,confirmed_by:s.user})
   }
   if(await R.complete(db,sale,body,receive))return reply()
 }catch(e){console.error('Review stock return',e.code||e.name)}
 await R.patch(db,sale).where({state:receive?'receiving':'opening'})
   .update({state:'review',updated:db.fn.now()})
 return conflict(res)
}
