// Disposable synthetic lab only. A payment can be issued exclusively by the
// winner of a fresh insert. Restart, review and readback never issue a payment.
const {ContainerRegistrationKeys:K,Modules}=require('@medusajs/framework/utils')
const s=require(process.cwd()+'/seed.json')
const {table,note,inspect}=require(process.cwd()+'/refund-book.js')
const uuid=x=>typeof x==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(x)
const allowed=req=>process.env.POS_SYNTHETIC_ONLY==='1' && process.env.POS_DEMO_BOOKS==='1' &&
  req.auth_context?.actor_id===s.user
const lock=(trx,id)=>table(trx,'shifts').where({id,clerk:s.user,site:s.location,station:'demo-01'}).forUpdate().first()
const conflict=res=>res.status(409).json({message:'Read the refund record before continuing.'})

exports.GET=async(req,res)=>{
  res.set('Cache-Control','private, no-store')
  if(!allowed(req))return res.sendStatus(403)
  const sale=req.params.id
  const db=req.scope.resolve(K.PG_CONNECTION)
  const owner=await table(db,'owners').where({draft:sale,clerk:s.user}).first()
  if(!owner?.shift_id)return res.sendStatus(404)
  const book=await db.transaction(async trx=>inspect(trx,sale,await lock(trx,owner.shift_id)))
  return book?res.json(book):conflict(res)
}

// Once the isolated payment service has created a named refund, its matching
// order entry can be completed separately. This routine has NO payment client.
async function finalize(db,orders,sale,request,repair){
  const {id,shift,amount}=request
  return db.transaction(async trx=>{
    const current=await lock(trx,shift)
    if(!current||current.closed)return false
    const read=()=>inspect(trx,sale,current)
    let book=await read()
    if(!book)return false
    if(book.history.some(x=>x.id===id))return true
    const p=book.pending
    if(!p||p.id!==id||!p.refund||!['credited','posted'].includes(p.state))return false
    if(p.state==='credited'){
      // Use Medusa's own order service. Its committed entry is visible on
      // the next read, even if this separate journal transaction is lost.
      const ref={order_id:sale,reference:'refund',reference_id:p.refund}
      if((await orders.listOrderTransactions(ref)).length)return false
      await orders.addOrderTransactions([{...ref,currency_code:'ils',amount:-amount/100}])
      book=await read()
      if(book?.pending?.state!=='posted'||book.pending.id!==id||book.pending.refund!==p.refund)return false
    }
    const changed=await table(trx,'refund_attempts').where({id,sale,shift_id:shift})
      .whereIn('state',['pending','review']).update({state:'refunded',refund_id:p.refund,reconciled:repair})
    if(changed!==1||!(await read())?.history.some(x=>x.id===id))throw Error('Inconsistent demo journal')
    return true
  })
}
exports.POST=async(req,res)=>{
  res.set('Cache-Control','private, no-store')
  if(!allowed(req))return res.sendStatus(403)
  const data=req.body||{}
  const {id,shift,part,amount,prior,location,confirm,action='refund'}=data
  const sale=req.params.id
  const repair=action==='reconcile'
  if(!uuid(id)||!uuid(shift)||!uuid(part)||location!==s.location||confirm!==true||
     !Number.isSafeInteger(amount)||amount<=0||!Number.isSafeInteger(prior)||prior<0||
     (!repair&&action!=='refund'))return res.sendStatus(400)
  const db=req.scope.resolve(K.PG_CONNECTION)
  const reply=()=>res.json({id,sale,part,amount,confirmed:true})
  let guard
  try{
    guard=await db.transaction(async trx=>{
      const current=await lock(trx,shift)
      const book=await inspect(trx,sale,current)
      if(!book)return null
      // The order screen pins its preview to the order, payment, stock return,
      // cashier, tender, and prior journal revision. Reject a stale review.
      const actionKeys=['sale','payment','returned','customer','clerk','method','seen','receipt']
      if(actionKeys.some(k=>Object.hasOwn(data,k))){
        const recordedIndex=book.history.findIndex(x=>x.id===id)
        const revision=recordedIndex<0?book.history.length:recordedIndex
        const proof=recordedIndex<0?book.pending:book.history[recordedIndex]
        if(data.sale!==sale||data.payment!==book.payment||data.returned!==book.returned||
            data.customer!==book.customer||data.clerk!==book.clerk||data.seen!==revision||
            data.method!==book.parts.find(x=>x.ref===part)?.method||
            (repair?(!proof?.refund||data.receipt!==proof.refund):data.receipt!==null))return null
      }
      const known=await table(trx,'refund_attempts').where({id}).first()
      if(known){
        if(known.sale!==sale||known.shift_id!==shift||known.actor!==s.user||known.part!==part||
            known.amount!==amount||known.prior!==prior)return null
        if(known.state==='refunded')return {replay:true}
        if(repair&&!book.closed&&book.pending?.id===id&&book.pending.refund)return {reconcile:true}
        return null
      }
      if(repair||book.closed||book.pending||amount>book.balance)return null
      const source=book.parts.find(x=>x.ref===part)
      if(!source||source.refunded!==prior||amount+prior>source.amount)return null
      await table(trx,'refund_attempts').insert({id,sale,part,amount,prior,method:source.method,actor:s.user,
            shift_id:shift,payment:book.payment,return_id:book.returned})
      return {payment:book.payment}
    })
  }catch(err){if(err.code==='23505')return conflict(res);throw err}
  if(!guard)return conflict(res)
  if(guard.replay)return reply()
  try{
    if(!guard.reconcile){
      await req.scope.resolve(Modules.PAYMENT).refundPayment({
        payment_id:guard.payment,amount:amount/100,created_by:s.user,note:note(id)
      })
    }
    if(await finalize(db,req.scope.resolve(Modules.ORDER),sale,data,repair))return reply()
  }catch(err){
    console.error('Demo refund needs review',err.code||err.name)
  }
  await table(db,'refund_attempts').where({id,state:'pending'}).update({state:'review'})
  return conflict(res)
}
