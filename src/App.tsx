import { useEffect, useRef, useState } from 'react'
import type { BridgeState, LogEntry } from './bridge.d'

const isMac = /Mac/i.test(navigator.userAgent)
const card = 'rounded-[20px] border border-white/10 bg-white/5 p-5 backdrop-blur'
const label = 'text-xs font-semibold uppercase tracking-[1.4px] text-[#a5a8c8]'
const inset = 'rounded-xl bg-black/35 border border-white/10'
const ghost = 'rounded-[10px] border border-white/20 px-3.5 py-2 text-[13px] text-[#e8e9f3] transition hover:bg-white/10 disabled:opacity-50'
const grad = 'rounded-lg bg-gradient-to-br from-[#7c5cff] to-[#22d3ee] px-3 py-1.5 text-xs font-semibold text-[#0a0a14] hover:brightness-110'

function CopyBtn({ value }: { value: string }) {
  const [done, setDone] = useState(false)
  return (
    <button
      type="button"
      onClick={async () => {
        await window.bridge.copy(value)
        setDone(true)
        setTimeout(() => setDone(false), 1200)
      }}
      className={grad}
    >
      {done ? 'Copied ✓' : 'Copy'}
    </button>
  )
}

const formatLogEntry = (entry: LogEntry) => [entry.line, ...Object.entries(entry.details ?? {}).map(([key, value]) => `${key}: ${String(value)}`)].join('\n')

function Row({ name, value, secret }: { name: string; value: string; secret?: boolean }) {
  const [show, setShow] = useState(!secret)
  return (
    <div className={`${inset} flex items-center gap-3 px-3.5 py-3`}>
      <span className="w-[70px] shrink-0 text-xs text-[#a5a8c8]">{name}</span>
      <span className="min-w-0 flex-1 truncate font-mono text-[13px]">{show ? value : value.slice(0, 10) + '•'.repeat(14)}</span>
      {secret && (
        <button type="button" onClick={() => setShow(!show)} className="text-xs text-[#a5a8c8] hover:text-white">
          {show ? 'Hide' : 'Show'}
        </button>
      )}
      <CopyBtn value={value} />
    </div>
  )
}

