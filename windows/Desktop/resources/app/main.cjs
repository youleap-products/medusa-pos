'use strict'
const {app,BrowserWindow,Menu,dialog,session,ipcMain}=require('electron')
const path=require('node:path')
const {pathToFileURL}=require('node:url')
const {createForwardedService,origin,ready}=require('./service.cjs')
const {local,route,allow}=require('./policy.cjs')
const file=name=>pathToFileURL(path.join(__dirname,name)).href
const diagnose=require('./diagnose.cjs')
const checkFolder=diagnose.prepare()
const service=createForwardedService()
const pages={home:'home.html',receipt:'receipt.html',scanner:'scanner.html',labels:'labels.png'}
const wins=new Map()
let busy=false,printing=false,closing=false,quitting=false,disconnected=false
const focus=win=>{if(win.isMinimized()) win.restore();win.show();win.focus()}
const send=code=>wins.get('home')?.webContents.send('lab:state',code)
const state=()=>send(wins.has('pos')?(disconnected?'offline':'active'):'vm-idle')
function confirm(win,text,button) {
  return dialog.showMessageBoxSync(win,{type:'warning',buttons:['חזרה',button],defaultId:0,cancelId:0,
    title:'Youleap POS',message:text,detail:'בדקו את מצב ההזמנה לפני כל ניסיון נוסף. הפעולה אינה מבטלת עסקה.'})===1
}
function restrict(s,filter){
  s.setPermissionRequestHandler((_w,_p,answer)=>answer(false))
  s.setPermissionCheckHandler(()=>false)
  s.on('will-download',e=>e.preventDefault())
  s.webRequest.onBeforeRequest((d,cb)=>cb({cancel:!filter(d)}))
}
function create(key,title,width,height) {
  const pos=key==='pos'
  const win=new BrowserWindow({show:false,title,width,height,minWidth:Math.min(740,width),minHeight:560,
    backgroundColor:'#f3f6f8',webPreferences:{
      partition:pos?'persist:youleap-unified-sale':'lab-tools',sandbox:true,nodeIntegration:false,contextIsolation:true,
      webSecurity:true,webviewTag:false,devTools:false,spellcheck:false,backgroundThrottling:true,
      ...(['home','receipt'].includes(key)?{preload:path.join(__dirname,'preload.cjs')}:{})
    }})
  wins.set(key,win)
  const wc=win.webContents
  if(checkFolder && key==='home')diagnose.observeHome(wc)
  wc.on('page-title-updated',e=>e.preventDefault())
  wc.on('will-attach-webview',e=>e.preventDefault())
  for(const event of ['will-navigate','will-redirect']) wc.on(event,(e,url)=>{
    if(pos && route(url)) return
    e.preventDefault()
    if(pos) toolLink(url)
  })
  wc.setWindowOpenHandler(({url})=>{if(pos) toolLink(url);return {action:'deny'}})
  win.on('closed',()=>{
    wins.delete(key)
    if(pos){disconnected=false;state();if(!quitting && wins.has('home'))focus(wins.get('home'))}
  })
  wc.on('render-process-gone',()=>{
    if(quitting || win.isDestroyed())return
    if(pos){
      disconnected=true
      send('crash')
      focus(wins.get('home'))
    } else {win.destroy();if(key==='home') tools('home')}
  })
  if(!checkFolder)win.once('ready-to-show',()=>focus(win))
  return win
}
function toolLink(url) {
  const p=local(url)?.pathname
  if(p==='/desk/scanner') tools('scanner')
  if(p==='/desk/labels.png') tools('labels')
}
function tools(key){
  if(wins.has(key))return focus(wins.get(key))
  const [title,w,h]={home:['Youleap POS  ·  עמדת תרגול',1020,760],receipt:['Youleap  ·  הדפסת ניסיון',520,700],
    scanner:['Youleap  ·  בדיקת סורק',1050,810],labels:['Youleap  ·  ברקודים',1020,780]}[key]
  const win=create(key,title,w,h)
  if(key==='home'){
    win.on('close',e=>{
      if(quitting)return
      if(busy || printing){e.preventDefault();return}
      if(wins.has('pos') && !confirm(win,'לסגור גם את חלון הקופה?','סגירה')){e.preventDefault();return}
      quitting=true
      for(const [k,w] of wins) if(k!=='home')w.close()
    })
    win.webContents.on('did-finish-load',state)
  }
  win.loadURL(file(pages[key])).catch(error=>{
    if(checkFolder && key==='home')diagnose.noteHome('load-url-rejected',{code:error?.code})
    send('failed')
  })
}
function openPos(){
  const win=create('pos','Youleap POS  ·  תרגול מקומי בלבד',1360,900)
  win.on('close',e=>{
    if(!quitting && !closing && !confirm(win,'לסגור את הקופה ולחזור לעמדת התרגול?','סגירה'))e.preventDefault()
  })
  const wc=win.webContents
  wc.on('did-fail-load',(_e,code,_msg,_url,main)=>{
    if(main && code!==-3){disconnected=true;send('offline');focus(wins.get('home'))}
  })
  wc.on('did-finish-load',()=>{disconnected=false;state()})
  return win.loadURL(origin+'/local')
}
async function launch(){
  if(checkFolder || busy) return
  const old=wins.get('pos')
  if(old && !disconnected && !old.webContents.isCrashed()) {focus(old);return}
  if(old && !confirm(wins.get('home'),'לפתוח מחדש את מסך הכניסה? ייתכן שתוכן שטרם נשמר יאבד.','פתיחה מחדש')) return
  busy=true
  try {
    await service.start(send)
    if(old && !old.isDestroyed()) {closing=true;old.destroy();closing=false}
    await openPos()
  } catch(e) {
    send(['docker','conflict','archive','port','timeout','stopped','vm-unavailable'].includes(e.message)?'error-'+e.message:'failed')
  } finally {busy=false}
}
async function printReceipt(){
  if(printing || checkFolder)return 'busy'
  printing=true
  try {
    const wc=wins.get('receipt').webContents
    if(!(await wc.getPrintersAsync()).length)return 'none'
    return await new Promise(resolve=>wc.print({silent:false,printBackground:true,printSelectionOnly:false},
      (ok,reason)=>resolve(ok?'submitted':/cancel/i.test(reason||'')?'cancelled':'failed')))
  } catch {return 'failed'} finally {printing=false}
}
function handle(key,action,fn) {
  ipcMain.handle('lab:'+action,(e,...args)=>{
    const wc=wins.get(key)?.webContents
    if(!wc || wc!==e.sender || e.senderFrame!==wc.mainFrame || e.senderFrame.url!==file(pages[key]) || args.length)
      throw Error('Unavailable')
    return fn()
  })
}
function init(){
  restrict(session.fromPartition('persist:youleap-unified-sale'),allow)
  const assets=new Set(['home.js','screen.css','receipt.js'].map(file))
  const html=new Set(Object.values(pages).map(file))
  restrict(session.fromPartition('lab-tools'),d=>d.method==='GET' &&
    (d.resourceType==='mainFrame'?html.has(d.url):assets.has(d.url)))
  handle('home','open',launch)
  handle('home','stop',()=>send('vm-host-owned'))
  handle('home','scan',()=>tools('scanner'))
  handle('home','labels',()=>tools('labels'))
  handle('home','receipt',()=>tools('receipt'))
  handle('receipt','print',printReceipt)
  handle('receipt','simulate',()=>require('./diagnostic.cjs').exercise(path.join(app.getPath('userData'),'mock-devices-v1')))
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {label:'Youleap POS',submenu:[
      {label:'עמדת תרגול',accelerator:'F2',click:()=>tools('home')},
      {label:'מעבר לקופה',accelerator:'F3',click:()=>wins.has('pos')?focus(wins.get('pos')):tools('home')},
      {label:'בדיקת סורק',accelerator:'F4',click:()=>tools('scanner')},
      {label:'הדפסת ניסיון',accelerator:'F6',click:()=>tools('receipt')},
      {type:'separator'},{label:'מסך מלא',accelerator:'F11',click:(_m,w)=>w?.setFullScreen(!w.isFullScreen())},
      {role:'close',label:'סגירת חלון'}]},
    {label:'עריכה',submenu:['undo','redo','cut','copy','paste','selectAll'].map(role=>({role}))}
  ]))
  tools('home')
  if(checkFolder){
    diagnose.run(checkFolder,tools,wins,openPos)
    return
  }
  let checking=false
  setInterval(async()=>{
    const w=wins.get('pos')
    if(!w || busy || checking || w.webContents.isCrashed())return
    checking=true
    try{
      const ok=await ready()
      if(w!==wins.get('pos') || busy || w.webContents.isCrashed())return
      if(!ok){ if(!disconnected)focus(wins.get('home')); disconnected=true;send('offline') }
      if(ok && disconnected)send('reconnected')
    }finally{checking=false}
  },5000).unref()
}
if (!checkFolder) {
  const profile = path.join(app.getPath('appData'), 'Youleap POS Unified Preview');
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
}
app.enableSandbox()
app.commandLine.appendSwitch('disable-background-networking')
app.setAppUserModelId('com.youleap.pos.unified.preview')
if(!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance',()=>{if(app.isReady() && wins.has('home'))tools('home')})
  app.on('window-all-closed',()=>app.quit())
  app.whenReady().then(init)
}
