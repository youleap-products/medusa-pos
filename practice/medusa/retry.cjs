// Closed fixture. The only permitted target is the synthetic loopback backend.
const assert=require('node:assert/strict')
const fs=require('node:fs')
const seed=require('./seed.json')
const target='http://127.0.0.1:19561'
async function run(){
 const proof=JSON.parse(fs.readFileSync(process.argv[2],'utf8'))
 const url='/admin/orders/'+proof.order
 const auth=await fetch(target+'/auth/user/emailpass',{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'clerk@example.invalid',password:fs.readFileSync('private-test-pass','utf8').trim()})})
 assert.equal(auth.status,200)
 const {token}=await auth.json()
 const send=async(path,data,authorized=true)=>fetch(target+url+'/'+path,{
   method:'POST',redirect:'error',headers:{'Content-Type':'application/json',...(authorized?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(data)})
 const delivery={confirm:true,location_id:seed.location,fulfillment_id:proof.receipt.fulfillment}
 const post={tenders:[{method:'cash',amount:proof.receipt.amount}]}
 const unauthorized=(await send('pos-payments',post,false)).status
 assert.ok([401,403].includes(unauthorized))
 const wrongLocation=(await send('pos-demo-pickup',{...delivery,location_id:'other'})).status
 const wrongFulfillment=(await send('pos-demo-pickup',{...delivery,fulfillment_id:'other'})).status
 assert.equal(wrongLocation,400)
 assert.equal(wrongFulfillment,409)
 const duplicates=await Promise.all([send('pos-payments',post),send('pos-payments',post)])
 assert.ok(duplicates.every(x=>x.status===409))
 const calls=await Promise.all([send('pos-demo-pickup',delivery),send('pos-demo-pickup',delivery)])
 for (const call of calls){
  assert.equal(call.status,200)
  assert.deepEqual(await call.json(),{order_id:proof.order,fulfillment_id:proof.receipt.fulfillment,delivered:true})
 }
 console.log(JSON.stringify({unauthorized,wrongLocation,wrongFulfillment,updatedPaymentRequests:duplicates.map(x=>x.status),duplicateHandoverResponses:calls.map(x=>x.status)},null,2))
}
run().catch(e=>{console.error(e.message);process.exitCode=1})
