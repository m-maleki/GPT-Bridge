import fs from 'node:fs'
import type http from 'node:http'
import type https from 'node:https'
import path from 'node:path'
import os from 'node:os'
import { BrowserWindow, Menu, Tray, app, clipboard, dialog, ipcMain, screen } from 'electron'
import { cancelLogin, login } from './auth'
import { HIDDEN_ARG, autoStartSupported, setAutoStart } from './autostart'
import { createProxy } from './proxy'
import {
  type Settings,
  loadSelfSigned,
  loadSettings,
  loadTokens,
  newKey,
  saveSelfSigned,
  saveSettings,
  saveTokens,
} from './store'
import { type TlsMaterial, describe, generateSelfSigned, isExpiring, leafPem, loadCustom } from './tls'
import { trayIcon } from './tray-icon'
import { checkForUpdates, startUpdater, update as runUpdate, updateState } from './updater'

let win: BrowserWindow | null = null
let tray: Tray | null = null
let server: http.Server | https.Server | null = null
let settings: Settings
let tokens = null as ReturnType<typeof loadTokens>
let serverError = ''
let quitting = false
/** The certificate the HTTPS server uses, so the built-in test panel can trust it and the user can export it. */
let tlsMaterial: TlsMaterial | null = null
type LogEntry = { id: number; line: string; details?: Record<string, string | number | boolean | null> }
const logHistory: LogEntry[] = []
let nextLogId = 1

const log = (line: string, details?: Record<string, string | number | boolean | null>) => {
  const entry = { id: nextLogId++, line: `${new Date().toLocaleTimeString('en-GB')}  ${line}`, ...(details && { details }) }
  logHistory.push(entry)
  if (logHistory.length > 5000) logHistory.splice(0, logHistory.length - 5000)
  win?.webContents.send('log', entry)
}

const customCert = () => !!(settings.certFile && settings.keyFile)

/**
 * The certificate for HTTPS: the user's own files, or the app's self-signed one. That one is made again only when
 * it is missing or close to expiring, since clients must trust each new one; new addresses are shown in the window.
 */
function prepareTls(renew = false): TlsMaterial {
  if (customCert()) return (tlsMaterial = loadCustom(settings.certFile, settings.keyFile))
  let m = renew ? null : loadSelfSigned()
  if (!m || isExpiring(m)) {
    const had = renew || !!m
    m = generateSelfSigned()
    saveSelfSigned(m)
    log(had ? 'New self-signed certificate: clients must trust the new one.' : 'Created a self-signed certificate.')
  }
  return (tlsMaterial = m)
}

function tlsInfo() {
  if (!settings.https || !tlsMaterial) return null
  try {
    return describe(tlsMaterial, customCert() ? 'custom' : 'self-signed')
  } catch {
    return null
  }
}

