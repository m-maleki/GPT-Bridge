import { randomUUID } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import { type Tokens, isExpiring, refresh } from './auth'

const BASE = 'https://chatgpt.com/backend-api/codex'
// Known ChatGPT/Codex model ids (from ChatMock's registry). Which of them actually work depends on the account's plan.
const KNOWN_MODELS = [
  'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna',
  'gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna',
  'gpt-5.5', 'gpt-5.4', 'gpt-5.4-mini', 'gpt-5.2', 'gpt-5.1', 'gpt-5',
  'gpt-5.3-codex', 'gpt-5.3-codex-spark', 'gpt-5.2-codex', 'gpt-5.1-codex-max', 'gpt-5.1-codex', 'gpt-5.1-codex-mini', 'gpt-5-codex', 'codex-mini',
]
const MIN_CLIENT_VERSION = '0.160.0'
let clientVersion: string | null = null

const vparts = (v: string) => v.split('.').map(Number)
const newer = (a: string, b: string) => {
  const x = vparts(a), y = vparts(b)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]
  return false
}

/** The model catalog is filtered by the Codex client version, so newer models need a recent version. */
async function resolveClientVersion(): Promise<string> {
  if (clientVersion) return clientVersion
  let v = MIN_CLIENT_VERSION
  try {
    const r = await fetch('https://api.github.com/repos/openai/codex/releases/latest', {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'gpt-bridge' },
      signal: AbortSignal.timeout(5000),
    })
    const tag = ((await r.json()) as Json).tag_name as string | undefined
    const m = tag && /^rust-v(\d+\.\d+\.\d+)$/.exec(tag)
    if (m && newer(m[1], v)) v = m[1]
  } catch {
    /* offline or rate-limited: use the minimum */
  }
  return (clientVersion = v)
}
const installationId = randomUUID()

export interface ProxyDeps {
  getTokens: () => Tokens | null
  setTokens: (t: Tokens) => void
  getKey: () => string
  log: (line: string) => void
}

type Json = Record<string, any>

async function freshTokens(d: ProxyDeps, force = false): Promise<Tokens> {
  let t = d.getTokens()
  if (!t) throw httpError(401, 'Sign in to your ChatGPT account first.')
  if (force || isExpiring(t)) {
    t = await refresh(t)
    d.setTokens(t)
  }
  return t
}

const httpError = (status: number, message: string) => Object.assign(new Error(message), { status })

function upstreamHeaders(t: Tokens, accept: string) {
  return {
    authorization: `Bearer ${t.accessToken}`,
    'content-type': 'application/json',
    accept,
    'chatgpt-account-id': t.accountId,
    'user-agent': 'gpt-bridge/0.1.0',
    originator: 'gpt-bridge',
    'openai-beta': 'responses=experimental',
    'x-codex-installation-id': installationId,
  }
}

async function callUpstream(d: ProxyDeps, body: Json, signal: AbortSignal) {
  const send = (t: Tokens) =>
    fetch(`${BASE}/responses`, {
      method: 'POST',
      headers: upstreamHeaders(t, 'text/event-stream'),
      body: JSON.stringify(body),
      signal,
    })
  let res = await send(await freshTokens(d))
  if (res.status === 401) res = await send(await freshTokens(d, true))
  return res
}

// ---- OpenAI chat.completions -> ChatGPT Responses -------------------------------------------

function textOf(c: any): string {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map((p) => (p?.type === 'text' ? p.text : '')).join('')
  return ''
}