function TestCard({ s }: { s: BridgeState }) {
  const [msg, setMsg] = useState('Say hello in one short sentence.')
  const [model, setModel] = useState('')
  const [models, setModels] = useState<string[]>([])
  const [out, setOut] = useState('')
  const [imgs, setImgs] = useState<string[]>([])
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(false)
  const [ms, setMs] = useState<number | null>(null)
  const [probe, setProbe] = useState<Record<string, 'ok' | 'no' | '...'>>({})
  const [probing, setProbing] = useState(false)
  const auth = { Authorization: `Bearer ${s.settings.apiKey}` }

  useEffect(() => {
    if (!s.running) return setModels([])
    fetch(`${s.baseUrl}/models`, { headers: auth })
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((j: { data: { id: string }[] }) => {
        const ids = j.data.map((m) => m.id)
        setModels(ids)
        setModel((m) => (ids.includes(m) ? m : (ids[0] ?? m)))
      })
      .catch(() => setModels([]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s.running, s.baseUrl, s.settings.apiKey])

  const checkAll = async () => {
    setProbing(true)
    setProbe({})
    for (const m of models) {
      setProbe((p) => ({ ...p, [m]: '...' }))
      const ac = new AbortController()
      let ok = false
      try {
        const r = await fetch(`${s.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { ...auth, 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: m, stream: true, messages: [{ role: 'user', content: 'hi' }] }),
          signal: ac.signal,
        })
        ok = r.ok
        ac.abort()
      } catch {
        /* aborted or failed */
      }
      setProbe((p) => ({ ...p, [m]: ok ? 'ok' : 'no' }))
    }
    setProbing(false)
  }

  const send = async () => {
    setLoading(true)
    setErr('')
    setOut('')
    setImgs([])
    setMs(null)
    const t0 = performance.now()
    try {
      const r = await fetch(`${s.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, stream: true, messages: [{ role: 'user', content: msg }] }),
      })
      if (!r.ok) {
        const t = await r.text()
        let m = t
        try {
          m = JSON.parse(t).error?.message ?? t
        } catch {
          /* keep raw */
        }
        throw new Error(`${r.status}: ${m}`.slice(0, 400))
      }
      const reader = r.body!.getReader()
      const dec = new TextDecoder()
      let buf = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        buf += dec.decode(value, { stream: true })
        let i
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, i)
          buf = buf.slice(i + 2)
          // Lines starting with ':' are keep-alives the server sends while an image is being made.
          if (!block.startsWith('data:')) continue
          const line = block.replace(/^data:\s*/, '')
          if (!line || line === '[DONE]') continue
          const j = JSON.parse(line)
          if (j.error) throw new Error(j.error.message)
          const delta = j.choices?.[0]?.delta
          // Images come in `images`; the same picture is also in the text as Markdown, which is dropped here.
          for (const im of delta?.images ?? []) setImgs((p) => [...p, im.image_url.url])
          const d = delta?.content?.replace(/!\[[^\]]*\]\(data:image\/[^)\s]+\)\s*/g, '')
          if (d) setOut((o) => o + d)
        }
      }
      setMs(Math.round(performance.now() - t0))
    } catch (e) {
      setErr(e instanceof TypeError ? 'Cannot reach the server. Is it running?' : (e as Error).message)
    } finally {
      setLoading(false)
    }
  }

  const ok = Object.values(probe).filter((v) => v === 'ok').length
  const no = Object.values(probe).filter((v) => v === 'no').length
  const asked = msg
  return (
    <div className={`${card} flex min-h-0 flex-1 flex-col gap-3.5`}>
      <div className="flex items-center justify-between gap-3">
        <div className={label}>Test</div>
        <div className="flex items-center gap-3 text-xs">
          {probing ? (
            <span className="text-[#a5a8c8]">Checking {Object.keys(probe).length}/{models.length}…</span>
          ) : Object.keys(probe).length > 0 ? (
            <span className="text-emerald-400">✓ {ok} work · {no} unavailable</span>
          ) : null}
          <button type="button" disabled={probing || !s.running || !models.length} onClick={() => void checkAll()} className="rounded-lg border border-white/20 px-2.5 py-1 text-xs hover:bg-white/10 disabled:opacity-50">
            Check all
          </button>
        </div>
      </div>
      <div className="flex gap-2.5">
        <select
          value={model}
          onChange={(e) => setModel(e.target.value)}
          aria-label="Model"
          className={`${inset} w-44 px-2.5 py-2 font-mono text-[13px] text-[#e8e9f3]`}
        >
          {models.map((m) => (
            <option key={m} value={m} className="bg-[#14142a]">
              {probe[m] === 'ok' ? '✓ ' : probe[m] === 'no' ? '✗ ' : ''}{m}
            </option>
          ))}
        </select>
        <input
          value={msg}
          onChange={(e) => setMsg(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && !loading && msg.trim() && s.running && void send()}
          aria-label="Test message"
          className={`${inset} min-w-0 flex-1 px-3 py-2 text-[13px] text-[#e8e9f3]`}
        />
        <button
          type="button"
          disabled={loading || !s.running || !msg.trim()}
          onClick={() => void send()}
          className="rounded-[10px] bg-emerald-400 px-[18px] text-[13px] font-bold text-[#06281c] hover:bg-emerald-300 disabled:opacity-50"
        >
          {loading ? 'Sending…' : 'Send'}
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col justify-end gap-2.5 overflow-hidden">
        {(out || imgs.length > 0 || err || loading || ms !== null) && (
          <div className="max-w-[70%] self-end rounded-[16px_16px_4px_16px] bg-gradient-to-br from-[#7c5cff] to-[#5b8def] px-3.5 py-2.5 text-sm">{asked}</div>
        )}
        {imgs.length > 0 && (
          <div className="flex min-h-0 shrink gap-2.5 self-start overflow-hidden">
            {imgs.map((src, i) => (
              <img key={i} src={src} alt={`Generated image ${i + 1}`} className="max-h-[260px] min-h-0 rounded-xl border border-white/10 object-contain" />
            ))}
          </div>
        )}
        {(out.trim() || err) && (
          <div className={`max-w-[85%] self-start overflow-hidden whitespace-pre-wrap rounded-[16px_16px_16px_4px] px-3.5 py-3 text-sm leading-relaxed ${err ? 'bg-red-500/15 text-red-300' : 'bg-white/10'}`}>{err || out.trim()}</div>
        )}
        {loading && !out && !imgs.length && <div className="text-xs text-[#a5a8c8]">Waiting for the reply… an image can take a minute.</div>}
        {!out && !imgs.length && !err && !loading && ms === null && (
          <div className="text-sm text-[#a5a8c8]">{s.running ? 'The reply appears here.' : 'Start the server to run a test.'}</div>
        )}
        {ms !== null && !err && <div className="text-xs text-emerald-400">✓ Works — answered in {(ms / 1000).toFixed(1)}s</div>}
      </div>
    </div>
  )
}

