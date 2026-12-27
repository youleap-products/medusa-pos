const {ContainerRegistrationKeys:K}=require('@medusajs/framework/utils')
const s=require(process.cwd()+'/seed.json')
const manager=require(process.cwd()+'/manager.js')
exports.POST=async(req,res)=>{
  res.set('Cache-Control','no-store, private')
  if(!manager.enabled()||req.auth_context?.actor_id!==s.user)return res.sendStatus(403)
  if(Object.keys(req.query).length||!req.body)return res.sendStatus(400)
  const session=req.get('X-Pos-Demo-Session')
  const db=req.scope.resolve(K.PG_CONNECTION)
  const result=await db.transaction(trx=>manager.run(trx,req.params.id,session,req.body))
  if(!result)return res.sendStatus(409)
  return res.json(result)
}
