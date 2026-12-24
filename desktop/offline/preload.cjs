'use strict';

// Sandbox preload: only Electron's narrow IPC APIs. No require of local
// application modules (which sandboxed preload cannot rely on).
const { contextBridge, ipcRenderer } = require('electron');
const invoke = async (channel, ...args) => {
  const response = await ipcRenderer.invoke(channel, ...args);
  if (!response || response.ok !== true) throw Error(response?.error || 'IPC_UNAVAILABLE');
  return response.value;
};
contextBridge.exposeInMainWorld('hypOffline', Object.freeze({
  state: () => invoke('hyp-offline:state'),
  unlock: () => invoke('hyp-offline:unlock'),
  openShift: openingAgorot => invoke('hyp-offline:open-shift', openingAgorot),
  scan: (barcode, variantId) => variantId === undefined ? invoke('hyp-offline:scan', barcode) : invoke('hyp-offline:scan', barcode,variantId),
  remove: variantId => invoke('hyp-offline:remove', variantId),
  prepareCash: ({cartId,cartVersion,cashAgorot}) => invoke('hyp-offline:prepare-cash',{cartId,cartVersion,cashAgorot}),
  commitCash: ({cartId,cartVersion,cashAgorot}) => invoke('hyp-offline:commit-cash',{cartId,cartVersion,cashAgorot}),
  closeShift: countedAgorot => invoke('hyp-offline:close-shift',countedAgorot),
}));
