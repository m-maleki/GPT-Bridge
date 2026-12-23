import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { app } from 'electron'

/** Passed to the app when the OS starts it at login, so it opens in the tray instead of showing a window. */
export const HIDDEN_ARG = '--hidden'

const NAME = 'GPT Bridge'
const ID = 'dev.gptbridge.app'

/** Only a built app has a stable path to start; `npm run dev` needs a Vite server that is not running at login. */
export const autoStartSupported = () => app.isPackaged

/**
 * The file the OS should start. A Windows portable build runs from a temporary folder, and an AppImage from a
 * mount point that changes on every start: both tell us their real location through an environment variable.
 */
function executable() {
  return process.env.PORTABLE_EXECUTABLE_FILE || process.env.APPIMAGE || process.execPath
}

const linuxEntry = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart', 'gpt-bridge.desktop')
const macAgent = () => path.join(os.homedir(), 'Library', 'LaunchAgents', `${ID}.plist`)

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const desktopQuote = (s: string) => `"${s.replace(/([\\"`$])/g, '\\$1')}"`

function writeFile(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}

/**
 * Registers or removes the login entry. Calling it again with `true` also refreshes the path, so moving the app
 * and starting it once from the new place keeps auto-start working.
 *
 * - Windows: the per-user Run key, through Electron.
 * - macOS: a per-user LaunchAgent. Electron's login items cannot pass arguments on current macOS, and without
 *   one the app cannot tell a login start from a double-click.
 * - Linux: an XDG autostart entry, which every mainstream desktop reads.
 */
export function setAutoStart(enabled: boolean) {
  if (!autoStartSupported()) return
  const exe = executable()

  if (process.platform === 'win32') {
    app.setLoginItemSettings({ openAtLogin: enabled, path: exe, args: [HIDDEN_ARG], name: NAME })
  } else if (process.platform === 'darwin') {
    if (!enabled) return fs.rmSync(macAgent(), { force: true })
    writeFile(
      macAgent(),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${ID}</string>
  <key>ProgramArguments</key>
  <array><string>${xml(exe)}</string><string>${HIDDEN_ARG}</string></array>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Interactive</string>
</dict>
</plist>
`,
    )
  } else {
    if (!enabled) return fs.rmSync(linuxEntry(), { force: true })
    writeFile(
      linuxEntry(),
      `[Desktop Entry]
Type=Application
Name=${NAME}
Comment=Local OpenAI-compatible API for your ChatGPT account
Exec=${desktopQuote(exe)} ${HIDDEN_ARG}
Terminal=false
X-GNOME-Autostart-enabled=true
`,
    )
  }
}