function toResponsesBody(req: Json): Json {
  const instructions: string[] = []
  const input: Json[] = []
  for (const m of req.messages ?? []) {
    if (m.role === 'system' || m.role === 'developer') {
      instructions.push(textOf(m.content))
    } else if (m.role === 'user') {
      const parts = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : (m.content ?? [])
      input.push({
        type: 'message',
        role: 'user',
        content: parts.map((p: Json) =>
          p.type === 'image_url'
            ? { type: 'input_image', image_url: typeof p.image_url === 'string' ? p.image_url : p.image_url?.url }
            : { type: 'input_text', text: p.text ?? '' },
        ),
      })
    } else if (m.role === 'assistant') {
      const text = textOf(m.content)
      if (text) input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
      for (const tc of m.tool_calls ?? [])
        input.push({
          type: 'function_call',
          call_id: tc.id,
          name: tc.function?.name,
          arguments: tc.function?.arguments ?? '{}',
        })
    } else if (m.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: m.tool_call_id, output: textOf(m.content) })
    }
  }
  const body: Json = {
    model: req.model || 'gpt-5',
    instructions: instructions.join('\n\n') || 'You are a helpful assistant.',
    input,
    tools: (req.tools ?? [])
      .filter((t: Json) => t.type === 'function')
      .map((t: Json) => ({
        type: 'function',
        name: t.function.name,
        description: t.function.description,
        parameters: t.function.parameters ?? { type: 'object', properties: {} },
      })),
    tool_choice:
      typeof req.tool_choice === 'object' && req.tool_choice?.function
        ? { type: 'function', name: req.tool_choice.function.name }
        : (req.tool_choice ?? 'auto'),
    parallel_tool_calls: req.parallel_tool_calls ?? false,
    store: false,
    stream: true,
    prompt_cache_key: randomUUID(),
  }
  const effort = req.reasoning_effort ?? req.reasoning?.effort
  if (effort) body.reasoning = { effort, summary: 'auto' }
  if (req.response_format?.type === 'json_object') body.text = { format: { type: 'json_object' } }
  if (req.response_format?.type === 'json_schema') {
    const s = req.response_format.json_schema
    body.text = { format: { type: 'json_schema', name: s.name, schema: s.schema, strict: s.strict ?? true } }
  }
  return body
}

async function* sse(res: Response): AsyncGenerator<{ event: string; data: Json }> {
  const dec = new TextDecoder()
  let buf = ''
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true })
    let i
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i)
      buf = buf.slice(i + 2)
      const data = block
        .split('\n')
        .filter((l) => l.startsWith('data:'))
        .map((l) => l.slice(5).trim())
        .join('')
      if (!data || data === '[DONE]') continue
      try {
        const parsed = JSON.parse(data)
        yield { event: parsed.type ?? '', data: parsed }
      } catch {
        /* ignore malformed keep-alives */
      }
    }
  }
}

async function chatCompletions(d: ProxyDeps, req: Json, res: http.ServerResponse, signal: AbortSignal) {
  const wantStream = !!req.stream
  const model = req.model || 'gpt-5'
  const up = await callUpstream(d, toResponsesBody(req), signal)
  if (!up.ok) {
    const text = await up.text()
    d.log(`upstream ${up.status}: ${text.slice(0, 300)}`)
    res.writeHead(up.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: text.slice(0, 2000), type: 'upstream_error' } }))
    return
  }

  const id = 'chatcmpl-' + randomUUID()
  const created = Math.floor(Date.now() / 1000)
  const chunk = (delta: Json, finish: string | null = null, extra: Json = {}) => ({
    id,
    object: 'chat.completion.chunk',
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finish }],
    ...extra,
  })

  if (wantStream) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
  }
  const write = (o: Json) => res.write(`data: ${JSON.stringify(o)}\n\n`)

  let text = ''
  let usage: Json | undefined
  let sawTool = false
  const calls: { id: string; name: string; args: string }[] = []
  const toolIndex = new Map<string, number>()
  if (wantStream) write(chunk({ role: 'assistant', content: '' }))

  for await (const { event, data } of sse(up)) {
    if (event === 'response.output_text.delta') {
      text += data.delta
      if (wantStream) write(chunk({ content: data.delta }))
    } else if (event === 'response.output_item.added' && data.item?.type === 'function_call') {
      sawTool = true
      const idx = calls.length
      toolIndex.set(data.item.id, idx)
      calls.push({ id: data.item.call_id, name: data.item.name, args: '' })
      if (wantStream)
        write(
          chunk({
            tool_calls: [
              { index: idx, id: data.item.call_id, type: 'function', function: { name: data.item.name, arguments: '' } },
            ],
          }),
        )
    } else if (event === 'response.function_call_arguments.delta') {
      const idx = toolIndex.get(data.item_id)
      if (idx !== undefined) {
        calls[idx].args += data.delta
        if (wantStream) write(chunk({ tool_calls: [{ index: idx, function: { arguments: data.delta } }] }))
      }
    } else if (event === 'response.completed') {
      const u = data.response?.usage
      if (u)
        usage = {
          prompt_tokens: u.input_tokens ?? 0,
          completion_tokens: u.output_tokens ?? 0,
          total_tokens: u.total_tokens ?? 0,
        }
    } else if (event === 'response.failed' || event === 'error') {
      const msg = data.response?.error?.message ?? data.message ?? 'upstream error'
      if (wantStream) {
        write({ error: { message: msg } })
        res.write('data: [DONE]\n\n')
        res.end()
      } else {
        res.writeHead(502, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: msg } }))
      }
      return
    }
  }

  const finish = sawTool ? 'tool_calls' : 'stop'
  if (wantStream) {
    write(chunk({}, finish, usage ? { usage } : {}))
    res.write('data: [DONE]\n\n')
    res.end()
  } else {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(
      JSON.stringify({
        id,
        object: 'chat.completion',
        created,
        model,
        choices: [
          {
            index: 0,
            finish_reason: finish,
            message: {
              role: 'assistant',
              content: text || null,
              ...(calls.length && {
                tool_calls: calls.map((c) => ({
                  id: c.id,
                  type: 'function',
                  function: { name: c.name, arguments: c.args },
                })),
              }),
            },
          },
        ],
        usage: usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
      }),
    )
  }
}

