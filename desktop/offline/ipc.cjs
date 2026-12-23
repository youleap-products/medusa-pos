'use strict';

// Exposed only to the one packaged offline register renderer. Device provisioning,
// encryption keys, network credentials, database access and synchronization stay
// in the main process. No user-provided IPC channel or SQL ever reaches the engine.
const CHANNELS = Object.freeze({
  state: 'hyp-offline:state',
  unlock: 'hyp-offline:unlock',
  openShift: 'hyp-offline:open-shift',
  scan: 'hyp-offline:scan',
  remove: 'hyp-offline:remove',
  prepareCash: 'hyp-offline:prepare-cash',
  commitCash: 'hyp-offline:commit-cash',
  closeShift: 'hyp-offline:close-shift',
});

const id = value => typeof value === 'string' && /^[A-Za-z0-9_:-]{1,128}$/.test(value);
const barcode = value => typeof value === 'string' && /^[A-Za-z0-9_:\-.]{1,128}$/.test(value);
const amount = value => Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000;
const version = value => Number.isSafeInteger(value) && value >= 0;
const exact = (obj, keys) => Boolean(obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key)));
// Explicit UI-facing errors only. Other errors (including uppercase strings
// which could themselves be secrets) are mapped to a generic code.
const PUBLIC_ERRORS = new Set([
  'NOT_PROVISIONED','LOCKED','GRANT_EXPIRED','CLOCK_ROLLBACK','PRICE_EXPIRED',
  'POLICY_EXPIRED','CASH_DISABLED','CART_PRICE_EXPIRED','SNAPSHOT_CHANGED',
  'AMBIGUOUS_BARCODE','BARCODE_NOT_FOUND','INVALID_BARCODE','INVALID_VARIANT',
  'QUOTA_EXCEEDED','INSUFFICIENT_CASH','NO_OPEN_SHIFT','SHIFT_ALREADY_OPEN',
  'CART_NOT_EMPTY','EMPTY_CART','STALE_CART','SALE_REPLAY_CONFLICT',
  'CASH_RECONCILIATION_REQUIRED','CASH_NOT_PREPARED','OPERATOR_CONFLICT',
  'VARIANT_REMOVED','INVALID_MONEY','INVALID_TENDER','UNLOCK_RATE_LIMIT',
  'UNLOCK_DENIED','LINE_NOT_FOUND','AMOUNT_OVERFLOW',
]);
const safeCode = error => PUBLIC_ERRORS.has(error?.message) ? error.message : 'OPERATION_FAILED';
const pick = (value, fields) => Object.fromEntries(fields.map(key => [key, value?.[key]]));
function publicReceipt(receipt) {
  if (!receipt) return null;
  return {
    ...pick(receipt,['localSaleId','totalAgorot','occurredAt']),
    lines: (receipt.lines || []).map(line => pick(line,['variantId','name','barcode','quantity','unitAgorot','lineAgorot'])),
    tender: pick(receipt.tender,['id','method','amountAgorot','receivedAgorot','changeAgorot']),
    document: pick(receipt.document,['id','kind','status']),
  };
}
function publicState(state) {
  return {
    ...pick(state,['provisioned','unlocked','snapshotVersion','cursor','validUntil','pendingCount','reviewCount','oldestPendingAt','lastSyncAt','blockedReason']),
    pendingCash: state.unlocked && state.pendingCash ? pick(state.pendingCash,['id','cartId','cartVersion','cashAgorot','preparedAt']) : null,
    identity: state.identity ? pick(state.identity,['tenantId','deviceId','branchId','installationEpoch']) : null,
    shift: state.unlocked && state.shift ? pick(state.shift,['id','openingAgorot','cashSalesAgorot','expectedCashAgorot','closedAt','countedAgorot','varianceAgorot','pendingCount']) : null,
    cart: state.unlocked && state.cart ? {
      ...pick(state.cart,['id','version','totalAgorot']),
      lines: (state.cart.lines || []).map(line => pick(line,['variantId','name','barcode','quantity','unitAgorot','lineAgorot'])),
    } : null,
    catalog: state.unlocked && Array.isArray(state.catalog) ? state.catalog.map(v => pick(v,['id','barcode','name','unitAgorot','quota'])) : [],
    latestReceipt: state.unlocked ? publicReceipt(state.latestReceipt) : null,
  };
}

function registerOfflineIpc({ ipcMain, webContents, engine, expectedUrl, grantId = 'demo-grant' }) {
  if (typeof expectedUrl !== 'string' || !expectedUrl.startsWith('file://') || !id(grantId))
    throw Error('INVALID_OFFLINE_IPC_CONFIGURATION');

  function authorized(event) {
    const frame = event?.senderFrame;
    // Object identity binds the sender and its main frame to this exact window.
    // Reject stale, reloaded external documents, iframes and other windows.
    return !webContents.isDestroyed?.() && event?.sender === webContents &&
      frame != null && frame === webContents.mainFrame &&
      frame.url === expectedUrl && webContents.getURL() === expectedUrl;
  }
  const tenderArgs = args => args.length === 1 && exact(args[0],['cartId','cartVersion','cashAgorot']) &&
    id(args[0].cartId) && version(args[0].cartVersion) && amount(args[0].cashAgorot);
  const validate = {
    state: args => args.length === 0,
    unlock: args => args.length === 0,
    openShift: args => args.length === 1 && amount(args[0]),
    scan: args => (args.length === 1 || args.length === 2 && id(args[1])) && barcode(args[0]),
    remove: args => args.length === 1 && id(args[0]),
    prepareCash: tenderArgs,
    commitCash: tenderArgs,
    closeShift: args => args.length === 1 && amount(args[0]),
  };
  const registered = [];
  try {
    for (const [method, channel] of Object.entries(CHANNELS)) {
      ipcMain.handle(channel, async (event, ...args) => {
        try {
          if (!authorized(event)) return {ok:false,error:'IPC_DENIED'};
          if (!validate[method](args)) return {ok:false,error:'INVALID_INPUT'};
          const result = method === 'unlock'
            ? await engine.unlock(grantId)
            : await engine[method](...args);
          const value = method === 'commitCash'
            ? {receipt:publicReceipt(result.receipt),state:publicState(result.state)}
            : publicState(result);
          return {ok:true,value};
        } catch (error) {
          return {ok:false,error:safeCode(error)};
        }
      });
      registered.push(channel);
    }
  } catch (error) {
    registered.forEach(channel => ipcMain.removeHandler(channel));
    throw error;
  }
  return () => registered.splice(0).forEach(channel => ipcMain.removeHandler(channel));
}

module.exports = { registerOfflineIpc, CHANNELS };
