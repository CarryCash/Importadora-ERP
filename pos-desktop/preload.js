'use strict';
// Solo la pantalla de configuración usa esto: probar y guardar la dirección del servidor.
const { contextBridge, ipcRenderer } = require('electron');

if (location.protocol === 'file:') contextBridge.exposeInMainWorld('caja', {
  getConfig: () => ipcRenderer.invoke('caja:get-config'),
  test: (address) => ipcRenderer.invoke('caja:test', String(address)),
  save: (address) => ipcRenderer.invoke('caja:save', String(address)),
  cancel: () => ipcRenderer.invoke('caja:cancel'),
});
