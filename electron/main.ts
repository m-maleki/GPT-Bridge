import type http from 'node:http'
import path from 'node:path'
import os from 'node:os'
import { BrowserWindow, app, clipboard, ipcMain } from 'electron'
import { cancelLogin, login } from './auth'
import { createProxy } from './proxy'
import { type Settings, loadSettings, loadTokens, newKey, saveSettings, saveTokens } from './store'

let win: BrowserWindow | null = null
let server: http.Server | null = null
let settings: Settings
let tokens = null as ReturnType<typeof loadTokens>
let serverError = ''

const log = (line: string) => win?.webContents.send('log', `${new Date().toLocaleTimeString('en-GB')}  ${line}`)

function state() {
  return {
    settings,
    running: !!server?.listening,
    serverError,
    account: tokens && { email: tokens.email, plan: tokens.plan },
    baseUrl: `http://127.0.0.1:${settings.port}/v1`,
    lanUrls: Object.values(os.networkInterfaces())
      .flat()
      .filter((i) => i && i.family === 'IPv4' && !i.internal)
      .map((i) => `http://${i!.address}:${settings.port}/v1`),
  }
}

function stopServer() {
  return new Promise<void>((r) => {
    if (!server) return r()
    server.closeAllConnections?.()
    server.close(() => r())
    server = null
  })
}

async function startServer() {
  await stopServer()
  serverError = ''
  const s = createProxy({
    getTokens: () => tokens,
    setTokens: (t) => {
      tokens = t
      saveTokens(t)
    },
    getKey: () => settings.apiKey,
    log,
  })
  await new Promise<void>((resolve) => {
    s.once('error', (e: NodeJS.ErrnoException) => {
      serverError = e.code === 'EADDRINUSE' ? `Port ${settings.port} is already in use` : e.message
      resolve()
    })
    s.listen(settings.port, settings.lan ? '0.0.0.0' : '127.0.0.1', () => {
      server = s
      log(`Server listening on port ${settings.port}`)
      resolve()
    })
  })
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 640,
    minHeight: 600,
    backgroundColor: '#0a0a14',
    autoHideMenuBar: true,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 16 } }
      : { titleBarStyle: 'hidden' as const, titleBarOverlay: { color: '#0a0a14', symbolColor: '#e8e9f3', height: 48 } }),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true },
  })
  if (process.env.VITE_DEV_URL) void win.loadURL(process.env.VITE_DEV_URL)
  else void win.loadFile(path.join(__dirname, '../dist/index.html'))
}

app.whenReady().then(() => {
  settings = loadSettings()
  tokens = loadTokens()

  ipcMain.handle('state', () => state())
  ipcMain.handle('login', async () => {
    tokens = await login()
    saveTokens(tokens)
    log(`Signed in: ${tokens.email}`)
    return state()
  })
  ipcMain.handle('cancel-login', () => cancelLogin())
  ipcMain.handle('logout', async () => {
    tokens = null
    saveTokens(null)
    await stopServer()
    return state()
  })
  ipcMain.handle('start', async () => {
    await startServer()
    return state()
  })
  ipcMain.handle('stop', async () => {
    await stopServer()
    return state()
  })
  ipcMain.handle('set-settings', async (_, s: Partial<Settings>) => {
    const wasRunning = !!server
    settings = { ...settings, port: Number(s.port) || settings.port, lan: !!s.lan }
    saveSettings(settings)
    if (wasRunning) await startServer()
    return state()
  })
  ipcMain.handle('regen-key', () => {
    settings = { ...settings, apiKey: newKey() }
    saveSettings(settings)
    return state()
  })
  ipcMain.handle('copy', (_, t: string) => clipboard.writeText(String(t)))

  createWindow()
  if (tokens) void startServer()
})

app.on('window-all-closed', () => app.quit())
