'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {readFileSync} = require('node:fs');
const vm = require('node:vm');
const policy = require('./policy.cjs');

const tick = () => new Promise(resolve => setImmediate(resolve));
async function boot({lock = true, failFirst = false, retry = false} = {}) {
  const app = new EventEmitter();
  const calls = {urls: [], dialogs: 0, shown: 0, quit: 0, focused: 0};
  const session = new EventEmitter();
  session.setProxy = async proxy => {calls.proxy=proxy.mode;};
  session.setPermissionRequestHandler = fn => {calls.permissionRequest=fn;};
  session.setPermissionCheckHandler = fn => {calls.permissionCheck=fn;};
  session.setDevicePermissionHandler = fn => {calls.devicePermission=fn;};
  session.webRequest = {
    onBeforeRequest(fn) {calls.before=fn;},
    onHeadersReceived(fn) {calls.headers=fn;}
  };
  app.requestSingleInstanceLock = () => lock;
  app.quit = () => {calls.quit++;};
  app.whenReady = () => Promise.resolve();
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      calls.options=options;
      calls.window=this;
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = fn => {calls.popup=fn;};
    }
    async loadURL(url) {
      calls.urls.push(url);
      if (failFirst && calls.urls.length === 1) throw Error('unavailable');
    }
    show() {calls.shown++;}
    isDestroyed() {return false;}
    isMinimized() {return false;}
    focus() {calls.focused++;}
    close() {this.emit('closed'); app.emit('window-all-closed');}
  }
  const electron = {
    app, BrowserWindow,
    session:{fromPartition(name, options) {
      calls.partition=name; calls.cache=options.cache;
      return session;
    }},
    dialog:{
      async showMessageBox() {calls.dialogs++; return {response:retry?0:1};},
      showErrorBox() {calls.dialogs++;}
    },
    Menu:{setApplicationMenu(menu) {calls.menu=menu;}}
  };
  // Use the real main file with only the Electron host replaced by stubs;
  // no Electron runtime, external navigation or live transactions in this test.
  vm.runInNewContext(readFileSync(require.resolve('./main.cjs'), 'utf8'), {
    require(name) {
      if (name === 'electron') return electron;
      if (name === './policy.cjs') return policy;
      throw Error('unexpected module: ' + name);
    }
  });
  await tick();
  return {app, calls, session};
}
function prevented(emitter, eventName, details = {}) {
  let blocked = false;
  emitter.emit(eventName, {...details, preventDefault() {blocked = true;}});
  return blocked;
}
test('main process opens only the existing demo with a sandboxed, isolated window', async () => {
  const {app,calls,session} = await boot();
  assert.deepEqual(calls.urls,[policy.HOME]);
  assert.equal(calls.shown,1);
  assert.equal(calls.proxy,'direct');
  assert.equal(calls.cache,false);
  assert.ok(!calls.partition.startsWith('persist:'));
  const w=calls.options.webPreferences;
  assert.equal(w.sandbox,true);
  assert.equal(w.contextIsolation,true);
  assert.equal(w.webSecurity,true);
  for (const key of ['nodeIntegration','nodeIntegrationInWorker','nodeIntegrationInSubFrames','webviewTag','devTools','allowRunningInsecureContent']) assert.equal(w[key],false);
  assert.equal(w.preload,undefined);
  assert.equal(calls.permissionCheck(),false);
  assert.equal(calls.devicePermission(),false);
  calls.permissionRequest(null,'camera',ok=>assert.equal(ok,false));
  assert.equal(calls.popup().action,'deny');
  calls.before({url:'https://example.invalid/',method:'GET',resourceType:'mainFrame'}, r=>assert.equal(r.cancel,true));
  calls.headers({url:policy.HOME,method:'GET',resourceType:'mainFrame',statusCode:200},r=>assert.equal(r.cancel,true));
  assert.equal(prevented(session,'will-download'),true);
  const wc=calls.window.webContents;
  assert.equal(prevented(wc,'will-navigate',{url:policy.HOME}),false);
  assert.equal(prevented(wc,'will-navigate',{url:'https://example.invalid/'}),true);
  assert.equal(prevented(wc,'will-frame-navigate',{url:policy.HOME,isMainFrame:false}),true);
  assert.equal(prevented(wc,'will-redirect'),true);
  assert.equal(prevented(wc,'will-attach-webview'),true);
  let authCanceled = false;
  app.emit('login', {preventDefault() {}}, null, {}, {}, (...args)=>{authCanceled = args.length === 0;});
  assert.equal(authCanceled,true);
  app.emit('second-instance');
  assert.equal(calls.focused,1);
  assert.deepEqual(calls.urls,[policy.HOME]);
});
test('unavailable demo does not retry automatically or connect elsewhere', async () => {
  const {calls} = await boot({failFirst:true});
  assert.deepEqual(calls.urls,[policy.HOME]);
  assert.equal(calls.dialogs,1);
  assert.equal(calls.shown,0);
  assert.equal(calls.quit,1);
});
test('explicit retry is only a GET navigation, not a re-submission', async () => {
  const {calls}=await boot({failFirst:true,retry:true});
  assert.deepEqual(calls.urls,[policy.HOME,policy.HOME]);
  assert.equal(calls.shown,1);
});
test('second instance exits without opening a second window', async () => {
  const {calls}=await boot({lock:false});
  assert.equal(calls.quit,1);
  assert.equal(calls.urls.length,0);
});
