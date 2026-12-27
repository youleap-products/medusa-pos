'use strict'
const fs=require('node:fs')
const path=require('node:path')
const {setTimeout:pause}=require('node:timers/promises')
const {app}=require('electron')
const {origin,ready}=require('./service.cjs')
const {performance}=require('node:perf_hooks')
const home={
  windows:0, loadSamples:0, missingSamples:0, probeAttempts:0,
  probeErrors:0, lastProbe:null, events:[]
}
const homeStarted=performance.now()

function summarize(error){
  return String(error?.message || error || 'Unknown error').slice(0,320)
}
function noteHome(event, detail){
  if(home.events.length===32)home.events.shift()
  home.events.push({event, elapsedMs:Math.round(performance.now()-homeStarted), ...detail})
}
function observeHome(contents){
  const window=++home.windows
  noteHome('window-created',{window})
  for(const event of ['did-start-loading','dom-ready','did-finish-load','did-stop-loading']){
    contents.on(event,()=>noteHome(event,{window}))
  }
  contents.on('did-fail-load',(_event,code,description,_url,mainFrame)=>{
    if(mainFrame)noteHome('did-fail-load',{window,code,error:summarize(description)})
  })
  contents.on('preload-error',(_event,_script,error)=>{
    noteHome('preload-error',{window,error:summarize(error)})
  })
  contents.on('render-process-gone',(_event,details)=>{
    noteHome('render-process-gone',{window,reason:details.reason,exitCode:details.exitCode})
  })
  contents.on('console-message',(_event,details)=>{
    if(details.level==='error')noteHome('renderer-error',{window,error:summarize(details.message)})
  })
}
function prepare(){
  if(!app.commandLine.hasSwitch('station-check'))return null
  const id=app.commandLine.getSwitchValue('station-check')
  if(!/^[a-f0-9]{32}$/.test(id))throw Error('Missing check identifier')
  const folder=path.join(app.getPath('temp'),'Youleap-Check-'+id)
  fs.mkdirSync(folder,{mode:0o700})
  const profile=path.join(folder,'profile')
  fs.mkdirSync(profile)
  app.setPath('userData',profile)
  app.setPath('sessionData',profile)
  return folder
}
async function run(folder,tools,wins,openPractice){
  const report={variant:'windows-vm-host',platform:process.platform,arch:process.arch,version:app.getVersion(),engine:process.versions.electron,
    packaged:app.isPackaged,checks:{},home,shell:'fail',docker:'untested',physicalDevices:'untested',sale:'not attempted'}
  const output=path.join(folder,'result.json')
  let step='startup',finished=false
  function finish(){
    if(finished)return
    finished=true
    if(report.shell!=='pass')report.failedStep=step
    fs.writeFileSync(output,JSON.stringify(report,null,2),{flag:'wx'})
    app.exit(report.shell==='pass'?0:1)
  }
  const timer=setTimeout(finish,90000)
  const expect=(name,ok)=>{
    step=name
    if(!ok)throw Error('Check failed')
    report.checks[name]='pass'
  }
  async function wc(key,expression){
    step=key
    if(key!=='pos')tools(key)
    for(let i=0;i<100;i++){
      const w=wins.get(key)?.webContents
      if(w && !w.isLoading() && await w.executeJavaScript(expression))return w
      await pause(80)
    }
    throw Error('Window timeout')
  }
  try{
    step='home'
    let homeWindow
    for(let i=0;i<100;i++){
      const window=wins.get('home')?.webContents
      if(!window || window.isDestroyed()){
        home.missingSamples++
      }else if(window.isLoading()){
        home.loadSamples++
      }else{
        home.probeAttempts++
        try{
          const probe=await window.executeJavaScript(`({
            station:typeof window.station?.open==='function',
            open:!!document.getElementById('open'),
            readyState:document.readyState
          })`)
          home.lastProbe=probe
          if(probe.station && probe.open){homeWindow=window;break}
        }catch(error){
          home.probeErrors++
          home.lastProbeError=summarize(error)
        }
      }
      await pause(80)
    }
    if(!homeWindow)throw Error('Home window did not expose both readiness signals')
    expect('dashboard',await homeWindow.executeJavaScript('typeof require==="undefined" && document.dir==="rtl"'))
    const scan=await wc('scanner','!!document.getElementById("scan")')
    expect('scanner isolation',await scan.executeJavaScript('typeof window.station==="undefined"'))
    for(const value of ['00123456','00123456','POS-SYN-001']){
      await scan.executeJavaScript('document.querySelector("#scan").focus()')
      await scan.insertText(value)
      await scan.executeJavaScript('document.querySelector("#scan").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true}))')
    }
    expect('synthetic scanner input',await scan.executeJavaScript('document.getElementById("result").dataset.state==="pass"'))
    const labels=await wc('labels','document.querySelector("img")?.naturalWidth>0')
    expect('labels',!!labels)
    const receipt=await wc('receipt','!!document.querySelector("article") && !!window.station')
    expect('Hebrew layout',await receipt.executeJavaScript('document.body.innerText.includes("הדפסת ניסיון בלבד") && document.dir==="rtl"'))
    step='pdf'
    const pdf=await receipt.printToPDF({pageSize:{width:3.15,height:6},margins:{top:0,bottom:0,left:0,right:0}})
    expect('PDF',pdf.subarray(0,4).toString()==='%PDF' && pdf.length>3000)
    fs.writeFileSync(path.join(folder,'test-print.pdf'),pdf,{flag:'wx'})
    expect('simulated drawer',await receipt.executeJavaScript('window.station.simulate()')==='pass')
    expect('no repeated pulse',await receipt.executeJavaScript('window.station.simulate()')==='reserved')
    expect('no point of sale session',!wins.has('pos'))
    const hostReady=await ready()
    report.hostBackend=hostReady?'simulation available':'unavailable'
    if(app.commandLine.hasSwitch('station-check-host')){
      expect('practice readiness',hostReady)
      step='practice landing page'
      await openPractice()
      const pos=await wc('pos','document.getElementById("enter") instanceof HTMLButtonElement')
      expect('practice landing page',pos.getURL()===origin+'/local')
    }
    report.shell='pass'
  }catch(error){
    report.error=summarize(error)
  }finally{
    clearTimeout(timer)
    finish()
  }
}
module.exports={prepare,run,observeHome,noteHome}
