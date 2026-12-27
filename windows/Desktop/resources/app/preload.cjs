'use strict'
const {contextBridge,ipcRenderer}=require('electron')
contextBridge.exposeInMainWorld('station',Object.freeze({
  open:()=>ipcRenderer.invoke('lab:open'),
  stop:()=>ipcRenderer.invoke('lab:stop'),
  scan:()=>ipcRenderer.invoke('lab:scan'),
  labels:()=>ipcRenderer.invoke('lab:labels'),
  receipt:()=>ipcRenderer.invoke('lab:receipt'),
  simulate:()=>ipcRenderer.invoke('lab:simulate'),
  print:()=>ipcRenderer.invoke('lab:print'),
  status:listener=>ipcRenderer.on('lab:state',(_e,code)=>listener(code))
}))
