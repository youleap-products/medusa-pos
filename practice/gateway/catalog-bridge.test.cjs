'use strict'
const {test} = require('node:test')
const assert = require('node:assert/strict')
const {createServer} = require('node:http')
const {once} = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const catalog = require('./catalog-bridge.cjs')

test('read-only catalog, barcode, stale price and local-only simulated import', async t => {
  async function start(server) {
    server.listen(0,'127.0.0.1')
    await once(server,'listening')
    t.after(() => server.close())
    return server.address().port
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),'pos-bridge-'))
  t.after(()=>fs.rmSync(directory,{recursive:true,force:true}))
  const bridgeKeyPath=path.join(directory,'key')
  fs.writeFileSync(bridgeKeyPath,'fixture-only')
  let imports=0
  const practicePort=await start(createServer((req,res)=>{
    assert.equal(req.url,'/admin/pos-demo-catalog-import')
    assert.equal(req.headers.authorization,'Bearer local-only')
    assert.equal(req.headers['x-pos-catalog-bridge'],'fixture-only')
    imports++
    res.end(JSON.stringify({variantId:'demo_local'}))
  }))
  const fixturePort=await start(require('./fixture.cjs'))
  const handle=catalog({practice:'http://127.0.0.1:'+practicePort,fixturePort,bridgeKeyPath})
  const port=await start(createServer((req,res)=>handle(req,res,new URL(req.url,'http://localhost'))))
  const headers={'Content-Type':'application/json'}
  async function request(route, body, status=200) {
    const response = await fetch('http://127.0.0.1:'+port+'/migrationtest/'+route,
      {method:body?'POST':'GET',headers,body:JSON.stringify(body)})
    const result=await response.json()
    assert.equal(response.status,status,JSON.stringify(result))
    return result
  }
  assert.equal((await request('health')).synthetic,true)
  const session=await request('session',{email:'clerk@example.invalid',password:'fixture-only'})
  headers.Authorization='Bearer '+session.handle
  for(const resource of ['orders','products','payments']) await request('admin/'+resource,{},403)
  const channel=(await request('channels')).channels[0].id
  const location=(await request('locations?channel='+channel)).locations[0].id
  const scope=new URLSearchParams({channel,location})
  const item=(await request('items?'+scope+'&q=7290000000149&scan=1')).products[0]
  const selection={channel,location,product:item.id,variant:item.variants[0].id}
  const variant=await request('variant?'+new URLSearchParams(selection))
  assert.equal(variant.stock,5)
  assert.equal(variant.amount,14990)
  await request('practice-item',{...selection,expectedAmount:14991},409)
  await request('practice-item',{...selection,expectedAmount:14990},401)
  assert.equal(imports,0)
  headers['X-Pos-Practice-Auth']='Bearer local-only'
  assert.equal((await request('practice-item',{...selection,expectedAmount:14990})).variantId,'demo_local')
  await request('logout',{})
  await request('channels',undefined,401)
  assert.equal(imports,1)
})
