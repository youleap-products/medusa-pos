const {test}=require('node:test')
const assert=require('node:assert/strict')
const {origin,validContainer,createService,name,volume,image,verify}=require('../Desktop/resources/app/service.cjs')
const {route,allow}=require('../Desktop/resources/app/policy.cjs')
for(const p of ['/checkout/order_a','/checkout/order_b?resume=1','/checkout/order_c/','/orders/order_a','/settings/hardware','/local','/(tabs)/cart'])
  test('open '+p,()=>assert.ok(route(origin+p)))
for(const p of ['/checkout/','/checkout/order_a/other','/admin/orders/order_a/pos-payments','/checkout/id%2Fx','/auth/','/migrationtest/login','/desk/session'])
  test('deny navigation '+p,()=>assert.equal(route(origin+p),false))
for(const u of ['https://example.invalid/products','http://127.0.0.1:19661/local','http://a@127.0.0.1:19993/local','file:///local','javascript:alert(1)','data:text/html,hi','blob:'+origin+'/local'])
  test('block external '+u,()=>assert.equal(route(u),false))
test('asset and API policy',()=>{
 const request=(p,method='GET',resourceType='xhr')=>allow({url:origin+p,method,resourceType})
 assert.ok(request('/admin/products'))
 assert.ok(request('/desk/session','POST'))
 assert.ok(request('/_expo/static/js/entry.js','GET','script'))
 assert.equal(request('/desk/session'),false)
 assert.equal(request('/migrationtest/catalog'),false)
 assert.equal(request('/admin/products','GET','subFrame'),false)
 assert.equal(request('/admin/products','GET','mainFrame'),false)
 assert.equal(request('/local','POST','mainFrame'),false)
})
function spec(){return {Id:'local-id',Name:'/'+name,Image:image,Config:{Labels:{'com.youleap.pos':'windows-lab-102'}},
  State:{Running:true},HostConfig:{Privileged:false,PortBindings:{'19993/tcp':[{HostIp:'127.0.0.1',HostPort:'19993'}]}},
  Mounts:[{Type:'volume',Name:volume,Destination:'/home/ubuntu/pos-data'}]}}
test('container isolation',()=>{
 assert.ok(validContainer(spec()))
 for(const change of [c=>c.HostConfig.Privileged=true,c=>c.Image='other',c=>c.Mounts[0].Name='existing',
  c=>c.HostConfig.PortBindings['19993/tcp'][0].HostIp='0.0.0.0',c=>c.Config.Labels={},c=>c.Mounts.push({})]){
  const c=spec();change(c);assert.ok(!validContainer(c))
 }
})
function mock({container,loaded=false,os='linux',hash=true}={}){
 const calls=[]
 const run=async(...args)=>{
  calls.push(args)
  if(args[0]==='info')return os
  if(args[0]==='container')return args[1]==='ls'?(container?name:''):JSON.stringify([container])
  if(args[0]==='image')return loaded?image:''
  if(args[0]==='load'){loaded=true;return}
  if(args[0]==='create'){container=spec();container.State.Running=false;return}
  if(args[0]==='start'){container.State.Running=true;return}
  if(args[0]==='stop'){container.State.Running=false;return}
  throw Error('unexpected command')
 }
 const svc=createService('test archive.tar.gz',run,async()=>true,async()=>{if(!hash)throw Error()})
 return {calls,...svc}
}
test('first run, reuse and explicit stop',async()=>{
 const m=mock()
 await m.start(()=>{});await m.start(()=>{});await m.stop()
 for(const cmd of ['load','create','start','stop'])assert.equal(m.calls.filter(c=>c[0]===cmd).length,1)
 const c=m.calls.find(c=>c[0]==='create')
 assert.ok(c.includes('--pull=never') && c.includes('127.0.0.1:19993:19993') && c.at(-1)===image)
})
test('no load on damaged archive',async()=>{
 const m=mock({hash:false});await assert.rejects(m.start(()=>{}),/archive/)
 assert.ok(!m.calls.some(c=>c[0]==='load'))
 await assert.rejects(verify(__filename),/archive/)
})
test('do not start or stop foreign container',async()=>{
 const c=spec();c.Image='other';const m=mock({container:c})
 await assert.rejects(m.start(()=>{}),/conflict/);await assert.rejects(m.stop(),/conflict/)
 assert.ok(m.calls.every(c=>['info','container'].includes(c[0])))
})
test('reject Windows container mode',async()=>{
 const m=mock({os:'windows'})
 await assert.rejects(m.start(()=>{}),/docker/);assert.equal(m.calls.length,1)
})
const {simulatedDevices,exercise}=require('../Desktop/resources/app/diagnostic.cjs')
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path')
const newDir=()=>fs.mkdtemp(path.join(os.tmpdir(),'test-fixture-'))
test('simulation out of paper, offline, reconnect, reload, repeat',async()=>{
 const dir=await newDir()
 assert.equal(await exercise(dir),'pass')
 assert.equal(await exercise(dir),'reserved')
})
test('concurrent approved drawer pulses and lost acknowledgement never replay',async()=>{
 const dir=await newDir()
 let calls=0
 const pulse=async()=>{calls++;throw Error('unknown')}
 const one=simulatedDevices(dir,pulse)
 assert.equal(await one.open(()=>false),'denied')
 await Promise.allSettled(Array.from({length:12},()=>one.open(()=>true)))
 assert.equal(await simulatedDevices(dir,pulse).open(()=>true),'reserved')
 assert.equal(calls,1)
})
test('late cancellation, foreign receipt and missing approval stay blocked',async()=>{
 let checks=0,calls=0
 const dev=simulatedDevices(await newDir(),async()=>calls++)
 assert.equal(await dev.open(()=>++checks===1),'denied')
 assert.equal(await dev.open(),'denied')
 assert.equal(await dev.printReceipt({type:'other',paper:true,online:true},'diagnostic'),'denied')
 assert.equal(calls,0)
})
