const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('wyrmDesktop', {
  getVersion: () => ipcRenderer.invoke('wyrm:version'),
  getLaunchInfo: () => ipcRenderer.invoke('wyrm:launch-info'),
  checkForUpdates: () => ipcRenderer.invoke('wyrm:check-update'),
  downloadUpdate: () => ipcRenderer.invoke('wyrm:download-update'),
  installUpdate: () => ipcRenderer.invoke('wyrm:install-update'),
  onUpdateEvent: (callback) => {
    const listener = (_event, payload) => callback(payload)
    ipcRenderer.on('wyrm:update', listener)
    return () => ipcRenderer.removeListener('wyrm:update', listener)
  },
})
