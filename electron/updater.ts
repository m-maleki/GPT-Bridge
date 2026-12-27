import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { autoUpdater } from 'electron-updater'

const OWNER = 'm-maleki'
const REPO = 'GPT-Bridge'
const RELEASES = `https://github.com/${OWNER}/${REPO}/releases`
const EVERY = 6 * 60 * 60 * 1000

export interface UpdateState {
  status: 'idle' | 'checking' | 'none' | 'available' | 'downloading' | 'installing' | 'error'
  current: string
  /** The new version, without a leading v. */
  version?: string
  /** Release notes as plain text. */
  notes?: string
  percent?: number
  error?: string
  /** False only when the app runs from source: then there is nothing to replace. */
  canInstall: boolean
  /** The release page of the new version. */
  url?: string
}

interface Asset {
  name: string
  size: number
  browser_download_url: string
  digest?: string
}

/**
 * How this copy replaces itself:
 * - updater: the Windows installer and the AppImage, through electron-updater;
 * - portable: the new portable exe is copied over this one after the app quits;
 * - mac: the new app from the release zip replaces this one after the app quits (the build is not signed, so the
 *   built-in Mac updater refuses it);
 * - deb: the new package is installed with the system's password prompt, then the app starts again;
 * - none: run from source.
 */
const method: 'updater' | 'portable' | 'mac' | 'deb' | 'none' = !app.isPackaged
  ? 'none'
  : process.platform === 'win32'
    ? process.env.PORTABLE_EXECUTABLE_FILE
      ? 'portable'
      : 'updater'
    : process.platform === 'linux'
      ? process.env.APPIMAGE
        ? 'updater'
        : 'deb'
      : process.platform === 'darwin'
        ? 'mac'
        : 'none'

let state: UpdateState = { status: 'idle', current: app.getVersion(), canInstall: method !== 'none' }
let assets: Asset[] = []
let onChange: () => void = () => {}
let beforeQuit: () => void = () => {}
let log: (line: string) => void = () => {}

function set(next: Partial<UpdateState>) {
  state = { ...state, ...next }
  onChange()
}

export const updateState = () => state

