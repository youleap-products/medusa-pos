'use strict';

// Repeatable local DOM integration exercise. linkedom models DOM events,
// while the IPC handler, offline engine and SQLCipher store are the real code.
// This is not a Chromium, native Electron-window or physical terminal test.
const test=require('node:test');
const assert=require('node:assert/strict');
const {parseHTML}=require('linkedom');
const {readFileSync,mkdtempSync,rmSync}=require('node:fs');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {randomBytes}=require('node:crypto');
const vm=require('node:vm');
const {createEngine}=require('./engine.cjs');
const {openEncryptedDb}=require('./db.cjs');
const {registerOfflineIpc,CHANNELS}=require('./ipc.cjs');

const html=readFileSync(join(__dirname,'index.html'),'utf8');
const js=readFileSync(join(__dirname,'ui.js'),'utf8');

function loadRenderer(engine, {dropCommit=false}={}) {
  const {window,document}=parseHTML(html);
  const handlers=new Map();
  const url='file:///synthetic/demo/offline/index.html';
  const frame={url};
  const webContents={mainFrame:frame,getURL:()=>url,isDestroyed:()=>false};
  const dispose=registerOfflineIpc({
    ipcMain:{handle:(channel,fn)=>handlers.set(channel,fn),removeHandler:channel=>handlers.delete(channel)},
    webContents,engine,expectedUrl:url,
  });
  let commitCalls=0;
  window.hypOffline=Object.fromEntries(Object.entries(CHANNELS).map(([method,channel])=>[method,async(...args)=>{
    // Match the real preload's optional variant selection argument.
    if(method==='scan'&&args[1]===undefined)args=args.slice(0,1);
    if(method==='commitCash') commitCalls++;
    const result=await handlers.get(channel)({sender:webContents,senderFrame:frame},...args);
    if(!result.ok) throw Error(result.error);
    if(method==='commitCash'&&dropCommit) {
      dropCommit=false;
      throw Error('IPC_UNAVAILABLE'); // committed successfully, renderer missed its reply
    }
    return result.value;
  }]));
  const forbiddenNetwork=()=>{throw Error('Unexpected network operation');};
  vm.runInNewContext(js,{
    window,document,navigator:{onLine:false},Intl,Date,Number,String,Object,Array,Boolean,Error,console,
    fetch:forbiddenNetwork,XMLHttpRequest:forbiddenNetwork,WebSocket:forbiddenNetwork,
  });
  return {
    el:id=>document.getElementById(id),
    click:id=>document.getElementById(id).dispatchEvent(new window.Event('click')),
    submit:id=>document.getElementById(id).dispatchEvent(new window.Event('submit',{cancelable:true})),
    change:id=>document.getElementById(id).dispatchEvent(new window.Event('change')),
    commitCalls:()=>commitCalls,
    dispose,
  };
}

async function until(ui,predicate,description) {
  for(let i=0;i<400;i++) {
    if(predicate())return;
    await new Promise(resolve=>setTimeout(resolve,10));
  }
  assert.fail('Failed waiting for '+description+'; UI feedback: '+ui.el('feedback').textContent);
}

