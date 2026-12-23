import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('bridge', {
  state: () => ipcRenderer.invoke('state'),
  login: () => ipcRenderer.invoke('login'),
  cancelLogin: () => ipcRenderer.invoke('cancel-login'),
  logout: () => ipcRenderer.invoke('logout'),
  start: () => ipcRenderer.invoke('start'),
  stop: () => ipcRenderer.invoke('stop'),
  setSettings: (s: unknown) => ipcRenderer.invoke('set-settings', s),
  regenKey: () => ipcRenderer.invoke('regen-key'),
  copy: (t: string) => ipcRenderer.invoke('copy', t),
  onLog: (cb: (line: string) => void) => {
    const h = (_: unknown, l: string) => cb(l)
    ipcRenderer.on('log', h)
    return () => ipcRenderer.off('log', h)
  },
})
