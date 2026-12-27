const M=require(process.cwd()+'/manifest.js')
const pickup = require(process.cwd()+'/pickup.json')
// This file belongs only in the disposable Medusa fixture. It serializes draft writes
// against the initial tender and prevents another register from mutating an owned sale.
const { randomUUID } = require('node:crypto')
const { defineMiddlewares } = require('@medusajs/framework/http')
const { ContainerRegistrationKeys: K } = require('@medusajs/framework/utils')
const s = require(process.cwd() + '/seed.json')

function protect(kind) {
  return async (req, res, next) => {
    const deny = status => res.status(status).json({message:'Synthetic checkout is locked. Reconcile before changing the cart.'})
    const clerk = req.auth_context?.actor_id
    if (process.env.POS_SYNTHETIC_ONLY !== '1' || clerk !== s.user) return deny(403)
    const db = req.scope.resolve(K.PG_CONNECTION)
    const draft = req.params.id
    const id = randomUUID()
    try {
      const allowed = await db.transaction(async trx => {
        const order = await trx('order').where({id:draft}).whereNull('deleted_at').forUpdate().first()
        if (!order) return 'missing'
        const state = await trx.withSchema('qa_pos').table('owners').where({draft}).first()
        if (kind === 'convert' && !state) return false
        if (state) {
          if (state.active || state.pending || state.review || state.session !== req.get('X-Pos-Demo-Session') ||
              clerk !== state.clerk || order.version !== state.version || order.customer_id !== s.customer ||
              order.status !== 'draft' || !order.is_draft_order) return false
          if (kind === 'convert') {
            const scope=await M.scope(trx,order,s)
            if (!scope || !state.sealed || !M.matches(state,await M.read(trx,order,scope,true))) return false
          } else if (kind === 'update') {
            const keys = Object.keys(req.body || {})
            if (state.sealed || !keys.length || keys.some(k => k !== 'shipping_address' && k !== 'billing_address')) return false
          } else return false
        }
        const inserted = await trx.withSchema('qa_pos').table('draft_writes').insert({draft,id})
          .onConflict('draft').ignore().returning('id')
        return inserted.length === 1
      })
      if (allowed === 'missing') return deny(404)
      if (!allowed) return deny(409)
      // Lost connection before finish stays fenced for reconciliation. Never expire a
      // write on the clock or release the marker of a different request.
      res.once('finish', () => {
        if (res.statusCode >= 500) return
        db.withSchema('qa_pos').table('draft_writes').where({draft,id}).del()
          .catch(() => console.error('Synthetic draft write requires review'))
      })
      return next()
    } catch (err) { return next(err) }
  }
}

// Reserve one attempt per sale before Medusa sees a fulfillment request.
// Only the verified handover route can confirm a preparation. A failed or
// missing response leaves the attempt locked across restarts.
async function beginPickup(req,res,next){
  if(process.env.POS_DEMO_BOOKS!=='1')return next()
  const clerk=req.auth_context?.actor_id
  if(clerk!==s.user||process.env.POS_SYNTHETIC_ONLY!=='1')return res.sendStatus(403)
  const sale=req.params.id
  const {items,location_id,shipping_option_id,no_notification}=req.body||{}
  if(location_id!==s.location||shipping_option_id!==pickup.id||no_notification!==true||
    Object.keys(req.body).some(k=>!['items','location_id','shipping_option_id','no_notification'].includes(k))||
    !M.canonical(items)||items.some(x=>!Number.isSafeInteger(x.quantity)||Object.keys(x).some(k=>!['id','quantity'].includes(k))))return res.sendStatus(400)
  try {
    const db=req.scope.resolve(K.PG_CONNECTION)
    const accepted=await db.transaction(async trx=>{
      const table=name=>trx.withSchema('qa_pos').table(name)
      const o=await trx('order').where({id:sale,status:'completed',customer_id:s.customer,region_id:s.region,
        sales_channel_id:s.channel,currency_code:'ils'}).whereNull('deleted_at').forUpdate().first()
      if(o?.metadata?.pos_shipping_option_id!==pickup.id)return false
      const scope=await M.scope(trx,o,s)
      if(!scope)return false
      const shift=await table('shifts').where({site:s.location,clerk}).whereNull('closed').forUpdate().first()
      if(!shift)return false
      const owner=await table('owners').where({draft:sale,shift_id:shift.id,clerk,sealed:true,pending:true,review:false}).first()
      const reg=await table('register').where({order_id:sale,actor:clerk,state:'paid'}).first()
      if(!owner||owner.active||!reg?.payment||reg.doc?.order!==sale||reg.doc.qty!==owner.qty||
         reg.doc.amount!==reg.amount||reg.amount!==owner.qty*M.unit(scope)||
         !M.matches(owner,items)||!M.matches(owner,await M.read(trx,o,scope,true))||
         (owner.lines.length>1&&!M.matches(owner,reg.doc.lines))||
         (await M.unreserved(trx,owner.lines,scope))?.length!==0||
         await trx('order_fulfillment').where({order_id:sale}).whereNull('deleted_at').first())return false
      return (await table('pickup_attempts').insert({sale,actor:clerk,location:s.location})
        .onConflict('sale').ignore().returning('sale')).length===1
    })
    if(!accepted)return res.sendStatus(409)
    return next()
  }catch(e){return next(e)}
}