test('offline renderer: encrypted basket and prepared cash recover after restart; lost write reply never charges twice', {timeout:20000}, async t=>{
  const dir=mkdtempSync(join(tmpdir(),'you-pos-offline-ui-'));
  const file=join(dir,'demo.db');
  const key=randomBytes(32); // synthetic, private test key; never persisted
  let engine,ui;
  t.after(async()=>{
    ui?.dispose();
    try{await engine?.close();}finally{key.fill(0);rmSync(dir,{recursive:true,force:true});}
  });
  engine=createEngine(await openEncryptedDb(file,key,{create:true}));
  await engine.init();
  const validUntil=Date.now()+86400000;
  await engine.provision({
    tenantId:'demo-tenant',deviceId:'demo-register',branchId:'north',installationEpoch:'synthetic-ui-test',
    version:'v1',cursor:'c1',validUntil,
    policy:{cashEnabled:true,documentMode:'synthetic',validUntil},
    variants:[{id:'v1',barcode:'729000100001',name:'טבעת דמו',unitAgorot:25000,quota:10}],
    grant:{operatorId:'cashier-demo',role:'cashier',grantId:'demo-grant',validUntil},
  });
  ui=loadRenderer(engine);
  await until(ui,()=>!ui.el('unlock').disabled,'initial offline boot');
  assert.match(ui.el('network').textContent,/מנותקת/);
  ui.click('unlock');
  await until(ui,()=>!ui.el('register').hidden,'local unlock');
  ui.el('opening').value='0';
  ui.submit('open-form');
  await until(ui,()=>!ui.el('scan').disabled,'open local shift');
  for(let i=1;i<=2;i++){
    ui.el('barcode').value='729000100001';
    ui.submit('scan-form');
    await until(ui,()=>ui.el('item-count').textContent.includes(i+' יחידות')&&!ui.el('scan').disabled,'scan '+i);
  }
  ui.click('exact-cash');
  ui.submit('cash-form');
  await until(ui,()=>!ui.el('pending-cash').hidden&&!ui.el('confirm-cash').disabled,'prepared cash');
  assert.equal(ui.el('commit').disabled,true);
  assert.equal(ui.el('scan').disabled,true);
  assert.equal(ui.el('close-shift').disabled,true);
  const pending=(await engine.state()).pendingCash;
  assert.equal(pending.cashAgorot,50000);
  assert.equal((await engine.pendingEvents()).length,0);
  assert.equal(ui.commitCalls(),0);

  // Stop and reopen the actual encrypted database and renderer while the
  // original cash attempt is pending. Do not auto-confirm or re-prepare it.
  ui.dispose();
  await engine.close();
  engine=createEngine(await openEncryptedDb(file,key));
  await engine.init();
  ui=loadRenderer(engine,{dropCommit:true});
  await until(ui,()=>!ui.el('unlock').disabled,'restart boot');
  ui.click('unlock');
  await until(ui,()=>!ui.el('pending-cash').hidden&&!ui.el('confirm-cash').disabled,'restart pending attempt');
  assert.deepEqual((await engine.state()).pendingCash,pending);
  assert.equal(ui.el('commit').disabled,true);
  assert.equal(ui.el('scan').disabled,true);
  assert.equal(ui.commitCalls(),0);

  ui.el('confirm-cash').checked=true;
  ui.change('confirm-cash');
  await until(ui,()=>!ui.el('commit').disabled,'explicit confirmation');
  ui.submit('cash-form');
  // Actual engine committed, but IPC response is intentionally dropped. The
  // UI re-reads only, retains a warning and blocks further tender activity.
  await until(ui,()=>!ui.el('receipt').hidden&&ui.el('feedback').textContent.includes('בירור'),'lost response reconciliation');
  assert.equal(ui.commitCalls(),1);
  assert.equal(ui.el('commit').disabled,true);
  assert.equal(ui.el('scan').disabled,true);
  assert.equal(ui.el('close-shift').disabled,true);
  const state=await engine.state();
  assert.equal(state.latestReceipt.totalAgorot,50000);
  assert.equal(state.pendingCount,1);
  assert.equal(state.pendingCash,null);
  assert.equal((await engine.pendingEvents()).length,1);
  assert.equal(ui.el('receipt-id').textContent,state.latestReceipt.localSaleId);

  // Operator explicitly refreshes. Empty next cart, original receipt remains,
  // no second commit, and one outbox event is available for later replay.
  ui.click('refresh');
  await until(ui,()=>!ui.el('scan').disabled&&!ui.el('close-shift').disabled,'read-only refresh');
  assert.equal(ui.commitCalls(),1);
  assert.equal(ui.el('commit').disabled,true);
  assert.equal((await engine.state()).cart.lines.length,0);
  ui.el('counted').value='500';
  ui.submit('close-form');
  await until(ui,()=>ui.el('shift-state').textContent.includes('נסגרה'),'local shift close');
  const closed=await engine.state();
  assert.equal(closed.shift.varianceAgorot,0);
  assert.equal(closed.shift.cashSalesAgorot,50000);
  assert.equal((await engine.pendingEvents()).length,1);
  assert.equal(ui.commitCalls(),1);
});