function state() {
  const scheme = settings.https ? 'https' : 'http'
  return {
    settings,
    running: !!server?.listening,
    serverError,
    autoStartSupported: autoStartSupported(),
    account: tokens && { email: tokens.email, plan: tokens.plan },
    baseUrl: `${scheme}://127.0.0.1:${settings.port}/v1`,
    lanUrls: Object.values(os.networkInterfaces())
      .flat()
      .filter((i) => i && i.family === 'IPv4' && !i.internal)
      .map((i) => `${scheme}://${i!.address}:${settings.port}/v1`),
    tls: tlsInfo(),
    update: updateState(),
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
  let material: TlsMaterial | undefined
  if (settings.https) {
    try {
      material = prepareTls()
    } catch (e) {
      serverError = `HTTPS: ${(e as Error).message}`
      updateTray()
      return
    }
  }
  const s = createProxy(
    {
      getTokens: () => tokens,
      setTokens: (t) => {
        tokens = t
        saveTokens(t)
      },
      getKey: () => settings.apiKey,
      imagesInChat: () => settings.imagesInChat,
      log,
    },
    material,
  )
  await new Promise<void>((resolve) => {
    s.once('error', (e: NodeJS.ErrnoException) => {
      serverError = e.code === 'EADDRINUSE' ? `Port ${settings.port} is already in use` : e.message
      resolve()
    })
    s.listen(settings.port, settings.lan ? '0.0.0.0' : '127.0.0.1', () => {
      server = s
      log(`Server listening on port ${settings.port} (${material ? 'HTTPS' : 'HTTP'})`)
      resolve()
    })
  })
  updateTray()
}

function createWindow() {
  const { width: workWidth, height: workHeight } = screen.getPrimaryDisplay().workAreaSize
  win = new BrowserWindow({
    width: Math.max(640, Math.min(1060, Math.round(workWidth * 0.82))),
    height: Math.max(580, Math.min(760, Math.round(workHeight * 0.82))),
    minWidth: 620,
    minHeight: 560,
    show: false,
    backgroundColor: '#0a0a14',
    autoHideMenuBar: true,
    ...(process.platform === 'darwin'
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 16, y: 16 } }
      : { titleBarStyle: 'hidden' as const, titleBarOverlay: { color: '#0a0a14', symbolColor: '#e8e9f3', height: 48 } }),
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true },
  })
  win.webContents.setZoomFactor(0.92)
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
  const u = updateState()
  const update: Electron.MenuItemConstructorOptions =
    u.status === 'installing'
      ? { label: 'Installing update…', enabled: false }
      : u.status === 'available'
        ? { label: `Update to ${u.version}`, click: () => (showWindow(), void runUpdate()) }
        : u.status === 'downloading'
          ? { label: `Downloading update… ${u.percent ?? 0}%`, enabled: false }
          : { label: 'Check for updates', enabled: u.status !== 'checking', click: () => void checkForUpdates(true) }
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
      update,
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
    if (settings.https) {
      try {
        prepareTls()
      } catch (e) {
        serverError = `HTTPS: ${(e as Error).message}`
      }
    }

    // The built-in test panel calls the local server; trust exactly the certificate it serves, and nothing else.
    app.on('certificate-error', (event, _wc, _url, _error, certificate, callback) => {
      if (tlsMaterial && leafPem(certificate.data) === leafPem(tlsMaterial.cert)) {
        event.preventDefault()
        callback(true)
      } else callback(false)
    })

    ipcMain.handle('state', () => state())
    ipcMain.handle('get-logs', () => logHistory)
    ipcMain.handle('export-logs', async () => {
      const result = await dialog.showSaveDialog(win!, {
        title: 'Export activity log',
        defaultPath: `gpt-bridge-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`,
        filters: [{ name: 'Text files', extensions: ['txt'] }, { name: 'JSON files', extensions: ['json'] }],
      })
      if (result.canceled || !result.filePath) return false
      const content = result.filePath.toLowerCase().endsWith('.json')
        ? JSON.stringify(logHistory, null, 2)
        : logHistory.map((entry) => [entry.line, ...Object.entries(entry.details ?? {}).map(([key, value]) => `${key}: ${String(value)}`)].join('\n')).join('\n\n')
      await fs.promises.writeFile(result.filePath, content, 'utf8')
      return true
    })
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
      const next = {
        ...settings,
        port: Number(s.port) || settings.port,
        lan: s.lan === undefined ? settings.lan : !!s.lan,
        https: s.https === undefined ? settings.https : !!s.https,
        imagesInChat: s.imagesInChat === undefined ? settings.imagesInChat : !!s.imagesInChat,
      }
      if (next.https && !settings.https) {
        // Make the certificate now, so it can be exported before the server starts; refuse if it cannot be loaded.
        const prev = settings
        settings = next
        try {
          prepareTls()
        } catch (e) {
          settings = prev
          throw e
        }
      }
      // The image switch is read on every request, so only a change to how the server listens needs a restart.
      const relisten = next.port !== settings.port || next.lan !== settings.lan || next.https !== settings.https
      settings = next
      saveSettings(settings)
      if (wasRunning && relisten) await startServer()
      return state()
    })
    ipcMain.handle('choose-cert', async () => {
      const pick = async (title: string, filters: Electron.FileFilter[]) => {
        const r = await dialog.showOpenDialog(win!, { title, properties: ['openFile'], filters })
        return r.canceled ? '' : r.filePaths[0]
      }
      const certFile = await pick('Choose the certificate (PEM; a full chain is fine)', [
        { name: 'Certificate', extensions: ['pem', 'crt', 'cer'] },
        { name: 'All files', extensions: ['*'] },
      ])
      if (!certFile) return state()
      const keyFile = await pick('Choose its private key (PEM, not password-protected)', [
        { name: 'Private key', extensions: ['pem', 'key'] },
        { name: 'All files', extensions: ['*'] },
      ])
      if (!keyFile) return state()
      loadCustom(certFile, keyFile) // throws a readable message when they do not fit
      settings = { ...settings, certFile, keyFile }
      saveSettings(settings)
      log(`Using your certificate: ${path.basename(certFile)}`)
      if (server) await startServer()
      else if (settings.https) prepareTls()
      return state()
    })
    ipcMain.handle('use-self-signed', async () => {
      settings = { ...settings, certFile: '', keyFile: '' }
      saveSettings(settings)
      if (server) await startServer()
      else if (settings.https) prepareTls()
      return state()
    })
    ipcMain.handle('renew-cert', async () => {
      if (customCert()) throw new Error('You are using your own certificate. Renew it where it was issued.')
      prepareTls(true)
      if (server) await startServer()
      return state()
    })
    ipcMain.handle('export-cert', async () => {
      if (!tlsMaterial) throw new Error('There is no certificate yet. Turn on HTTPS first.')
      const r = await dialog.showSaveDialog(win!, {
        title: 'Save the certificate for your clients',
        defaultPath: path.join(app.getPath('downloads'), 'gpt-bridge.crt'),
        filters: [{ name: 'Certificate', extensions: ['crt', 'pem'] }],
      })
      if (r.canceled || !r.filePath) return state()
      // Only the certificate, never the key: clients need nothing else to trust the server.
      fs.writeFileSync(r.filePath, tlsMaterial.cert)
      log(`Certificate saved: ${r.filePath}`)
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
    ipcMain.handle('check-update', async () => {
      await checkForUpdates(true)
      return state()
    })
    ipcMain.handle('update', async () => {
      await runUpdate()
      return state()
    })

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
    startUpdater({ changed: pushState, log, beforeQuit: () => (quitting = true) })
  })

  // macOS: clicking the Dock icon brings the window back.
  app.on('activate', showWindow)
  app.on('before-quit', () => (quitting = true))
  // The app lives in the tray, so closing every window does not end it.
  app.on('window-all-closed', () => {})
}
