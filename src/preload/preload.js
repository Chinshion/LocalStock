const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('stockBridge', {
  // Config & settings
  getConfig: () => ipcRenderer.invoke('config:get'),
  saveConfig: (partial) => ipcRenderer.invoke('config:save', partial),
  updateSettings: (partialSettings) => ipcRenderer.invoke('settings:update', partialSettings),

  // Window control
  hideWindow: () => ipcRenderer.invoke('window:hide'),
  quitApp: () => ipcRenderer.invoke('window:quit'),
  setClickThrough: (enabled) => ipcRenderer.invoke('window:set-click-through', enabled),
  expandForDrawer: (deltaHeight) => ipcRenderer.invoke('window:expand-for-drawer', deltaHeight),
  restoreFromDrawer: () => ipcRenderer.invoke('window:restore-from-drawer'),
  startResize: (dir) => ipcRenderer.send('window:resize-start', dir),
  moveResize: () => ipcRenderer.send('window:resize-move'),
  endResize: () => ipcRenderer.send('window:resize-end'),

  // Stock data
  getQuotes: (symbols) => ipcRenderer.invoke('stock:quotes', symbols),
  searchStocks: (query) => ipcRenderer.invoke('stock:search', query),
  getIntraday: (symbol, fullCode) => ipcRenderer.invoke('stock:intraday', symbol, fullCode),
  getKline: (symbol, fullCode, period, count) =>
    ipcRenderer.invoke('stock:kline', symbol, fullCode, period, count),

  // Main -> Renderer push events
  onSettingsUpdated: (handler) => {
    const listener = (_, settings) => handler(settings);
    ipcRenderer.on('config:settings-updated', listener);
    return () => ipcRenderer.removeListener('config:settings-updated', listener);
  },
  onClickThroughChanged: (handler) => {
    const listener = (_, enabled) => handler(enabled);
    ipcRenderer.on('window:click-through-changed', listener);
    return () => ipcRenderer.removeListener('window:click-through-changed', listener);
  },
  onVisibilityChanged: (handler) => {
    const listener = (_, visible) => handler(visible);
    ipcRenderer.on('window:visibility-changed', listener);
    return () => ipcRenderer.removeListener('window:visibility-changed', listener);
  },
  onSystemResume: (handler) => {
    const listener = () => handler();
    ipcRenderer.on('system:resume', listener);
    return () => ipcRenderer.removeListener('system:resume', listener);
  }
});