// The optional books fixture supports a single complete return. Opening
// a return and closing the shift both lock the shift before inspecting its state.
async function beginReturn(req,res,next){
  if(process.env.POS_DEMO_RETURNS==='1')return res.sendStatus(403)
  if(process.env.POS_DEMO_BOOKS!=='1')return next()
  const clerk=req.auth_context?.actor_id
  if(clerk!==s.user||process.env.POS_SYNTHETIC_ONLY!=='1')return res.sendStatus(403)
  const {order_id:draft, location_id:site}=req.body||{}
  if(site!==s.location||typeof draft!=='string'||req.body.no_notification!==true)return res.sendStatus(400)
  const db=req.scope.resolve(K.PG_CONNECTION)
  const id=randomUUID()
  try {
    const ok=await db.transaction(async trx=>{
      const table=name=>trx.withSchema('qa_pos').table(name)
      const shift=await table('shifts').where({clerk,site}).whereNull('closed').forUpdate().first()
      if(!shift||!await table('owners').where({draft,clerk,shift_id:shift.id}).first()||
        !await table('register').where({order_id:draft,state:'delivered',actor:clerk}).first()||
        await trx('return').where({order_id:draft}).whereNull('deleted_at').first())return false
      return (await table('draft_writes').insert({draft,id}).onConflict('draft').ignore().returning('id')).length===1
    })
    if(!ok)return res.sendStatus(409)
    res.once('finish',()=>{
      if(res.statusCode<500)db.withSchema('qa_pos').table('draft_writes').where({draft,id}).del()
        .catch(()=>console.error('Return requires reconciliation'))
    })
    next()
  }catch(err){next(err)}
}
async function beginComplete(req,res,next){
 const C=require(process.cwd()+'/capture.js')
 if(!C.enabled())return next()
 if(req.auth_context?.actor_id!==s.user)return res.sendStatus(403)
 try{
   const db=req.scope.resolve(K.PG_CONNECTION)
   const ok=await db.transaction(trx=>C.original(trx,req.params.id,'finish'))
   return ok?next():res.sendStatus(409)
 }catch(err){return next(err)}
}
const onlyClerk=(req,res,next)=>process.env.POS_DEMO_RETURNS!=='1' && (process.env.POS_DEMO_BOOKS!=='1'||req.auth_context?.actor_id===s.user)?next():res.sendStatus(403)
const onlyDemoRefund=(req,res,next)=>process.env.POS_DEMO_BOOKS==='1'?res.sendStatus(403):next()

const entry = (suffix, methods, kind='mutate') => ({
  matcher:'/admin/draft-orders/:id'+suffix, methods, middlewares:[protect(kind)],
})
exports.default = defineMiddlewares({ routes:[
  {matcher:'/admin/orders/:id/complete',methods:['POST'],middlewares:[beginComplete]},
  {matcher:'/admin/orders/:id/fulfillments',methods:['POST'],middlewares:[beginPickup]},
  {matcher:'/admin/payments/:id/refund',methods:['POST'],middlewares:[onlyDemoRefund]},
  {matcher:'/admin/returns',methods:['POST'],middlewares:[beginReturn]},
  {matcher:'/admin/returns/*',methods:['POST','DELETE'],middlewares:[onlyClerk]},
  entry('', ['POST'], 'update'),
  entry('', ['DELETE']),
  entry('/convert-to-order', ['POST'], 'convert'),
  entry('/edit', ['POST','DELETE']),
  entry('/edit/*', ['POST','DELETE']),
  {matcher:'/admin/orders/:id/cancel', methods:['POST'],middlewares:[protect('cancel')]},
] })
