export interface BridgeState {
  settings: { port: number; apiKey: string; lan: boolean }
  running: boolean
  serverError: string
  account: { email: string; plan: string } | null
  baseUrl: string
  lanUrls: string[]
}
declare global {
  interface Window {
    bridge: {
      state(): Promise<BridgeState>
      login(): Promise<BridgeState>
      cancelLogin(): Promise<void>
      logout(): Promise<BridgeState>
      start(): Promise<BridgeState>
      stop(): Promise<BridgeState>
      setSettings(s: { port: number; lan: boolean }): Promise<BridgeState>
      regenKey(): Promise<BridgeState>
      copy(t: string): Promise<void>
      onLog(cb: (line: string) => void): () => void
    }
  }
}
