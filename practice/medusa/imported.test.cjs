'use strict'
const {test}=require('node:test')
const a=require('node:assert/strict')
const {ready}=require('./imported')
const collection={id:'c',status:'not_paid',currency_code:'ils',amount:'1000',captured_amount:0,authorized_amount:'0',refunded_amount:'0'}
const draft={id:'d',metadata:{pos_site_token:'demo'}}
const db=(rows,payment)=>()=>({join(){return this},whereNull(){return this},where(){return this},select:async()=>rows,first:async()=>payment})
for(const [what,changes] of Object.entries({paid:{status:'completed'},currency:{currency_code:'usd'},amount:{amount:1000.01},partial:{captured_amount:1},authorization:{authorized_amount:1000},refund:{refunded_amount:2},unknown:{captured_amount:''},invalid:{authorized_amount:'?'},missing:{refunded_amount:undefined}})){
 test('stop before reserving if '+what,async()=>a.equal(await ready(db([{...collection,...changes}]),draft,100000),false))
}
test('a linked payment, missing or duplicate collection blocks the first tender',async()=>{
 for(const mock of [db([],null),db([collection,collection],null),db([collection],{id:'p'})])
   a.equal(await ready(mock,draft,100000),false)
})
test('exact unpaid collection passes for each source',async()=>{
 for(const metadata of [{pos_site_token:'web'},{pos_demo_lane:'mobile'}])a.equal(await ready(db([collection]),{...draft,metadata},100000),true)
})

test('nullable fresh Medusa totals allowed only with no linked payments',async()=>{
 const fresh={...collection,captured_amount:null,authorized_amount:null,refunded_amount:null}
 a.equal(await ready(db([fresh]),draft,100000),true)
 a.equal(await ready(db([fresh],{id:'linked'}),draft,100000),false)
 a.equal(await ready(db([{...fresh,refunded_amount:'0.0'}]),draft,100000),true)
})
