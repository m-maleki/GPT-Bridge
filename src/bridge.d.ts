export interface BridgeState {
  settings: { port: number; apiKey: string; lan: boolean; autoStart: boolean; https: boolean; certFile: string; keyFile: string; imagesInChat: boolean }
  running: boolean
  serverError: string
  autoStartSupported: boolean
  account: { email: string; plan: string } | null
  baseUrl: string
  lanUrls: string[]
  /** The HTTPS certificate in use; null when HTTPS is off. */
  tls: { mode: 'self-signed' | 'custom'; fingerprint: string; names: string[]; validTo: string; missing: string[] } | null
}
export interface LogEntry { id: number; line: string; details?: Record<string, string | number | boolean | null> }
declare global {
  interface Window {
    bridge: {
      state(): Promise<BridgeState>
      login(): Promise<BridgeState>
      cancelLogin(): Promise<void>
      logout(): Promise<BridgeState>
      start(): Promise<BridgeState>
      stop(): Promise<BridgeState>
      setSettings(s: { port?: number; lan?: boolean; https?: boolean; imagesInChat?: boolean }): Promise<BridgeState>
      setAutoStart(enabled: boolean): Promise<BridgeState>
      regenKey(): Promise<BridgeState>
      chooseCert(): Promise<BridgeState>
      useSelfSigned(): Promise<BridgeState>
      renewCert(): Promise<BridgeState>
      exportCert(): Promise<BridgeState>
      copy(t: string): Promise<void>
      getLogs(): Promise<LogEntry[]>
      exportLogs(): Promise<boolean>
      onLog(cb: (entry: LogEntry) => void): () => void
      onState(cb: (state: BridgeState) => void): () => void
    }
  }
}
