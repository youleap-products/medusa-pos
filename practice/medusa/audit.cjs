const assert = require('node:assert/strict')
const { Client } = require('pg')
const fs = require('node:fs')
const seed = require('./seed.json')
const pickup = require('./pickup.json')
const config = fs.readFileSync('medusa-config.js','utf8')
const connectionString = config.match(/postgresql:\/\/poslocal@127\.0\.0\.1:\d+\/postgres/)[0]
const units=Number(process.env.UNITS||1),gross=units*100000,card=gross-40000
assert.ok([1,2].includes(units))
async function audit(){
 const db=new Client({connectionString})
 await db.connect()
 try{
  await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  const one=async sql=>{
   const r=await db.query(sql)
   assert.equal(r.rows.length,1,sql)
   return r.rows[0]
  }
  const owner=await one('select draft, lines, clerk, parts, pending from qa_pos.owners')
  assert.equal(owner.clerk,seed.user)
  assert.equal(owner.pending,true)
  assert.deepEqual(owner.parts.map(({method,amount})=>({method,amount})),[{method:'cash',amount:40000},{method:'card',amount:card}])
  const resolved=await one("select count(*)::int n from qa_pos.attempts where state='approved' and operation='take'")
  if(process.env.REPLAY==='1'){
    assert.equal(resolved.n,3)
    const audit=(await db.query("select operation,part->>'method' method, (part->>'amount')::int amount,state,uid,result_count from qa_pos.attempts order by created_at")).rows
    assert.deepEqual(audit.map(x=>[x.operation,x.method,x.amount,x.state,x.result_count]),[
      ['take','card',40000,'approved',1],['take','cash',40000,'approved',2],['remove','card',40000,'approved',1],['take','card',60000,'approved',2]
    ])
    assert.equal(audit[0].uid,audit[2].uid)
    assert.notEqual(audit[0].uid,audit[3].uid)
    assert.equal(audit[3].uid,owner.parts[1].uid)
  }else assert.equal(resolved.n,2)
  const sealed=await one("select sealed,active,review from qa_pos.owners")
  assert.deepEqual(sealed,{sealed:true,active:null,review:false})
  const counts=await one(`SELECT
    (select count(*) from "order")::int orders,
    (select count(*) from payment_collection)::int collections,
    (select count(*) from payment)::int payments,
    (select count(*) from capture)::int captures,
    (select count(*) from order_transaction)::int transactions,
    (select count(*) from refund)::int refunds,
    (select count(*) from fulfillment)::int fulfillments,
    (select count(*) from fulfillment where delivered_at is not null)::int deliveries,
    (select count(*) from order_change_action where action='FULFILL_ITEM')::int fulfilledActions,
    (select count(*) from order_change_action where action='DELIVER_ITEM')::int deliveredActions,
    (select count(*) from qa_pos.register where doc is not null)::int documents,
    (select count(*) from qa_pos.receipts)::int cardReferences,
    (select count(*) from reservation_item where deleted_at is null)::int openReservations`)
  for(const [key,n] of Object.entries(counts))assert.equal(n,['refunds','openreservations'].includes(key)?0:['fulfilledactions','deliveredactions'].includes(key)?units:1,key)
  const orderRows=(await db.query(`SELECT i.item_id, o.id,o.status,o.customer_id,o.region_id,o.sales_channel_id,o.currency_code,o.metadata,
    i.quantity,i.unit_price,i.fulfilled_quantity,i.delivered_quantity,
    l.variant_id, f.id fid,f.location_id,f.delivered_at,f.canceled_at, f.shipping_option_id,
    pc.id pcid,pc.status pcstatus,pc.amount,pc.captured_amount,pc.refunded_amount,
    p.id pid,p.provider_id,c.amount captured, t.amount transaction_amount, t.reference,
    r.actor,r.doc,r.state,r.parts,r.amount minor, u.uid
    FROM "order" o JOIN order_item i ON o.id=i.order_id AND o.version=i.version
    JOIN order_line_item l ON l.id=i.item_id
    JOIN order_fulfillment ofl ON o.id=ofl.order_id JOIN fulfillment f ON ofl.fulfillment_id=f.id
    JOIN order_payment_collection opc ON opc.order_id=o.id JOIN payment_collection pc ON pc.id=opc.payment_collection_id
    JOIN payment p ON pc.id=p.payment_collection_id JOIN capture c ON p.id=c.payment_id
    JOIN order_transaction t ON o.id=t.order_id AND t.reference_id=c.id
    JOIN qa_pos.register r ON o.id=r.order_id AND r.payment=p.id JOIN qa_pos.receipts u ON u.order_id=o.id order by i.item_id`)).rows
  assert.equal(orderRows.length,units)
  const [row]=orderRows
  const expected=orderRows.map(item=>{
    assert.equal(row.id,item.id)
    assert.equal(item.variant_id,seed.variant)
    assert.equal(+item.unit_price,1000)
    for(const key of ['quantity','fulfilled_quantity','delivered_quantity'])assert.equal(+item[key],1,key)
    return {id:item.item_id,quantity:1}
  })
  assert.equal(new Set(expected.map(x=>x.id)).size,units)
  assert.deepEqual(owner.lines,expected)
  const prepared=(await db.query('select line_item_id as id,quantity::int from fulfillment_item where deleted_at is null and inventory_item_id=$1 and fulfillment_id=$2 order by line_item_id',[seed.inventory,row.fid])).rows
  assert.deepEqual(prepared,expected)
  if(process.env.UNITS){
    const attempt=await one('select sale,actor,status,location,fulfillment_id from qa_pos.pickup_attempts')
    assert.deepEqual(attempt,{sale:row.id,actor:seed.user,status:'confirmed',location:seed.location,fulfillment_id:row.fid})
  }
  assert.equal(row.customer_id,seed.customer)
  assert.equal(owner.draft,row.id)
  assert.equal(row.actor,seed.user)
  assert.equal(row.sales_channel_id,seed.channel)
  assert.equal(row.region_id,seed.region)
  assert.equal(row.variant_id,seed.variant)
  assert.equal(row.location_id,seed.location)
  assert.equal(row.shipping_option_id,pickup.id)
  assert.equal(row.metadata.pos_shipping_option_id,pickup.id)
  assert.equal(row.status,'completed')
  assert.equal(row.pcstatus,'completed')
  assert.equal(row.currency_code,'ils')
  assert.equal(row.state,'delivered')
  assert.ok(row.delivered_at && !row.canceled_at)
  assert.equal(row.provider_id,'pp_system_default')
  assert.equal(row.reference,'capture')
  for(const key of ['amount','captured_amount','captured','transaction_amount'])assert.equal(+row[key],gross/100,key)
  assert.equal(+row.refunded_amount,0)
  assert.equal(row.minor,gross)
  assert.deepEqual(row.parts,[{method:'cash',amount:40000},{method:'card',amount:card,uid:row.uid}])
  assert.match(row.uid,/^mock-uid-\d+$/)
  assert.deepEqual(row.doc,{type:'demo-only',qty:units,amount:gross,...(units>1?{lines:expected}:{}),currency:'ils',order:row.id,location:seed.location,fulfillment:row.fid,delivered_at:row.delivered_at.toISOString()})
  const stock=await one('select location_id,inventory_item_id,stocked_quantity,reserved_quantity from inventory_level where deleted_at is null')
  assert.equal(stock.location_id,seed.location)
  assert.equal(stock.inventory_item_id,seed.inventory)
  assert.equal(+stock.stocked_quantity,3-units)
  assert.equal(+stock.reserved_quantity,0)
  console.log(JSON.stringify({counts,prepared,singleCheckoutOwner:true,order:row.id,status:row.status,merchant:'local fixture',operatorAndCustomerMatched:true,amountILS:+row.amount,splitAgorot:row.parts.map(({method,amount})=>({method,amount})),provider:row.provider_id,payment:row.pid,collection:row.pcid,receipt:row.doc,stock:{before:3,after:3-units,held:0}},null,2))
 }finally{await db.end()}
}
audit().catch(e=>{console.error(e.message);process.exitCode=1})