async function listModels(d: ProxyDeps): Promise<string[]> {
  let account: string[] = []
  try {
    const t = await freshTokens(d)
    const r = await fetch(`${BASE}/models?client_version=${await resolveClientVersion()}`, {
      headers: { ...upstreamHeaders(t, 'application/json') },
    })
    if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`)
    const j = (await r.json()) as Json
    const all = ((j.models ?? []) as Json[]).filter((m) => m.slug)
    const rank = (m: Json) => (m.visibility === 'list' ? 0 : 1e9) + (m.priority ?? 1e6)
    account = all.sort((a, b) => rank(a) - rank(b)).map((m) => m.slug as string)
    d.log(`account catalog: ${all.map((m) => `${m.slug} [${m.visibility ?? '?'}${m.display_name ? ', ' + m.display_name : ''}]`).join('; ') || '(empty)'}`)
  } catch (e) {
    d.log(`models: could not load your account's list (${(e as Error).message})`)
  }
  return [...account, ...KNOWN_MODELS.filter((m) => !account.includes(m))]
}

// ---- HTTP server ------------------------------------------------------------------------------

/** Plain HTTP, or HTTPS when a certificate and key are given. */
export function createProxy(d: ProxyDeps, tls?: { cert: string; key: string }): http.Server | https.Server {
  const handler: http.RequestListener = async (req, res) => {
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'GET,POST,OPTIONS',
    }
    for (const [k, v] of Object.entries(cors)) res.setHeader(k, v)
    if (req.method === 'OPTIONS') return void res.writeHead(204).end()

    const path = (req.url ?? '/').split('?')[0].replace(/^\/v1(?=\/)/, '')
    const json = (status: number, body: Json) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (path === '/' || path === '/health') return json(200, { ok: true })

    const auth = req.headers.authorization?.replace(/^Bearer\s+/i, '')
    if (auth !== d.getKey()) return json(401, { error: { message: 'Invalid API key', type: 'invalid_request_error' } })

    const ac = new AbortController()
    res.on('close', () => ac.abort())
    try {
      if (req.method === 'GET' && path === '/models') {
        const ids = await listModels(d)
        return json(200, {
          object: 'list',
          data: ids.map((id) => ({ id, object: 'model', created: 0, owned_by: 'chatgpt' })),
        })
      }
      if (req.method === 'POST' && path === '/chat/completions') {
        let raw = ''
        for await (const c of req) raw += c
        const body = JSON.parse(raw || '{}')
        d.log(`chat ${body.model ?? ''} stream=${!!body.stream}`)
        return await chatCompletions(d, body, res, ac.signal)
      }
      json(404, { error: { message: `Unknown route ${req.method} ${path}` } })
    } catch (e) {
      const err = e as Error & { status?: number }
      if (ac.signal.aborted) return
      d.log(`error: ${err.message}`)
      if (!res.headersSent) json(err.status ?? 500, { error: { message: err.message } })
      else res.end()
    }
  }
  return tls ? https.createServer({ cert: tls.cert, key: tls.key, minVersion: 'TLSv1.2' }, handler) : http.createServer(handler)
}
