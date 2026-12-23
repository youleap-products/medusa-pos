'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {registerOfflineIpc,CHANNELS}=require('./ipc.cjs');

function fixture() {
  const expectedUrl='file:///synthetic/demo/offline/index.html';
  const frame={url:expectedUrl};
  const webContents={mainFrame:frame,isDestroyed:()=>false,getURL:()=>expectedUrl};
  const event={sender:webContents,senderFrame:frame};
  const handlers=new Map();
  const ipcMain={
    handle(channel,fn){assert.ok(!handlers.has(channel));handlers.set(channel,fn);},
    removeHandler(channel){handlers.delete(channel);},
  };
  const calls=[];
  const state={
    provisioned:true,unlocked:true,identity:{tenantId:'synthetic',deviceId:'demo-register',branchId:'north',installationEpoch:'e1',privateKey:'DO_NOT_EXPOSE'},
    snapshotVersion:'v1',cart:{id:'cart-demo',version:1,totalAgorot:2500,lines:[{name:'דמו',barcode:'123',quantity:1,unitAgorot:2500,lineAgorot:2500,variantId:'v1',token:'DO_NOT_EXPOSE'}]},
    catalog:[{id:'v1',name:'דמו',barcode:'123',unitAgorot:2500,quota:1,secret:'DO_NOT_EXPOSE'}],
    latestReceipt:{localSaleId:'sale-demo',totalAgorot:2500,tender:{id:'tender-demo',method:'cash',amountAgorot:2500,receivedAgorot:3000,changeAgorot:500,rawResponse:'DO_NOT_EXPOSE'},document:{id:'doc-demo',kind:'synthetic',status:'saved'}},
    pendingCount:1,token:'DO_NOT_EXPOSE',
  };
  const methods=['state','unlock','openShift','scan','remove','prepareCash','commitCash','closeShift'];
  const engine=Object.fromEntries(methods.map(name=>[name,async(...args)=>{
    calls.push([name,...args]);
    return name==='commitCash'?{receipt:state.latestReceipt,state}:state;
  }]));
  const dispose=registerOfflineIpc({ipcMain,webContents,engine,expectedUrl,grantId:'demo-grant'});
  return {expectedUrl,frame,webContents,event,handlers,engine,state,dispose,calls,get:method=>handlers.get(CHANNELS[method])};
}

test('exact main frame and URL only; input allowlist and no arbitrary method dispatch',async()=>{
  const f=fixture();
  assert.equal(f.handlers.size,8);
  for(const event of [
    null,
    {sender:{...f.webContents},senderFrame:f.frame},
    {sender:f.webContents,senderFrame:{...f.frame}},
    {...f.event,senderFrame:{url:'https://example.invalid/'}},
  ]) assert.deepEqual(await f.get('state')(event),{ok:false,error:'IPC_DENIED'});
  f.frame.url='file:///outside.html';
  assert.equal((await f.get('state')(f.event)).error,'IPC_DENIED');
  f.frame.url=f.expectedUrl;
  f.webContents.isDestroyed=()=>true;
  assert.equal((await f.get('state')(f.event)).error,'IPC_DENIED');
  f.webContents.isDestroyed=()=>false;
  f.webContents.getURL=()=>f.expectedUrl+'#external';
  assert.equal((await f.get('state')(f.event)).error,'IPC_DENIED');
  f.webContents.getURL=()=>f.expectedUrl;

  for(const [method,args] of [
    ['unlock',['untrusted-grant']],
    ['state',[{}]],
    ['scan',['bad/code']],
    ['scan',['valid','bad/id']],
    ['scan',['valid','id','extra']],
    ['remove',[{id:'v1'}]],
    ['openShift',[-1]],
    ['closeShift',[1.23]],
    ['commitCash',[{cartId:'cart-demo',cartVersion:1,cashAgorot:2500,card:'not-allowed'}]],
    ['commitCash',[{cartId:'cart-demo',cartVersion:1,cashAgorot:'2500'}]],
  ]) assert.equal((await f.get(method)(f.event,...args)).error,'INVALID_INPUT');
  assert.deepEqual(f.calls,[]);
  f.dispose();
  f.dispose();
  assert.equal(f.handlers.size,0);
});

test('safe projected states and exact stable checkout request; grant confined to main process',async()=>{
  const f=fixture();
  const opened=await f.get('unlock')(f.event);
  assert.equal(opened.ok,true);
  assert.deepEqual(f.calls,[['unlock','demo-grant']]);
  assert.equal(opened.value.catalog[0].barcode,'123');
  assert.equal(JSON.stringify(opened).includes('DO_NOT_EXPOSE'),false);
  const scan=await f.get('scan')(f.event,'123','v1');
  assert.equal(scan.ok,true);
  assert.deepEqual(f.calls.at(-1),['scan','123','v1']);
  const request={cartId:'cart-demo',cartVersion:1,cashAgorot:3000};
  const prepared=await f.get('prepareCash')(f.event,request);
  assert.equal(prepared.ok,true);
  assert.deepEqual(f.calls.at(-1),['prepareCash',request]);
  const commit=await f.get('commitCash')(f.event,request);
  assert.equal(commit.ok,true);
  assert.deepEqual(f.calls.at(-1),['commitCash',request]);
  assert.equal(commit.value.receipt.document.kind,'synthetic');
  assert.equal(commit.value.receipt.tender.changeAgorot,500);
  assert.equal(JSON.stringify(commit).includes('DO_NOT_EXPOSE'),false);
  f.state.unlocked=false;
  const locked=await f.get('state')(f.event);
  assert.equal(locked.value.cart,null);
  assert.equal(locked.value.latestReceipt,null);
  assert.deepEqual(locked.value.catalog,[]);
  f.engine.state=async()=>{throw Error('secret key path /private');};
  assert.deepEqual(await f.get('state')(f.event),{ok:false,error:'OPERATION_FAILED'});
  f.engine.state=async()=>{throw Error('NOT_A_PUBLIC_SECRET_123');};
  assert.deepEqual(await f.get('state')(f.event),{ok:false,error:'OPERATION_FAILED'});
  f.engine.state=async()=>{throw Error('LOCKED');};
  assert.deepEqual(await f.get('state')(f.event),{ok:false,error:'LOCKED'});
});
