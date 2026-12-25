'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('autohd', {
  info: () => ipcRenderer.invoke('app:info'),
  checkAi: () => ipcRenderer.invoke('ai:check'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (s) => ipcRenderer.invoke('settings:set', s),
  addFiles: () => ipcRenderer.invoke('dialog:addFiles'),
  addFolder: () => ipcRenderer.invoke('dialog:addFolder'),
  chooseOutputDir: () => ipcRenderer.invoke('dialog:outputDir'),
  expandPaths: (paths) => ipcRenderer.invoke('files:expand', paths),
  pathForFile: (file) => { try { return webUtils.getPathForFile(file); } catch (_) { return ''; } },
  inspect: (file) => ipcRenderer.invoke('video:inspect', file),
  preview: (file, opts, at) => ipcRenderer.invoke('video:preview', { file, opts, at }),
  start: (items, opts) => ipcRenderer.invoke('queue:start', { items, opts }),
  cancel: (id) => ipcRenderer.invoke('queue:cancel', id),
  showItem: (p) => ipcRenderer.invoke('shell:showItem', p),
  openPath: (p) => ipcRenderer.invoke('shell:openPath', p),
  openBrand: () => ipcRenderer.invoke('shell:openBrand'),
  onJob: (cb) => ipcRenderer.on('job:update', (_e, d) => cb(d)),
  onBatchFinished: (cb) => ipcRenderer.on('batch:finished', (_e, d) => cb(d)),
  onSmokeAdd: (cb) => ipcRenderer.on('smoke:add', (_e, d) => cb(d)),
});
