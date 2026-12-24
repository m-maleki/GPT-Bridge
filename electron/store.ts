import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { app, safeStorage } from 'electron'
import type { Tokens } from './auth'
import type { TlsMaterial } from './tls'

export interface Settings {
  port: number
  apiKey: string
  lan: boolean
  /** Start with the operating system, hidden in the tray. The OS entry itself is managed by autostart.ts. */
  autoStart: boolean
  /** Serve the API over HTTPS instead of plain HTTP. */
  https: boolean
  /** A certificate and key chosen by the user. Both empty means the app's own self-signed certificate. */
  certFile: string
  keyFile: string
  /** Let the model make images in chat replies (it is offered the image tool on every chat request). */
  imagesInChat: boolean
}

const defaults = () => ({ port: 8317, lan: false, autoStart: false, https: false, certFile: '', keyFile: '', imagesInChat: true, apiKey: newKey() })

const dir = () => app.getPath('userData')
const settingsFile = () => path.join(dir(), 'settings.json')
const tokensFile = () => path.join(dir(), 'tokens.bin')
const selfCertFile = () => path.join(dir(), 'tls-cert.pem')
const selfKeyFile = () => path.join(dir(), 'tls-key.bin')

const seal = (text: string) => (safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text))
const unseal = (raw: Buffer) => (safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8'))

export const newKey = () => 'sk-bridge-' + randomBytes(24).toString('hex')

export function loadSettings(): Settings {
  try {
    return { ...defaults(), ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }
  } catch {
    const s: Settings = defaults()
    saveSettings(s)
    return s
  }
}

export function saveSettings(s: Settings) {
  fs.mkdirSync(dir(), { recursive: true })
  fs.writeFileSync(settingsFile(), JSON.stringify(s, null, 2))
}

export function loadTokens(): Tokens | null {
  try {
    return JSON.parse(unseal(fs.readFileSync(tokensFile())))
  } catch {
    return null
  }
}

export function saveTokens(t: Tokens | null) {
  if (!t) {
    fs.rmSync(tokensFile(), { force: true })
    return
  }
  fs.mkdirSync(dir(), { recursive: true })
  fs.writeFileSync(tokensFile(), seal(JSON.stringify(t)))
}

/** The app's own self-signed certificate. The certificate is public; its key is encrypted like the tokens. */
export function loadSelfSigned(): TlsMaterial | null {
  try {
    return { cert: fs.readFileSync(selfCertFile(), 'utf8'), key: unseal(fs.readFileSync(selfKeyFile())) }
  } catch {
    return null
  }
}

export function saveSelfSigned(m: TlsMaterial) {
  fs.mkdirSync(dir(), { recursive: true })
  fs.writeFileSync(selfKeyFile(), seal(m.key))
  fs.writeFileSync(selfCertFile(), m.cert)
}