/** Release notes come as HTML (from the update feed) or Markdown (from the API); the window shows them as text. */
function plain(notes: unknown): string {
  const text = Array.isArray(notes)
    ? notes.map((n) => (n as { note?: string }).note ?? '').join('\n\n')
    : typeof notes === 'string'
      ? notes
      : ''
  return text
    .replace(/<br\s*\/?>|<\/(p|li|h\d)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** Compares x.y.z versions; a pre-release tag is ignored. */
function newer(a: string, b: string) {
  const p = (v: string) => v.replace(/^v/, '').split('-')[0].split('.').map((n) => Number(n) || 0)
  const [x, y] = [p(a), p(b)]
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  }
  return false
}

/** For copies electron-updater does not handle: asks GitHub for the latest release and keeps its files. */
async function checkRelease() {
  const r = await fetch(`https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'GPT-Bridge-updater' },
  })
  if (r.status === 404) return set({ status: 'none' })
  if (!r.ok) throw new Error(`GitHub answered ${r.status}`)
  const j = (await r.json()) as { tag_name: string; body?: string; html_url: string; assets: Asset[] }
  const version = j.tag_name.replace(/^v/, '')
  assets = j.assets ?? []
  if (newer(version, state.current)) set({ status: 'available', version, notes: plain(j.body), url: j.html_url })
  else set({ status: 'none' })
}

export async function checkForUpdates(byUser = false) {
  if (['checking', 'downloading', 'installing'].includes(state.status)) return state
  // The offer stays on screen; a background check would only flicker it.
  if (!byUser && state.status === 'available') return state
  set({ status: 'checking', error: undefined })
  try {
    if (method === 'updater') await autoUpdater.checkForUpdates()
    else await checkRelease()
  } catch (e) {
    // A failed background check is not worth showing; one the user asked for is.
    set(byUser ? { status: 'error', error: (e as Error).message } : { status: state.version ? 'available' : 'idle' })
  }
  return state
}

/** The release file this copy is replaced with. */
function pickAsset(): Asset {
  const arch = process.arch === 'x64' ? /x64|x86_64|amd64/ : process.arch === 'arm64' ? /arm64|aarch64/ : /$^/
  const find = (re: RegExp, byArch = true) => assets.find((a) => re.test(a.name) && (!byArch || arch.test(a.name)))
  const a =
    method === 'portable'
      ? find(/portable.*\.exe$/i, false)
      : method === 'mac'
        ? find(/mac.*\.zip$|\.zip$/i)
        : method === 'deb'
          ? find(/\.deb$/i)
          : undefined
  if (!a) throw new Error(`The release has no file for this system (${process.platform} ${process.arch}).`)
  return a
}

/** Downloads a release file into the temp folder, showing progress, and checks its size and checksum. */
async function download(a: Asset): Promise<string> {
  const dir = path.join(app.getPath('temp'), 'gpt-bridge-update')
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, a.name)
  const r = await fetch(a.browser_download_url, { headers: { 'User-Agent': 'GPT-Bridge-updater' } })
  if (!r.ok || !r.body) throw new Error(`Download failed (${r.status})`)
  const total = Number(r.headers.get('content-length')) || a.size
  const out = fs.createWriteStream(file)
  const hash = crypto.createHash('sha256')
  let got = 0
  let shown = -1
  const reader = r.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      got += value.length
      hash.update(value)
      if (!out.write(value)) await new Promise((res) => out.once('drain', res))
      const pct = Math.floor((got / total) * 100)
      if (pct !== shown) set({ status: 'downloading', percent: (shown = pct) })
    }
  } finally {
    await new Promise((res) => out.end(res))
  }
  if (got !== a.size) throw new Error('The download is incomplete. Try again.')
  if (a.digest?.startsWith('sha256:') && a.digest.slice(7) !== hash.digest('hex')) {
    throw new Error('The downloaded file does not match the release. Try again.')
  }
  return file
}

/** Fails early when this copy sits in a folder it cannot write to, instead of after the app has quit. */
function assertWritable(dir: string) {
  const probe = path.join(dir, `.gpt-bridge-update-${process.pid}`)
  try {
    fs.writeFileSync(probe, '')
    fs.rmSync(probe)
  } catch {
    throw new Error(`Cannot write to ${dir}. Move the app to a folder you own, or download the update yourself.`)
  }
}

/** Starts a script that waits for this app to quit, puts the new copy in place and opens it. */
function runAfterQuit(script: string, ext: 'cmd' | 'sh') {
  const file = path.join(app.getPath('temp'), 'gpt-bridge-update', `install.${ext}`)
  fs.writeFileSync(file, script, { mode: 0o755 })
  const child =
    ext === 'cmd'
      ? spawn('cmd.exe', ['/d', '/c', file], { detached: true, stdio: 'ignore', windowsHide: true })
      : spawn('/bin/bash', [file], { detached: true, stdio: 'ignore' })
  child.unref()
  beforeQuit()
  app.quit()
}

async function installPortable(file: string) {
  const target = process.env.PORTABLE_EXECUTABLE_FILE!
  assertWritable(path.dirname(target))
  runAfterQuit(
    [
      '@echo off',
      'set n=0',
      ':wait',
      `tasklist /FI "PID eq ${process.pid}" 2>nul | find "${process.pid}" >nul && (timeout /t 1 /nobreak >nul & goto wait)`,
      ':copy',
      `copy /y "${file}" "${target}" >nul && goto run`,
      'set /a n+=1',
      'if %n% geq 30 goto run',
      'timeout /t 1 /nobreak >nul',
      'goto copy',
      ':run',
      `start "" "${target}"`,
    ].join('\r\n'),
    'cmd',
  )
}

async function installMac(file: string) {
  // .../GPT Bridge.app/Contents/MacOS/GPT Bridge
  const bundle = path.resolve(process.execPath, '../../..')
  assertWritable(path.dirname(bundle))
  const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
  runAfterQuit(
    [
      'set -e',
      `APP=${q(bundle)}`,
      'STAGED="$APP.new-$$"',
      'OLD="$APP.old-$$"',
      'TMP=$(mktemp -d)',
      // The old app stays until the new one is in place; on any failure it is put back. Either way the app opens again.
      `trap 'rm -rf "$STAGED" "$TMP"; [ -d "$APP" ] || mv "$OLD" "$APP"; rm -rf "$OLD"; open "$APP"' EXIT`,
      `while kill -0 ${process.pid} 2>/dev/null; do sleep 0.5; done`,
      `ditto -x -k ${q(file)} "$TMP"`,
      'NEW=$(find "$TMP" -maxdepth 1 -name "*.app" | head -n 1)',
      '[ -n "$NEW" ]',
      'ditto "$NEW" "$STAGED"',
      'xattr -cr "$STAGED" || true',
      'mv "$APP" "$OLD"',
      'mv "$STAGED" "$APP"',
    ].join('\n'),
    'sh',
  )
}

async function installDeb(file: string) {
  // pkexec shows the system's password prompt; the running app keeps working while the package is replaced.
  const code = await new Promise<number>((res) => {
    const p = spawn('pkexec', ['apt-get', 'install', '-y', '--allow-downgrades', file], { stdio: 'ignore' })
    p.on('error', () => res(-1))
    p.on('exit', (c) => res(c ?? -1))
  })
  if (code === 126 || code === 127) throw new Error('The password prompt was closed. Try again.')
  if (code !== 0) throw new Error(`Installing the package failed (code ${code}). Install it yourself: sudo apt install ${file}`)
  beforeQuit()
  app.relaunch()
  app.quit()
}

/** One click: downloads the update, installs it and starts the new version. */
export async function update() {
  if (state.status !== 'available' && state.status !== 'error') return state
  if (method === 'none') {
    set({ status: 'error', error: 'This copy runs from source (npm run dev) and cannot update itself. Use git pull.' })
    return state
  }
  set({ status: 'downloading', percent: 0, error: undefined })
  try {
    if (method === 'updater') {
      // update-downloaded then installs it; see startUpdater.
      await autoUpdater.downloadUpdate()
      return state
    }
    if (!assets.length) await checkRelease()
    const file = await download(pickAsset())
    set({ status: 'installing', percent: 100 })
    log(`Installing version ${state.version}…`)
    if (method === 'portable') await installPortable(file)
    else if (method === 'mac') await installMac(file)
    else await installDeb(file)
  } catch (e) {
    set({ status: 'error', error: (e as Error).message })
  }
  return state
}

export function startUpdater(opts: { changed: () => void; log: (line: string) => void; beforeQuit: () => void }) {
  onChange = opts.changed
  log = opts.log
  beforeQuit = opts.beforeQuit
  if (method === 'updater') {
    autoUpdater.autoDownload = false
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.logger = null
    autoUpdater.on('update-available', (info) => {
      log(`Update available: version ${info.version}`)
      set({ status: 'available', version: info.version, notes: plain(info.releaseNotes), url: `${RELEASES}/tag/v${info.version}` })
    })
    autoUpdater.on('update-not-available', () => set({ status: 'none' }))
    autoUpdater.on('download-progress', (p) => {
      const pct = Math.floor(p.percent)
      if (pct !== state.percent) set({ status: 'downloading', percent: pct })
    })
    autoUpdater.on('update-downloaded', (info) => {
      log(`Installing version ${info.version}…`)
      set({ status: 'installing', percent: 100 })
      beforeQuit()
      // Silent install (the Windows installer is one-click), then the new version starts.
      setTimeout(() => autoUpdater.quitAndInstall(true, true), 800)
    })
    autoUpdater.on('error', (e) => {
      if (state.status === 'downloading') set({ status: 'error', error: e.message })
    })
  }
  setTimeout(() => void checkForUpdates(), 15_000)
  setInterval(() => void checkForUpdates(), EVERY)
}
