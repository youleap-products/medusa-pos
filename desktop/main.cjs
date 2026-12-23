'use strict';

const {app, BrowserWindow, dialog, session, Menu, ipcMain, safeStorage} = require('electron');
const {HOME, allowRequest, allowResponse} = require('./policy.cjs');

let window;
let opening = false;

async function openRegister() {
  if (opening || window) return;
  opening = true;
  // Ephemeral renderer storage; authoritative sale/recovery state stays on
  // the demo service. This shell never sends a checkout on its own.
  const isolated = session.fromPartition('hyp-demo-register', {cache: false});
  await isolated.setProxy({mode: 'direct'});
  isolated.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  isolated.setPermissionCheckHandler(() => false);
  isolated.setDevicePermissionHandler(() => false);
  isolated.on('will-download', event => event.preventDefault());
  isolated.webRequest.onBeforeRequest((details, reply) => reply({cancel: !allowRequest(details)}));
  isolated.webRequest.onHeadersReceived((details, reply) => reply({cancel: !allowResponse(details)}));

  const candidate = new BrowserWindow({
    width: 1200, height: 860, minWidth: 860, minHeight: 650,
    title: 'You POS HYP · דמו בלבד', show: false, autoHideMenuBar: true,
    webPreferences: {
      session: isolated, sandbox: true, contextIsolation: true,
      nodeIntegration: false, nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false, webSecurity: true,
      allowRunningInsecureContent: false, webviewTag: false,
      devTools: false, spellcheck: false
    }
  });
  window = candidate;
  const contents = candidate.webContents;
  contents.setWindowOpenHandler(() => ({action: 'deny'}));
  contents.on('will-attach-webview', event => event.preventDefault());
  contents.on('will-redirect', event => event.preventDefault());
  contents.on('will-navigate', (event) => {
    if (event.url !== HOME) event.preventDefault();
  });
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame || event.url !== HOME) event.preventDefault();
  });
  candidate.on('closed', () => {window = undefined;});
  try {
    await candidate.loadURL(HOME);
    if (!candidate.isDestroyed()) candidate.show();
  } catch {
    // Never substitute a different host or re-submit a payment. The cashier
    // chooses whether to open the existing register again or quit.
    if (candidate.isDestroyed()) return;
    const {response} = await dialog.showMessageBox({
      type: 'warning', title: 'You POS HYP · דמו בלבד',
      message: 'אין חיבור לקופת הדמו המקומית.',
      detail: 'יש להפעיל את שרת הדמו הקיים בכתובת 127.0.0.1:8790. לא בוצעה עסקה חדשה. אין להזין פרטים אמיתיים.',
      buttons: ['ניסיון חיבור מחדש', 'יציאה'], defaultId: 1, cancelId: 1, noLink: true
    });
    if (response === 0 && !candidate.isDestroyed()) {
      // A GET of the existing screen only. No checkout or refund retry.
      try {
        await candidate.loadURL(HOME);
        candidate.show();
      } catch {
        dialog.showErrorBox('You POS HYP', 'קופת הדמו אינה זמינה. אפשר לפתוח את האפליקציה מחדש לאחר הפעלת השרת.');
        candidate.close();
      }
    } else {
      candidate.close();
    }
  } finally {
    opening = false;
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.focus();
    }
  });
  app.on('login', (event, _contents, _details, _authInfo, reply) => {
    event.preventDefault();
    reply(); // cancel, never request or supply Basic authentication credentials
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    // Preserve the existing connected demo. Offline enrollment or boot is an
    // explicit development mode; it never falls back to plain SQLite or the web.
    const provision=Boolean(app.commandLine?.hasSwitch('provision-offline-demo'));
    const offline=provision||Boolean(app.commandLine?.hasSwitch('offline-demo'));
    if (!offline) return openRegister();
    const {openOfflineDemo}=require('./offline/launch.cjs');
    return openOfflineDemo({app,BrowserWindow,session,ipcMain,safeStorage,provision})
      .then(win=>{window=win;});
  }).catch(() => {
    dialog.showErrorBox('You POS HYP', 'לא ניתן להפעיל את קופת הדמו. אם נבחר מצב אופליין יש לבדוק רישום עמדה, הצפנה וזמינות המסד. לא נוצר תחליף למסד קיים.');
    app.quit();
  });
}