/** Shown under the header while a newer release is offered, downloading or installing. One click does it all. */
function UpdateBanner({ s }: { s: BridgeState }) {
  const u = s.update
  const [hidden, setHidden] = useState('')
  const [notes, setNotes] = useState(false)
  const [starting, setStarting] = useState(false)
  const working = starting || u.status === 'downloading' || u.status === 'installing'
  if (!working && u.status !== 'available' && !(u.status === 'error' && u.version)) return null
  if (u.status === 'available' && !starting && hidden === u.version) return null
  const go = async () => {
    setStarting(true)
    setNotes(false)
    try {
      await window.bridge.update()
    } finally {
      setStarting(false)
    }
  }
  const pct = u.status === 'installing' ? 100 : (u.percent ?? 0)
  return (
    <div className="shrink-0 rounded-xl border border-cyan-300/30 bg-cyan-400/10 px-4 py-3 text-sm">
      <div className="flex items-center gap-3">
        {working && <span className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-cyan-300/30 border-t-cyan-300" aria-hidden="true" />}
        <span className="min-w-0 flex-1 truncate">
          {u.status === 'installing'
            ? `Installing version ${u.version}… the app restarts by itself.`
            : u.status === 'downloading'
              ? `Downloading version ${u.version}… ${pct}%`
              : starting
                ? 'Starting the update…'
                : u.status === 'error'
                  ? <span className="text-red-300">Update failed: {u.error}</span>
                  : <>Version <b>{u.version}</b> is available — you have {u.current}.</>}
        </span>
        {!working && u.notes && (
          <button type="button" onClick={() => setNotes(!notes)} className="shrink-0 text-xs text-[#a5a8c8] underline hover:text-white">
            {notes ? 'Hide notes' : "What's new"}
          </button>
        )}
        {!working && u.status === 'available' && (
          <button type="button" onClick={() => setHidden(u.version ?? '')} className="shrink-0 text-xs text-[#a5a8c8] hover:text-white">
            Later
          </button>
        )}
        {!working && (
          <button type="button" onClick={() => void go()} className={`shrink-0 ${grad}`}>
            {u.status === 'error' ? 'Try again' : 'Update'}
          </button>
        )}
      </div>
      {working && (
        <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/10">
          <div className="h-full rounded-full bg-gradient-to-r from-[#7c5cff] to-[#22d3ee] transition-all duration-300" style={{ width: `${Math.max(pct, 3)}%` }} />
        </div>
      )}
      {notes && u.notes && <div className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap text-xs leading-relaxed text-[#c9cbe3]">{u.notes}</div>}
    </div>
  )
}

export function App() {
  const [s, setS] = useState<BridgeState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [logQuery, setLogQuery] = useState('')
  const [expandedLog, setExpandedLog] = useState<number | null>(null)
  const [logsCopied, setLogsCopied] = useState(false)
  const [port, setPort] = useState('')
  const logRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.bridge.state().then((st) => {
      setS(st)
      setPort(String(st.settings.port))
    })
    const offLog = window.bridge.onLog((entry) => setLogs((p) => p.some((item) => item.id === entry.id) ? p : [...p, entry]))
    void window.bridge.getLogs().then((history) => setLogs((p) => {
      const byId = new Map(history.map((entry) => [entry.id, entry]))
      p.forEach((entry) => byId.set(entry.id, entry))
      return [...byId.values()].sort((a, b) => a.id - b.id)
    }))
    // The tray menu can start or stop the server while this window is open.
    const offState = window.bridge.onState(setS)
    return () => {
      offLog()
      offState()
    }
  }, [])
  const filteredLogs = logs.filter((entry) => `${entry.line} ${JSON.stringify(entry.details ?? {})}`.toLowerCase().includes(logQuery.trim().toLowerCase()))
  const copyAllLogs = async () => {
    await window.bridge.copy(logs.map(formatLogEntry).join('\n\n'))
    setLogsCopied(true)
    setTimeout(() => setLogsCopied(false), 1200)
  }

  const run = async (fn: () => Promise<BridgeState | void>) => {
    setBusy(true)
    setError('')
    try {
      const r = await fn()
      if (r) {
        setS(r)
        setPort(String(r.settings.port))
      }
    } catch (e) {
      setError(String((e as Error).message).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))
    } finally {
      setBusy(false)
    }
  }

  if (!s) return null
  const portNum = Number(port)
  const portValid = Number.isInteger(portNum) && portNum >= 1024 && portNum <= 65535
  const portChanged = portNum !== s.settings.port
  const apply = () => run(() => window.bridge.setSettings({ port: portNum, lan: s.settings.lan }))
  const initial = (s.account?.email || 'G')[0].toUpperCase()

  return (
    <div
      dir="ltr"
      className="flex h-full flex-col gap-4 overflow-hidden bg-[#0a0a14] bg-[radial-gradient(600px_420px_at_8%_0%,rgba(124,92,255,.35),transparent_70%),radial-gradient(560px_400px_at_100%_100%,rgba(34,211,238,.25),transparent_70%)] px-8 pb-6 pt-0 text-[#e8e9f3]"
    >
      <header className={`app-drag flex h-12 shrink-0 items-center justify-between ${isMac ? 'ps-[72px]' : 'pe-[140px]'}`}>
        <div className="flex items-center gap-3">
          <div className="flex h-[38px] w-[38px] items-center justify-center rounded-xl bg-gradient-to-br from-[#7c5cff] to-[#22d3ee]">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#0a0a14" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
              <path d="M3 17c3-8 15-8 18 0M3 17h18M8 12.5V17M16 12.5V17M12 11V17" />
            </svg>
          </div>
          <h1 className="text-xl font-bold tracking-tight">GPT Bridge</h1>
        </div>
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2.5 rounded-full border border-white/10 bg-white/5 px-3.5 py-2 text-[13px]">
            <span className={`orb h-[9px] w-[9px] rounded-full ${s.running ? 'bg-emerald-400' : 'bg-slate-500'}`} />
            {s.running ? `Server running · :${s.settings.port}` : 'Server stopped'}
          </div>
          <button
            type="button"
            disabled={busy || !s.account}
            onClick={() => run(() => (s.running ? window.bridge.stop() : window.bridge.start()))}
            className={s.running ? ghost : 'rounded-[10px] bg-emerald-400 px-4 py-2 text-[13px] font-bold text-[#06281c] hover:bg-emerald-300 disabled:opacity-50'}
          >
            {s.running ? 'Stop' : 'Start'}
          </button>
        </div>
      </header>

      <UpdateBanner s={s} />

      {(error || s.serverError) && <div className="shrink-0 truncate rounded-xl border border-red-400/30 bg-red-500/15 px-4 py-2.5 text-sm text-red-300">{error || s.serverError}</div>}

      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,5fr)_minmax(0,7fr)] gap-5">
        <div className="flex min-h-0 flex-col gap-5">
          <section className={card}>
            <div className={label}>ChatGPT account</div>
            {s.account ? (
              <div className="mt-4 flex items-center gap-3.5">
                <div className="flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-pink-400 to-[#7c5cff] font-bold">{initial}</div>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold">{s.account.email || 'Connected'}</div>
                  {s.account.plan && <div className="mt-0.5 text-[13px] text-[#a5a8c8]">Plan: {s.account.plan}</div>}
                </div>
                <button type="button" disabled={busy} onClick={() => run(() => window.bridge.logout())} className={ghost}>Sign out</button>
              </div>
            ) : (
              <div className="mt-4 flex items-center gap-3.5">
                <p className="flex-1 text-[13px] text-[#a5a8c8]">Your browser will open. Sign in with your ChatGPT account (a paid plan is required).</p>
                {busy ? (
                  <button type="button" onClick={() => window.bridge.cancelLogin()} className={ghost}>Cancel</button>
                ) : (
                  <button type="button" onClick={() => run(() => window.bridge.login())} className="shrink-0 rounded-[10px] bg-gradient-to-br from-[#7c5cff] to-[#22d3ee] px-4 py-2 text-[13px] font-semibold text-[#0a0a14] hover:brightness-110">
                    Sign in with ChatGPT
                  </button>
                )}
              </div>
            )}
          </section>

          <section className={card}>
            <div className={label}>Settings</div>
            <div className="mt-4 flex items-center justify-between text-sm">
              <span>Port</span>
              <span className="flex gap-2">
                <input
                  inputMode="numeric"
                  aria-label="Port"
                  value={port}
                  onChange={(e) => setPort(e.target.value.replace(/\D/g, ''))}
                  onKeyDown={(e) => e.key === 'Enter' && portValid && portChanged && void apply()}
                  className={`${inset} w-24 px-3 py-1.5 font-mono ${portValid ? '' : '!border-red-400'}`}
                />
                <button type="button" disabled={busy || !portValid || !portChanged} onClick={() => void apply()} className="rounded-[10px] bg-white/10 px-3.5 py-1.5 text-[13px] hover:bg-white/20 disabled:opacity-50">
                  Apply
                </button>
              </span>
            </div>
            <div className="mt-4 flex items-center justify-between text-sm">
              <span id="lan-label">Share on local network</span>
              <button
                type="button"
                role="switch"
                aria-checked={s.settings.lan}
                aria-labelledby="lan-label"
                onClick={() => run(() => window.bridge.setSettings({ port: s.settings.port, lan: !s.settings.lan }))}
                className={`relative h-6 w-[42px] rounded-full transition ${s.settings.lan ? 'bg-emerald-400' : 'bg-white/15'}`}
              >
                <span className={`absolute top-[3px] h-[18px] w-[18px] rounded-full bg-[#e8e9f3] transition-all ${s.settings.lan ? 'left-[21px]' : 'left-[3px]'}`} />
              </button>
            </div>
            {s.settings.lan && (
              <div className="mt-3 flex flex-col gap-2">
                {s.lanUrls.length ? s.lanUrls.map((u) => <Row key={u} name="Network" value={u} />) : <div className="text-xs text-[#a5a8c8]">No network address found.</div>}
                {!s.running && <div className="text-xs text-[#a5a8c8]">Applies after the server is started.</div>}
              </div>
            )}
            <div className="mt-4 flex items-center justify-between gap-4 text-sm">
              <span className="min-w-0">
                <span id="https-label" className="block">Use HTTPS</span>
                <span className="block text-xs text-[#a5a8c8]">Encrypts the traffic between your apps and the bridge.</span>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={s.settings.https}
                aria-labelledby="https-label"
                disabled={busy}
                onClick={() => run(() => window.bridge.setSettings({ https: !s.settings.https }))}
                className={`relative h-6 w-[42px] shrink-0 rounded-full transition disabled:opacity-50 ${s.settings.https ? 'bg-emerald-400' : 'bg-white/15'}`}
              >
                <span className={`absolute top-[3px] h-[18px] w-[18px] rounded-full bg-[#e8e9f3] transition-all ${s.settings.https ? 'left-[21px]' : 'left-[3px]'}`} />
              </button>
            </div>
            {s.settings.https && s.tls && (
              <div className={`${inset} mt-3 flex flex-col gap-1.5 px-3.5 py-3 text-xs text-[#a5a8c8]`}>
                <div className="text-[#e8e9f3]">
                  {s.tls.mode === 'custom' ? 'Your certificate' : 'Self-signed certificate (made by the app)'}
                  <span className="text-[#a5a8c8]"> · valid until {s.tls.validTo.slice(0, 10)}</span>
                </div>
                <div className="truncate" title={s.tls.names.join(', ')}>For: {s.tls.names.join(', ')}</div>
                <div className="truncate font-mono" title={s.tls.fingerprint}>SHA-256 {s.tls.fingerprint}</div>
                {s.tls.mode === 'self-signed' && (
                  <div>Clients must trust it: export it and add it to their trusted certificates, or pass it to the SDK.</div>
                )}
                {s.tls.missing.length > 0 && (
                  <div className="text-amber-300">
                    Not covered: {s.tls.missing.join(', ')}. Clients using these addresses get a certificate error. Renew to add them; clients
                    must then trust the new certificate.
                  </div>
                )}
                <div className="mt-1 flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={() => run(() => window.bridge.exportCert())} className="rounded-lg border border-white/20 px-2.5 py-1 text-xs text-[#e8e9f3] hover:bg-white/10 disabled:opacity-50">
                    Export certificate…
                  </button>
                  {s.tls.mode === 'custom' ? (
                    <button type="button" disabled={busy} onClick={() => run(() => window.bridge.useSelfSigned())} className="rounded-lg border border-white/20 px-2.5 py-1 text-xs text-[#e8e9f3] hover:bg-white/10 disabled:opacity-50">
                      Use self-signed
                    </button>
                  ) : (
                    <>
                      <button type="button" disabled={busy} onClick={() => run(() => window.bridge.renewCert())} className="rounded-lg border border-white/20 px-2.5 py-1 text-xs text-[#e8e9f3] hover:bg-white/10 disabled:opacity-50">
                        Renew certificate
                      </button>
                      <button type="button" disabled={busy} onClick={() => run(() => window.bridge.chooseCert())} className="rounded-lg border border-white/20 px-2.5 py-1 text-xs text-[#e8e9f3] hover:bg-white/10 disabled:opacity-50">
                        Use my own certificate…
                      </button>
                    </>
                  )}
                </div>
              </div>
            )}
            <div className="mt-4 flex items-center justify-between gap-4 text-sm">
              <span className="min-w-0">
                <span id="images-label" className="block">Images in chat</span>
                <span className="block text-xs text-[#a5a8c8]">Lets the model draw a picture when someone asks for one.</span>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={s.settings.imagesInChat}
                aria-labelledby="images-label"
                disabled={busy}
                onClick={() => run(() => window.bridge.setSettings({ imagesInChat: !s.settings.imagesInChat }))}
                className={`relative h-6 w-[42px] shrink-0 rounded-full transition disabled:opacity-50 ${s.settings.imagesInChat ? 'bg-emerald-400' : 'bg-white/15'}`}
              >
                <span className={`absolute top-[3px] h-[18px] w-[18px] rounded-full bg-[#e8e9f3] transition-all ${s.settings.imagesInChat ? 'left-[21px]' : 'left-[3px]'}`} />
              </button>
            </div>
            <div className="mt-4 flex items-center justify-between gap-4 text-sm">
              <span className="min-w-0">
                <span id="autostart-label" className="block">Start with system</span>
                <span className="block text-xs text-[#a5a8c8]">
                  {s.autoStartSupported ? `Starts hidden in the ${isMac ? 'menu bar' : 'tray'} and runs the server.` : 'Available in the built app.'}
                </span>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={s.settings.autoStart}
                aria-labelledby="autostart-label"
                disabled={busy || !s.autoStartSupported}
                onClick={() => run(() => window.bridge.setAutoStart(!s.settings.autoStart))}
                className={`relative h-6 w-[42px] shrink-0 rounded-full transition disabled:opacity-50 ${s.settings.autoStart ? 'bg-emerald-400' : 'bg-white/15'}`}
              >
                <span className={`absolute top-[3px] h-[18px] w-[18px] rounded-full bg-[#e8e9f3] transition-all ${s.settings.autoStart ? 'left-[21px]' : 'left-[3px]'}`} />
              </button>
            </div>
            <div className="mt-4 flex items-center justify-between gap-4 text-[13px]">
              <button type="button" onClick={() => run(() => window.bridge.regenKey())} className="text-[#a5a8c8] underline hover:text-white">
                Generate new API key
              </button>
              <span className="flex min-w-0 items-center gap-2 text-xs text-[#a5a8c8]">
                <span className="truncate">
                  v{s.update.current}
                  {s.update.status === 'none' && ' · up to date'}
                  {s.update.status === 'error' && !s.update.version && <span className="text-red-300" title={s.update.error}> · check failed</span>}
                </span>
                <button
                  type="button"
                  disabled={s.update.status === 'checking' || s.update.status === 'downloading'}
                  onClick={() => run(() => window.bridge.checkUpdate())}
                  className="shrink-0 rounded-lg border border-white/20 px-2.5 py-1 text-xs text-[#e8e9f3] hover:bg-white/10 disabled:opacity-50"
                >
                  {s.update.status === 'checking' ? 'Checking…' : 'Check for updates'}
                </button>
              </span>
            </div>
          </section>

          <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[20px] border border-white/10 bg-black/35 p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className={label}>Activity <span className="ml-1 normal-case tracking-normal text-[#777b9b]">{logs.length}</span></div>
              <div className="flex gap-2">
                <button type="button" disabled={!logs.length} onClick={() => void copyAllLogs()} className={ghost}>{logsCopied ? 'Copied' : 'Copy all'}</button>
                <button type="button" disabled={!logs.length} onClick={() => void window.bridge.exportLogs()} className={ghost}>Export</button>
              </div>
            </div>
            <input value={logQuery} onChange={(e) => setLogQuery(e.target.value)} placeholder="Filter activity?" aria-label="Filter activity logs" className={`${inset} mb-2 shrink-0 px-3 py-2 text-xs text-[#e8e9f3] placeholder:text-[#777b9b]`} />
            <div ref={logRef} className="log-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto pr-1 font-mono text-xs leading-relaxed text-[#9fa3c4]">
              {filteredLogs.length ? filteredLogs.map((entry) => (
                <div key={entry.id} className="border-b border-white/[0.07] py-1">
                  <div className="grid min-h-9 grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
                    <button type="button" aria-expanded={expandedLog === entry.id} onClick={() => setExpandedLog(expandedLog === entry.id ? null : entry.id)} className="flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left hover:bg-white/[0.04] hover:text-white">
                      <span className="w-3 shrink-0 text-center text-cyan-400">{expandedLog === entry.id ? '?' : '+'}</span>
                      <span className="min-w-0 flex-1 truncate">{entry.line}</span>
                    </button>
                    <button type="button" onClick={() => void window.bridge.copy(formatLogEntry(entry))} className="shrink-0 rounded px-2 py-1 text-[11px] text-[#a5a8c8] hover:bg-white/10 hover:text-white">Copy</button>
                  </div>
                  {expandedLog === entry.id && <div className="ml-5 mt-1.5 grid grid-cols-[minmax(82px,0.38fr)_minmax(0,1fr)] overflow-hidden rounded-lg border border-white/10 bg-black/25 text-[11px]">
                    <div className="border-b border-white/[0.06] px-3 py-2 text-[#858aa9]">Event</div><div className="min-w-0 border-b border-white/[0.06] px-3 py-2 text-[#d5d7eb]">{entry.line.slice(9)}</div>
                    <div className="border-b border-white/[0.06] px-3 py-2 text-[#858aa9]">Record</div><div className="min-w-0 border-b border-white/[0.06] px-3 py-2 text-[#d5d7eb]">#{entry.id} ? {entry.line.slice(0, 8)}</div>
                    {Object.entries(entry.details ?? {}).length ? Object.entries(entry.details ?? {}).map(([key, value]) => <div key={key} className="contents"><div className="border-b border-white/[0.06] px-3 py-2 text-[#858aa9]">{key}</div><div className={`min-w-0 whitespace-pre-wrap break-words border-b border-white/[0.06] px-3 py-2 text-[#d5d7eb] ${key === 'user message' || key === 'model reply' ? 'log-scroll max-h-48 overflow-y-auto' : ''}`}>{String(value)}</div></div>) : <><div className="px-3 py-2 text-[#858aa9]">Details</div><div className="min-w-0 px-3 py-2 text-[#a5a8c8]">No extra metadata was recorded for this event.</div></>}
                  </div>}
                </div>
              )) : <div className="py-3 text-[#777b9b]">{logs.length ? 'No matching activity' : 'No activity yet'}</div>}
            </div>
          </section>
        </div>

        <div className="flex min-h-0 flex-col gap-5">
          <section className={card}>
            <div className={label}>Connect your app</div>
            <div className="mt-3.5 flex flex-col gap-2.5">
              <Row name="Base URL" value={s.baseUrl} />
              <Row name="API key" value={s.settings.apiKey} secret />
            </div>
          </section>
          <TestCard s={s} />
        </div>
      </div>
    </div>
  )
}
