// A read of the original journal only. This printer fixture is for the pre-handover sale.
const {ContainerRegistrationKeys:K}=require('@medusajs/framework/utils')
const s=require(process.cwd()+'/seed.json')
const T=require(process.cwd()+'/terminal.js')
const C=require(process.cwd()+'/capture.js')
exports.GET=async(req,res)=>{
  res.set('Cache-Control','private, no-store')
  if(!T.enabled()||!C.enabled()||req.auth_context?.actor_id!==s.user)return res.sendStatus(403)
  if(Object.keys(req.query).length)return res.sendStatus(400)
  const sale=req.params.id
  const db=req.scope.resolve(K.PG_CONNECTION)
  const original=await db.transaction(async trx=>{
    const proof=await C.admit(trx,sale,null)
    if(proof?.state!=='completed')return null
    const row=await trx.withSchema('qa_pos').table('register')
      .where({order_id:sale,actor:s.user,payment:proof.payment,state:'paid'}).first()
    if(!row?.doc||row.doc.type!=='demo-only'||row.doc.order!==sale||row.doc.amount!==proof.amount)return null
    return {type:row.doc.type,sale,amount:proof.amount,currency:row.doc.currency,quantity:row.doc.qty,
      location:proof.location,clerk:proof.clerk,customer:proof.customer}
  })
  return original?res.json(original):res.sendStatus(409)
}
