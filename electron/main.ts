import type http from 'node:http'
import path from 'node:path'
import os from 'node:os'
import { BrowserWindow, Menu, Tray, app, clipboard, ipcMain } from 'electron'
import { cancelLogin, login } from './auth'
import { HIDDEN_ARG, autoStartSupported, setAutoStart } from './autostart'
import { createProxy } from './proxy'
import { type Settings, loadSettings, loadTokens, newKey, saveSettings, saveTokens } from './store'
import { trayIcon } from './tray-icon'

let win: BrowserWindow | null = null
let tray: Tray | null = null
let server: http.Server | null = null
let settings: Settings
let tokens = null as ReturnType<typeof loadTokens>
let serverError = ''
let quitting = false

const log = (line: string) => win?.webContents.send('log', `${new Date().toLocaleTimeString('en-GB')}  ${line}`)

function state() {
  return {
    settings,
    running: !!server?.listening,
    serverError,
    autoStartSupported: autoStartSupported(),
    account: tokens && { email: tokens.email, plan: tokens.plan },
    baseUrl: `http://127.0.0.1:${settings.port}/v1`,
    lanUrls: Object.values(os.networkInterfaces())
      .flat()
      .filter((i) => i && i.family === 'IPv4' && !i.internal)
      .map((i) => `http://${i!.address}:${settings.port}/v1`),
  }
}

/** Tells an open window that the state changed outside it (from the tray menu, or a server that failed). */
function pushState() {
  win?.webContents.send('state', state())
  updateTray()
}

function stopServer() {
  return new Promise<void>((r) => {
    if (!server) return r()
    server.closeAllConnections?.()
    server.close(() => r())
    server = null
  }).finally(updateTray)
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
  updateTray()
}

function createWindow() {
  win = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 640,
    minHeight: 600,
    show: false,
    backgroundColor: '#0a0a14',
    autoHideMenuBar: true,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 16 } }
      : { titleBarStyle: 'hidden' as const, titleBarOverlay: { color: '#0a0a14', symbolColor: '#e8e9f3', height: 48 } }),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true },
  })
  win.once('ready-to-show', () => win?.show())
  // Closing the window keeps the app and its server running in the tray; Quit in the tray menu ends it.
  win.on('close', (e) => {
    if (quitting) return
    e.preventDefault()
    win?.hide()
    if (process.platform === 'darwin') app.dock?.hide()
  })
  win.on('closed', () => (win = null))
  if (process.env.VITE_DEV_URL) void win.loadURL(process.env.VITE_DEV_URL)
  else void win.loadFile(path.join(__dirname, '../dist/index.html'))
}

/** Brings the window up, creating it the first time (a login start runs without one until it is asked for). */
function showWindow() {
  if (process.platform === 'darwin') void app.dock?.show()
  if (!win) return createWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function quit() {
  quitting = true
  app.quit()
}

function updateTray() {
  if (!tray) return
  const running = !!server?.listening
  const status = running ? `Server running · :${settings.port}` : 'Server stopped'
  tray.setImage(trayIcon(running))
  tray.setToolTip(`GPT Bridge — ${status}`)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Open GPT Bridge', click: showWindow },
      { type: 'separator' },
      { label: status, enabled: false },
      running
        ? { label: 'Stop server', click: () => void stopServer().then(pushState) }
        : { label: 'Start server', enabled: !!tokens, click: () => void startServer().then(pushState) },
      { type: 'separator' },
      { label: 'Quit', click: quit },
    ]),
  )
}

function createTray() {
  tray = new Tray(trayIcon(false))
  // Windows and most Linux desktops: a left click opens the app, a right click shows the menu.
  // macOS shows the menu on any click, and some Linux desktops only support the menu; it has "Open" for both.
  tray.on('click', showWindow)
  updateTray()
}

// One copy only: starting the app again brings the running copy to the front instead.
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => showWindow())

  app.whenReady().then(() => {
    settings = loadSettings()
    tokens = loadTokens()

    ipcMain.handle('state', () => state())
    ipcMain.handle('login', async () => {
      tokens = await login()
      saveTokens(tokens)
      log(`Signed in: ${tokens.email}`)
      updateTray()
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
    ipcMain.handle('set-auto-start', (_, enabled: boolean) => {
      if (!autoStartSupported()) throw new Error('Start with system works only in the built app.')
      setAutoStart(!!enabled)
      settings = { ...settings, autoStart: !!enabled }
      saveSettings(settings)
      return state()
    })
    ipcMain.handle('regen-key', () => {
      settings = { ...settings, apiKey: newKey() }
      saveSettings(settings)
      return state()
    })
    ipcMain.handle('copy', (_, t: string) => clipboard.writeText(String(t)))

    // Re-register on every start so the entry follows the app if it was moved.
    if (settings.autoStart) {
      try {
        setAutoStart(true)
      } catch (e) {
        console.error('Could not refresh the login entry:', e)
      }
    }

    createTray()
    if (process.argv.includes(HIDDEN_ARG)) {
      if (process.platform === 'darwin') app.dock?.hide()
    } else {
      createWindow()
    }
    if (tokens) void startServer()
  })

  // macOS: clicking the Dock icon brings the window back.
  app.on('activate', showWindow)
  app.on('before-quit', () => (quitting = true))
  // The app lives in the tray, so closing every window does not end it.
  app.on('window-all-closed', () => {})
}
