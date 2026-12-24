'use strict';

const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {randomUUID}=require('node:crypto');
const {openLocalEncryptedStore}=require('./db.cjs');
const {createEngine}=require('./engine.cjs');
const {registerOfflineIpc}=require('./ipc.cjs');
const {createSyncWorker}=require('./sync.cjs');

function demoSnapshot(now=Date.now()) {
  const expires=now+30*24*60*60*1000; // synthetic policy only, not a merchant decision
  return {
    tenantId:'synthetic-you-pos', deviceId:'demo-register-'+randomUUID(),
    branchId:'demo-north', installationEpoch:randomUUID(),
    version:'demo-v1',cursor:'demo-1',validUntil:expires,
    policy:{cashEnabled:true,documentMode:'synthetic',validUntil:expires},
    grant:{operatorId:'demo-cashier',role:'cashier',grantId:'demo-grant',validUntil:expires},
    variants:[
      {id:'demo-variant-1',barcode:'729000100001',name:'מוצר דמו 1',unitAgorot:25000,quota:12},
      {id:'demo-variant-2',barcode:'729000100002',name:'מוצר דמו 2',unitAgorot:14990,quota:12},
      {id:'demo-variant-3',barcode:'729000100003',name:'מוצר דמו 3',unitAgorot:17990,quota:12},
    ],
  };
}
async function openOfflineDemo({app,BrowserWindow,session,ipcMain,safeStorage,provision=false,transport}) {
  const dir=path.join(app.getPath('userData'),'isolated-offline-demo-v1');
  const db=await openLocalEncryptedStore({directory:dir,safeStorage,provision});
  const engine=createEngine(db);
  let win,dispose,worker,closing;
  const shutdown=()=>closing??=(async()=>{
    dispose?.();
    try { await worker?.stop(); } finally { await engine.close(); }
  })();
  try {
    await engine.init();
    if (provision) await engine.provision(demoSnapshot());
    if (!(await engine.state()).provisioned) throw Error('OFFLINE_ENROLLMENT_REQUIRED');
    const uiPath=path.join(__dirname,'index.html');
    const url=pathToFileURL(uiPath).href;
    const expected=new Map([
      [url,'mainFrame'],
      [pathToFileURL(path.join(__dirname,'ui.js')).href,'script'],
      [pathToFileURL(path.join(__dirname,'ui.css')).href,'stylesheet']
    ]);
    const isolated=session.fromPartition('hyp-offline-register',{cache:false});
    await isolated.setProxy({mode:'direct'});
    isolated.setPermissionRequestHandler((_contents,_permission,reply)=>reply(false));
    isolated.setPermissionCheckHandler(()=>false);
    isolated.setDevicePermissionHandler(()=>false);
    isolated.on('will-download',ev=>ev.preventDefault());
    isolated.webRequest.onBeforeRequest((detail,reply)=>reply({
      cancel:detail.method!=='GET'||expected.get(detail.url)!==detail.resourceType
    }));
    win=new BrowserWindow({
      width:1240,height:900,minWidth:890,minHeight:650,show:false,
      title:'You POS HYP · קופת דמו אופליין',autoHideMenuBar:true,
      webPreferences:{
        session:isolated,sandbox:true,contextIsolation:true,nodeIntegration:false,
        nodeIntegrationInWorker:false,nodeIntegrationInSubFrames:false,
        webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,
        devTools:false,spellcheck:false,preload:path.join(__dirname,'preload.cjs')
      }
    });
    const contents=win.webContents;
    contents.setWindowOpenHandler(()=>({action:'deny'}));
    contents.on('will-attach-webview',event=>event.preventDefault());
    contents.on('will-redirect',event=>event.preventDefault());
    contents.on('will-navigate',event=>{if(event.url!==url)event.preventDefault();});
    contents.on('will-frame-navigate',event=>{if(!event.isMainFrame||event.url!==url)event.preventDefault();});
    // An explicitly injected, authenticated adapter is required. The shipped
    // demo has no transport, remote URL or credentials; its outbox stays local.
    if (transport) worker=createSyncWorker({engine,transport});
    const cashierEngine={...engine,async commitCash(args){
      const result=await engine.commitCash(args); worker?.wake(); return result;
    }};
    dispose=registerOfflineIpc({ipcMain,webContents:contents,engine:cashierEngine,expectedUrl:url,grantId:'demo-grant'});
    win.on('closed',()=>{
      // Committed SQLite records are already durable; no new dispatch at close.
      shutdown().catch(()=>{});
    });
    await win.loadFile(uiPath);
    win.show();
    worker?.start();
    return win;
  } catch(error) {
    if(win&&!win.isDestroyed())win.destroy();
    await shutdown().catch(()=>{});
    throw error;
  }
}
module.exports={openOfflineDemo,demoSnapshot};
