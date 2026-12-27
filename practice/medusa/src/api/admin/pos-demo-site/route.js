'use strict'
const {ContainerRegistrationKeys:K,Modules}=require('@medusajs/framework/utils')
const imports=require(process.cwd()+'/imported.js')
const site=require(process.cwd()+'/site.js')
const s=require(process.cwd()+'/seed.json')
exports.POST=async(req,res)=>{
 res.set('Cache-Control','private, no-store')
 if(!site.enabled()||req.auth_context?.actor_id!==s.user)return res.sendStatus(403)
 if(Object.keys(req.query||{}).length||!site.validInput(req.body,s))return res.sendStatus(400)
 try{
   const result=await site.execute({
     db:req.scope.resolve(K.PG_CONNECTION),body:req.body,cartService:req.scope.resolve(Modules.CART),
     createDraft:input=>imports.create(req.scope,input)
   })
   return res.json(result)
 }catch(e){
   if(e?.status!==409)console.error('POS-13 synthetic site operation held',e?.name||'Error',e?.code||'local')
   return res.sendStatus(409)
 }
}
