import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('bridge', {
  state: () => ipcRenderer.invoke('state'),
  login: () => ipcRenderer.invoke('login'),
  cancelLogin: () => ipcRenderer.invoke('cancel-login'),
  logout: () => ipcRenderer.invoke('logout'),
  start: () => ipcRenderer.invoke('start'),
  stop: () => ipcRenderer.invoke('stop'),
  setSettings: (s: unknown) => ipcRenderer.invoke('set-settings', s),
  setAutoStart: (enabled: boolean) => ipcRenderer.invoke('set-auto-start', enabled),
  regenKey: () => ipcRenderer.invoke('regen-key'),
  chooseCert: () => ipcRenderer.invoke('choose-cert'),
  useSelfSigned: () => ipcRenderer.invoke('use-self-signed'),
  renewCert: () => ipcRenderer.invoke('renew-cert'),
  exportCert: () => ipcRenderer.invoke('export-cert'),
  copy: (t: string) => ipcRenderer.invoke('copy', t),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  update: () => ipcRenderer.invoke('update'),
  getLogs: () => ipcRenderer.invoke('get-logs'),
  exportLogs: () => ipcRenderer.invoke('export-logs'),
  onLog: (cb: (entry: { id: number; line: string; details?: Record<string, string | number | boolean | null> }) => void) => {
    const h = (_: unknown, l: { id: number; line: string; details?: Record<string, string | number | boolean | null> }) => cb(l)
    ipcRenderer.on('log', h)
    return () => ipcRenderer.off('log', h)
  },
  onState: (cb: (state: unknown) => void) => {
    const h = (_: unknown, s: unknown) => cb(s)
    ipcRenderer.on('state', h)
    return () => ipcRenderer.off('state', h)
  },
})
