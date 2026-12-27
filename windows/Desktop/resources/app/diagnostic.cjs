'use strict'
// Fixture for one approved demonstration. Never sends data to a payment or device API.
const fs=require('node:fs/promises')
const path=require('node:path')
function simulatedDevices(folder, signal=async()=>{}){
  const reserve=async type=>{
    await fs.mkdir(folder,{recursive:true})
    try {
      await fs.writeFile(path.join(folder,type+'-diagnostic-01.lock'),'demo-01\n',{flag:'wx',flush:true})
      return true
    } catch(error){
      if(error.code==='EEXIST')return false
      throw error
    }
  }
  return {
    async open(canDispatch){
      if(!canDispatch?.()) return 'denied'
      if(!await reserve('drawer'))return 'reserved'
      if(!canDispatch()) return 'denied'
      await signal('drawer')
      return 'sent'
    },
    async printReceipt(data,mode){
      if(mode!=='diagnostic'||data?.type!=='demo-only')return 'denied'
      if(!data.online)return 'disconnected'
      if(!data.paper)return 'empty'
      if(!await reserve('print'))return 'reserved'
      await signal('print')
      return 'sent'
    }
  }
}
async function exercise(folder){
  const events=[]
  const devices=simulatedDevices(folder,async t=>events.push(t))
  const sample={type:'demo-only',online:true,paper:true}
  if(await devices.open(()=>false)!=='denied' ||
     await devices.printReceipt({...sample,online:false},'diagnostic')!=='disconnected' ||
     await devices.printReceipt({...sample,paper:false},'diagnostic')!=='empty') return 'failed'
  const paper=await devices.printReceipt(sample,'diagnostic')
  const drawer=await devices.open(()=>true)
  const after=simulatedDevices(folder,async t=>events.push(t))
  if(await after.open(()=>true)!=='reserved'||await after.printReceipt(sample,'diagnostic')!=='reserved')return 'failed'
  if(paper==='sent' && drawer==='sent' && events.join(',')==='print,drawer')return 'pass'
  return paper==='reserved' && drawer==='reserved' && !events.length?'reserved':'check'
}
module.exports={exercise,simulatedDevices}
