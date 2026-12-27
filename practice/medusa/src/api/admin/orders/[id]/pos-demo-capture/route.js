// No payment workflow is reachable through this endpoint. Only completion
// of the existing paid order is dispatched, once, after an explicit request.
const {ContainerRegistrationKeys:K}=require('@medusajs/framework/utils')
const {completeOrderWorkflow}=require('@medusajs/core-flows')
const C=require(process.cwd()+'/capture.js')
const s=require(process.cwd()+'/seed.json')
async function run(req,res,write){
 res.set('Cache-Control','private, no-store')
 if(!C.enabled()||req.auth_context?.actor_id!==s.user)return res.sendStatus(403)
 if(Object.keys(req.query).length||write&&(!req.body||req.body.confirm!==true))return res.sendStatus(400)
 const db=req.scope.resolve(K.PG_CONNECTION),sale=req.params.id
 const read=body=>db.transaction(trx=>C.admit(trx,sale,body))
 const proof=await read(write?req.body:null)
 if(!proof)return res.sendStatus(409)
 if(write&&req.body.action==='finish'&&proof.state==='closing'){
   await completeOrderWorkflow(req.scope).run({input:{orderIds:[sale]}})
   const result=await read(null)
   if(result?.state!=='completed')return res.sendStatus(409)
   return res.json(result)
 }
 return res.json(proof)
}
exports.GET=(req,res)=>run(req,res,false)
exports.POST=(req,res)=>run(req,res,true)
