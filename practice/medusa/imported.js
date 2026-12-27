// Only for the two synthetic import routes. A workflow-created draft does not
// necessarily have the collection an edited admin draft would already contain.
const M=require('./manifest')
// A fresh NOT_PAID Medusa collection may store null for untouched totals.
// Absent fields, nonnumeric text, signed amounts and existing payments still block.
const zero=n=>n===null||n===0||typeof n==='string'&&/^0(?:[.]0+)?$/.test(n)
const tagged=o=>!!(o.metadata?.pos_site_token||o.metadata?.pos_demo_lane)
const collections=(db,id)=>db('order_payment_collection as oc')
  .join('payment_collection as pc','pc.id','oc.payment_collection_id')
  .where('oc.order_id',id).whereNull('oc.deleted_at').whereNull('pc.deleted_at').select('pc.*')
async function ready(db,o,agorot) {
 if(!tagged(o))return true
 const rows=await collections(db,o.id)
 const c=rows[0]
 return rows.length===1&&c.status==='not_paid'&&c.currency_code==='ils'&&
   Number(c.amount)*100===agorot&&zero(c.captured_amount)&&zero(c.authorized_amount)&&zero(c.refunded_amount)&&
   !await db('payment').where({payment_collection_id:c.id}).first()
}
async function create(scope,input){
 const {createOrderWorkflow,createOrderPaymentCollectionWorkflow}=require('@medusajs/core-flows')
 const {ContainerRegistrationKeys:K,Modules}=require('@medusajs/framework/utils')
 const s=require('./seed.json')
 if(process.env.POS_SYNTHETIC_ONLY!=='1'||!tagged(input)||input.customer_id!==s.customer||
    input.sales_channel_id!==s.channel||input.region_id!==s.region||!input.is_draft_order)throw Error('Imported draft required')
 // Only called once by the owner of the server reservation. Resume uses reads only.
 const result=await createOrderWorkflow(scope).run({input})
 const id=result.result.id,db=scope.resolve(K.PG_CONNECTION)
 const o=await scope.resolve(Modules.ORDER).retrieveOrder(id,{relations:['items','items.detail'],
   select:['id','metadata','status','currency_code','total','items.*','items.detail.*']})
 if(o.status!=='draft'||!tagged(o)||o.currency_code!=='ils'||Number(o.total)!==1000||
   M.units(M.fromMedusa(o.items,s))!==1)throw Error('Review changed draft')
 if(!(await collections(db,id)).length){
   await createOrderPaymentCollectionWorkflow(scope).run({input:{order_id:id,amount:Number(o.total)}})
 }
 if(!await ready(db,o,100000))throw Error('Review collection before any tender')
 return result
}
module.exports={create,ready}
