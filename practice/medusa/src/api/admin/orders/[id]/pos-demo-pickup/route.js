const M=require(process.cwd()+'/manifest.js')
// This route exists in the disposable local test backend only.
const { ContainerRegistrationKeys: K } = require('@medusajs/framework/utils')
const { markOrderFulfillmentAsDeliveredWorkflow } = require('@medusajs/core-flows')
const s = require(process.cwd()+'/seed.json')
const pickup = require(process.cwd()+'/pickup.json')

exports.POST = async (req,res) => {
  const fail = status => res.status(status).json({message:'Check the existing pickup before continuing.'})
  if (process.env.POS_SYNTHETIC_ONLY!=='1' || req.auth_context?.actor_id!==s.user) return fail(403)
  const {id} = req.params
  const {fulfillment_id: fid, location_id: location, confirm} = req.body || {}
  if (confirm!==true || location!==s.location || typeof fid!=='string' || !fid) return fail(400)
  const db = req.scope.resolve(K.PG_CONNECTION)
  const scope=await M.scopeFor(db,id,s)
  if(!scope)return fail(409)
  const ledger = () => db.withSchema('qa_pos').table('register').where({order_id:id,actor:s.user})
  const record = await ledger().first()
  if (!record || record.doc?.type!=='demo-only' || record.doc?.order!==id) return fail(409)
  const fulfillment = () => db('order_fulfillment as of')
    .join('fulfillment as f','f.id','of.fulfillment_id')
    .where('of.order_id',id).whereNull('of.deleted_at').whereNull('f.deleted_at').select('f.*')
  const rows = await fulfillment()
  const item=rows[0]
  if (rows.length!==1 || item.id!==fid || item.shipping_option_id!==pickup.id ||
      item.location_id!==location || item.canceled_at) return fail(409)
  const owner=await db.withSchema('qa_pos').table('owners').where({draft:id,clerk:s.user}).first()
  const books=process.env.POS_DEMO_BOOKS==='1'
  const attempt=trx=>trx.withSchema('qa_pos').table('pickup_attempts').where({sale:id,location,actor:s.user})
  const locked=books?await attempt(db).first():null
  if(!owner||owner.review||owner.active||!owner.sealed||!owner.pending||owner.qty!==record.doc.qty||
     owner.qty*M.unit(scope)!==record.amount||record.doc.amount!==record.amount||
     (owner.lines.length>1&&!M.matches(owner,record.doc.lines))||
     !(await M.prepared(db,fid,owner.lines,scope))||
     (books&&(!locked||(record.state==='delivered'?(locked.status!=='confirmed'||locked.fulfillment_id!==fid):locked.status!=='pending'))))return fail(409)
  const result = { order_id:id, fulfillment_id:fid, delivered:true }
  if (record.state==='delivered' && record.doc.fulfillment===fid && item.delivered_at) return res.json(result)
  if (item.delivered_at || record.state!=='paid') return fail(409)
  const order=await db('order').where({id,status:'completed',customer_id:s.customer,sales_channel_id:s.channel,
        currency_code:'ils',region_id:s.region}).whereNull('deleted_at').first()
  const collections = await db('order_payment_collection as oc')
    .join('payment_collection as pc','pc.id','oc.payment_collection_id')
    .where('oc.order_id',id).whereNull('oc.deleted_at').whereNull('pc.deleted_at').select('pc.*')
  const payment=collections[0]

  if (!order || order.metadata?.pos_shipping_option_id!==pickup.id || collections.length!==1 ||
      payment.status!=='completed' || payment.currency_code!=='ils' || Number(payment.refunded_amount)!==0 ||
      Number(payment.captured_amount)*100!==record.amount || Number(payment.amount)*100!==record.amount ||
      !M.matches(owner,await M.read(db,order,scope))) return fail(409)
  const won=await ledger().where({state:'paid'}).update({state:'delivering'})
  if (won!==1) return fail(409)
  try {
    await markOrderFulfillmentAsDeliveredWorkflow(req.scope).run({input:{orderId:id,fulfillmentId:fid}})
    const [after]=await fulfillment()
    if (!after?.delivered_at || after.id!==fid) throw Error('incomplete delivery')
    await db.transaction(async trx=>{
      if(books && await attempt(trx).where({status:'pending'}).update({status:'confirmed',fulfillment_id:fid})!==1)throw Error('attempt mismatch')
      const changed=await trx.withSchema('qa_pos').table('register').where({order_id:id,actor:s.user,state:'delivering'}).update({state:'delivered',
      doc:JSON.stringify({...record.doc,fulfillment:fid,location,delivered_at:after.delivered_at})})
      if(changed!==1)throw Error('handover not recorded')
    })
    return res.json(result)
  } catch (e) {
    await ledger().where({state:'delivering'}).update({state:'review'})
    console.error('qa-delivery',e.message)
    return fail(409)
  }
}
