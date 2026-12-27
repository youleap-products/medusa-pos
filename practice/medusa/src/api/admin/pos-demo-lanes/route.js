const {ContainerRegistrationKeys:K}=require('@medusajs/framework/utils')
const imports=require(process.cwd()+'/imported.js')
const L=require(process.cwd()+'/lanes.js')
const s=require(process.cwd()+'/seed.json')
exports.POST=async(req,res)=>{
 res.set('Cache-Control','private, no-store')
 if(!L.enabled()||req.auth_context?.actor_id!==s.user)return res.sendStatus(403)
 if(Object.keys(req.query).length||!L.verifyBody(req.body))return res.sendStatus(400)
 try{
   const proof=await L.run(req.scope.resolve(K.PG_CONNECTION),req.body,async input=>{
     const {result}=await imports.create(req.scope,input)
     return result.id
   })
   return res.json(proof)
 }catch(e){
   if(e.code==='LANE_HOLD'||e.code==='23505')return res.sendStatus(409)
   throw e
 }
}
