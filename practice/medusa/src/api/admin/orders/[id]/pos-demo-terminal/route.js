const {ContainerRegistrationKeys:K}=require('@medusajs/framework/utils')
const s=require(process.cwd()+'/seed.json')
const T=require(process.cwd()+'/terminal.js')
async function run(req,res,write){
  res.set('Cache-Control','no-store, private')
  if(!T.enabled()||req.auth_context?.actor_id!==s.user)return res.sendStatus(403)
  const session=req.get('X-Pos-Demo-Session'),id=req.get('X-Pos-Terminal-Attempt')
  if(!T.uuid(id)||!T.uuid(session)||Object.keys(req.query).length||(write&&!req.body))return res.sendStatus(400)
  const db=req.scope.resolve(K.PG_CONNECTION)
  try{
    const event=await db.transaction(trx=>T.run(trx,req.params.id,session,id,write?req.body:null))
    if(!event)return res.sendStatus(409)
    return res.json(event)
  }catch(e){if(e.code==='23505')return res.sendStatus(409);throw e}
}
exports.POST=(req,res)=>run(req,res,true)
exports.GET=(req,res)=>run(req,res,false)
