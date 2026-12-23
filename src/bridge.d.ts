export interface BridgeState {
  settings: { port: number; apiKey: string; lan: boolean; autoStart: boolean }
  running: boolean
  serverError: string
  autoStartSupported: boolean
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
      setAutoStart(enabled: boolean): Promise<BridgeState>
      regenKey(): Promise<BridgeState>
      copy(t: string): Promise<void>
      onLog(cb: (line: string) => void): () => void
      onState(cb: (state: BridgeState) => void): () => void
    }
  }
}
