import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { app, safeStorage } from 'electron'
import type { Tokens } from './auth'

export interface Settings {
  port: number
  apiKey: string
  lan: boolean
  /** Start with the operating system, hidden in the tray. The OS entry itself is managed by autostart.ts. */
  autoStart: boolean
}

const defaults = () => ({ port: 8317, lan: false, autoStart: false, apiKey: newKey() })

const dir = () => app.getPath('userData')
const settingsFile = () => path.join(dir(), 'settings.json')
const tokensFile = () => path.join(dir(), 'tokens.bin')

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
    const raw = fs.readFileSync(tokensFile())
    const text = safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8')
    return JSON.parse(text)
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
  const text = JSON.stringify(t)
  fs.writeFileSync(tokensFile(), safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : text)
}
