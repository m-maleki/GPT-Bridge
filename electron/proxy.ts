import { randomUUID } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import { type Tokens, isExpiring, refresh } from './auth'

const BASE = 'https://chatgpt.com/backend-api/codex'
// Known ChatGPT/Codex model ids (from ChatMock's registry). Which of them actually work depends on the account's plan.
const KNOWN_MODELS = [
  'gpt-6.1-terra', 'gpt-6.1-sol',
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
  /** Offer the image tool to the model on every chat request, so users can simply ask for a picture. */
  imagesInChat: () => boolean
  log: (line: string, details?: Record<string, string | number | boolean | null>) => void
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

const httpError = (status: number, message: string, type = 'invalid_request_error', code?: string) =>
  Object.assign(new Error(message), { status, type, code })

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

/** The upstream error text, shortened, with the message pulled out of a JSON body when there is one. */
function upstreamMessage(text: string): string {
  try {
    const j = JSON.parse(text)
    return String(j.error?.message ?? j.detail ?? text).slice(0, 2000)
  } catch {
    return text.slice(0, 2000)
  }
}

// ---- Models -------------------------------------------------------------------------------------

let catalog: { account: string; at: number; slugs: Promise<string[]> } | null = null

async function fetchCatalog(d: ProxyDeps): Promise<string[]> {
  const t = await freshTokens(d)
  const r = await fetch(`${BASE}/models?client_version=${await resolveClientVersion()}`, {
    headers: { ...upstreamHeaders(t, 'application/json') },
    signal: AbortSignal.timeout(15_000),
  })
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`)
  const j = (await r.json()) as Json
  const all = ((j.models ?? []) as Json[]).filter((m) => m.slug)
  const rank = (m: Json) => (m.visibility === 'list' ? 0 : 1e9) + (m.priority ?? 1e6)
  d.log(`account catalog: ${all.map((m) => `${m.slug} [${m.visibility ?? '?'}${m.display_name ? ', ' + m.display_name : ''}]`).join('; ') || '(empty)'}`)
  return all.sort((a, b) => rank(a) - rank(b)).map((m) => m.slug as string)
}

/** The models this account may use, best first. Cached for ten minutes; empty when the list cannot be loaded. */
function accountModels(d: ProxyDeps): Promise<string[]> {
  const account = d.getTokens()?.accountId ?? ''
  if (catalog && catalog.account === account && Date.now() - catalog.at < 10 * 60_000) return catalog.slugs
  const entry = { account, at: Date.now(), slugs: Promise.resolve<string[]>([]) }
  entry.slugs = fetchCatalog(d).catch((e) => {
    d.log(`models: could not load your account's list (${(e as Error).message})`)
    if (catalog === entry) catalog = null // try again on the next request
    return []
  })
  catalog = entry
  return entry.slugs
}

/** The models clients may use: the account's own list, or the built-in list when it cannot be loaded. */
async function listModels(d: ProxyDeps): Promise<string[]> {
  const account = await accountModels(d)
  return account.length ? account : KNOWN_MODELS
}

/**
 * The model a request runs on. A request without a model gets the account's first model. A model the account does
 * not offer is refused, never swapped for another one. When the account's list cannot be loaded, the name is passed
 * on and the backend decides.
 */
async function resolveModel(d: ProxyDeps, requested: unknown): Promise<string> {
  const account = await accountModels(d)
  if (requested == null || requested === '') return account[0] ?? KNOWN_MODELS[0]
  const name = String(requested)
  if (!account.length || account.includes(name)) return name
  throw httpError(
    404,
    `The model '${name}' is not available. Use one of: ${account.join(', ')}.`,
    'invalid_request_error',
    'model_not_found',
  )
}

// ---- Images -------------------------------------------------------------------------------------

const IMAGE_SIZES = ['auto', '1024x1024', '1536x1024', '1024x1536']
const IMAGE_FORMATS = ['png', 'jpeg', 'webp']
/** Models answered with an error when they were given the image tool; chat on them goes on without it. */
const noImageModels = new Set<string>()
/** Whether the backend accepts forcing the image tool; if it refuses once, the model is only asked to use it. */
let canForceImageTool = true

const IMAGE_QUALITIES = ['auto', 'low', 'medium', 'high']

/**
 * Any requested WxH size becomes the nearest one the image tool supports, so DALL·E sizes keep working. Anything
 * else is refused when `strict` (the Images API), and left to the tool's default otherwise (a chat tool definition).
 */
function imageSize(size: unknown, strict: boolean): string | undefined {
  if (size == null || size === '') return undefined
  if (typeof size === 'string' && IMAGE_SIZES.includes(size)) return size
  const m = typeof size === 'string' ? /^(\d+)x(\d+)$/.exec(size) : null
  if (!m) {
    if (strict) throw httpError(400, `'size' must be one of ${IMAGE_SIZES.join(', ')} (or another WxH size, which is mapped to the nearest).`, 'invalid_request_error', 'invalid_size')
    return undefined
  }
  const [w, h] = [Number(m[1]), Number(m[2])]
  return w > h ? '1536x1024' : w < h ? '1024x1536' : '1024x1024'
}

/** OpenAI Images API options -> an image_generation tool, mapping the DALL·E values to their nearest equivalent. */
function imageTool(o: Json, strict = false): Json {
  const tool: Json = { type: 'image_generation' }
  const size = imageSize(o.size, strict)
  if (size) tool.size = size
  const quality = ({ standard: 'medium', hd: 'high' } as Json)[o.quality] ?? o.quality
  if (IMAGE_QUALITIES.includes(quality)) tool.quality = quality
  else if (strict && quality != null && quality !== '')
    throw httpError(400, `'quality' must be one of ${IMAGE_QUALITIES.join(', ')} (or standard, hd).`, 'invalid_request_error', 'invalid_quality')
  if (['auto', 'transparent', 'opaque'].includes(o.background)) tool.background = o.background
  if (IMAGE_FORMATS.includes(o.output_format)) tool.output_format = o.output_format
  const compression = Number(o.output_compression)
  if (o.output_compression != null && compression >= 0 && compression <= 100) tool.output_compression = compression
  if (['auto', 'low'].includes(o.moderation)) tool.moderation = o.moderation
  const partials = Number(o.partial_images)
  if (partials >= 1 && partials <= 3) tool.partial_images = partials
  return tool
}

const imageMime = (format?: string) => `image/${IMAGE_FORMATS.includes(format ?? '') ? format : 'png'}`

/** The MIME type of an uploaded image, from its first bytes when the client did not say. */
function sniffMime(buf: Buffer, declared: string): string {
  if (declared.startsWith('image/')) return declared
  if (buf[0] === 0x89 && buf[1] === 0x50) return 'image/png'
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'image/jpeg'
  if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') return 'image/webp'
  if (buf.subarray(0, 3).toString() === 'GIF') return 'image/gif'
  return 'image/png'
}

/** Width x height read from a PNG, JPEG or WebP file's header, or undefined when it cannot be read. */
function imageDims(b64: string): string | undefined {
  // Headers are near the start (a JPEG's SOF usually within the first few KB); decode only a prefix.
  const buf = Buffer.from(b64.slice(0, 256 * 1024 - ((256 * 1024) % 4)), 'base64')
  const fmt = (w: number, h: number) => (w > 0 && h > 0 ? `${w}x${h}` : undefined)
  try {
    if (buf[0] === 0x89 && buf.subarray(12, 16).toString() === 'IHDR') return fmt(buf.readUInt32BE(16), buf.readUInt32BE(20))
    if (buf.subarray(0, 4).toString() === 'RIFF' && buf.subarray(8, 12).toString() === 'WEBP') {
      const chunk = buf.subarray(12, 16).toString()
      if (chunk === 'VP8 ') return fmt(buf.readUInt16LE(26) & 0x3fff, buf.readUInt16LE(28) & 0x3fff)
      if (chunk === 'VP8L') {
        const bits = buf.readUInt32LE(21)
        return fmt((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
      }
      if (chunk === 'VP8X') return fmt(buf.readUIntLE(24, 3) + 1, buf.readUIntLE(27, 3) + 1)
      return undefined
    }
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let i = 2
      while (i + 9 < buf.length) {
        if (buf[i] !== 0xff) return undefined
        const marker = buf[i + 1]
        if (marker === 0xff) {
          i++ // fill byte
          continue
        }
        // SOF0-SOF15, except DHT (C4), JPG (C8) and DAC (CC), carry the frame size.
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
          return fmt(buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5))
        i += 2 + buf.readUInt16BE(i + 2)
      }
    }
  } catch {
    /* truncated or unusual header */
  }
  return undefined
}

interface ImageJob {
  model: string
  prompt: string
  /** Images to edit or take as reference, as URLs or data URLs. */
  images: string[]
  mask?: string
  tool: Json
}

interface ImageResult {
  b64: string
  revisedPrompt?: string
  format: string
  size?: string
  quality?: string
  background?: string
  /** Tokens of the image tool, the figure the OpenAI Images API reports. */
  usage?: Json
  /** Tokens of the chat model that read the prompt and called the tool. */
  modelUsage?: Json
}

/** How the image differs from an explicit (not auto) size or quality request, as readable phrases. */
function mismatches(tool: Json, r: ImageResult): string[] {
  const off: string[] = []
  if (tool.size && tool.size !== 'auto' && r.size && r.size !== tool.size) off.push(`size ${tool.size} was requested, ${r.size} was made`)
  if (tool.quality && tool.quality !== 'auto' && r.quality && r.quality !== tool.quality)
    off.push(`quality ${tool.quality} was requested, ${r.quality} was made`)
  return off
}

/** Adds up usage objects field by field, nested details included. */
function sumUsage(list: (Json | undefined)[]): Json | undefined {
  const add = (a: Json, b: Json): Json => {
    for (const [k, v] of Object.entries(b)) {
      if (typeof v === 'number') a[k] = (a[k] ?? 0) + v
      else if (v && typeof v === 'object') a[k] = add(a[k] ?? {}, v)
    }
    return a
  }
  const present = list.filter((u): u is Json => !!u)
  return present.length ? present.reduce((a, u) => add(a, u), {}) : undefined
}

/** One upstream request that makes one image. onPartial gets the in-progress previews when the tool asks for them. */
async function generateImage(
  d: ProxyDeps,
  job: ImageJob,
  signal: AbortSignal,
  onPartial?: (b64: string, index: number) => void,
): Promise<ImageResult> {
  const tool: Json = { ...job.tool, ...(job.mask && { input_image_mask: { image_url: job.mask } }) }
  // The tool settings alone have been seen to be overridden; also state them to the model that makes the call.
  const target = [
    tool.size && tool.size !== 'auto' && `size ${tool.size}`,
    tool.quality && tool.quality !== 'auto' && `quality ${tool.quality}`,
  ].filter(Boolean)
  const body = (force: boolean): Json => ({
    model: job.model,
    instructions:
      (job.images.length
        ? 'Edit the image(s) the user gives you as they describe, by calling the image_generation tool once. Do not ask questions.'
        : 'Create the image the user describes by calling the image_generation tool once. Do not ask questions.') +
      (target.length ? ` Call the tool with exactly ${target.join(' and ')}.` : ''),
    input: [
      {
        type: 'message',
        role: 'user',
        content: [
          ...job.images.map((url) => ({ type: 'input_image', image_url: url })),
          { type: 'input_text', text: job.prompt },
        ],
      },
    ],
    tools: [tool],
    tool_choice: force ? { type: 'image_generation' } : 'auto',
    parallel_tool_calls: false,
    store: false,
    stream: true,
  })

  let up = await callUpstream(d, body(canForceImageTool), signal)
  if (!up.ok && up.status === 400 && canForceImageTool) {
    const text = await up.text()
    if (/tool_choice/i.test(text)) {
      canForceImageTool = false
      d.log('images: the backend does not accept a forced image tool; asking the model to use it instead')
      up = await callUpstream(d, body(false), signal)
    } else {
      throw httpError(400, upstreamMessage(text), 'upstream_error')
    }
  }
  if (!up.ok) {
    const text = await up.text()
    d.log(`upstream ${up.status}: ${text.slice(0, 300)}`)
    throw httpError(up.status, upstreamMessage(text), 'upstream_error')
  }

  let result: ImageResult | undefined
  let said = ''
  for await (const { event, data } of sse(up)) {
    if (event === 'response.image_generation_call.partial_image' && data.partial_image_b64) {
      onPartial?.(data.partial_image_b64, data.partial_image_index ?? 0)
    } else if (event === 'response.output_item.done' && data.item?.type === 'image_generation_call' && data.item.result) {
      const it = data.item
      // Report what was made, never what was asked for: the size is read from the image itself.
      result = {
        b64: it.result,
        revisedPrompt: it.revised_prompt,
        format: it.output_format ?? tool.output_format ?? 'png',
        size: imageDims(it.result) ?? it.size,
        quality: it.quality,
        background: it.background,
      }
      const off = mismatches(tool, result)
      if (off.length) d.log(`images: the backend did not follow the request (${off.join('; ')})`)
    } else if (event === 'response.output_text.delta') {
      said += data.delta
    } else if (event === 'response.completed') {
      const image = data.response?.tool_usage?.image_gen
      if (result) {
        result.usage = image ?? data.response?.usage
        if (image && data.response?.usage) result.modelUsage = data.response.usage
      }
    } else if (event === 'response.failed' || event === 'error') {
      throw httpError(502, data.response?.error?.message ?? data.message ?? 'upstream error', 'upstream_error')
    }
  }
  if (!result) {
    // Usually a refusal: the model answered in words instead of drawing.
    throw httpError(400, said.trim() ? `No image was made. The model said: ${said.trim().slice(0, 1000)}` : 'No image was made.', 'image_generation_failed')
  }
  return result
}

/** Runs the jobs at most `limit` at a time, keeping their order. */
async function pooled<T>(count: number, limit: number, fn: (i: number) => Promise<T>): Promise<T[]> {
  const out = new Array<T>(count)
  let next = 0
  const worker = async () => {
    while (next < count) {
      const i = next++
      out[i] = await fn(i)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, count) }, worker))
  return out
}

/** POST /images/generations and /images/edits, answered in the OpenAI Images API format. */
async function images(d: ProxyDeps, o: Json, edit: boolean, res: http.ServerResponse, signal: AbortSignal) {
  const prompt = typeof o.prompt === 'string' ? o.prompt.trim() : ''
  if (!prompt) throw httpError(400, "'prompt' is required.")
  if (edit && !o.images?.length) throw httpError(400, "'image' is required.")
  const n = o.n == null ? 1 : Number(o.n)
  if (!Number.isInteger(n) || n < 1 || n > 10) throw httpError(400, "'n' must be a whole number from 1 to 10.")

  // The image is made by a chat model that holds the image tool, so `model` names one of the account's chat models.
  const chat = typeof o.model === 'string' && /^(gpt-image|dall-e|chatgpt-image)/i.test(o.model) ? await listModels(d) : []
  if (chat.length && !chat.includes(o.model)) {
    throw httpError(
      404,
      `The model '${o.model}' is not available. This API has no separate image models: set 'model' to a chat model ` +
        `(${chat.join(', ')}); it hands the prompt to OpenAI's image tool, which is the same for every chat model.`,
      'invalid_request_error',
      'model_not_found',
    )
  }
  const model = await resolveModel(d, o.model)
  const tool = imageTool(o, true)
  const job: ImageJob = { model, prompt, images: o.images ?? [], mask: o.mask, tool }
  const created = Math.floor(Date.now() / 1000)
  const asUrl = o.response_format === 'url'
  const kind = edit ? 'image_edit' : 'image_generation'
  d.log(`${edit ? 'image edit' : 'image'} via ${model} n=${n}${tool.size ? ' size=' + tool.size : ''}${tool.quality ? ' quality=' + tool.quality : ''}`)

  const meta = (r: ImageResult) => ({
    ...(r.size && { size: r.size }),
    ...(r.quality && { quality: r.quality }),
    ...(r.background && { background: r.background }),
    output_format: r.format,
  })
  // Not part of the OpenAI format: says when the backend did not follow the requested size or quality.
  const warnings = (rs: ImageResult[]) => {
    const all = [...new Set(rs.flatMap((r) => mismatches(tool, r)))]
    return all.length ? { warnings: all.map((w) => `The backend did not follow the request: ${w}.`) } : {}
  }

  if (o.stream) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
    // A failed image ends the stream while the others may still be running; they must not write after that.
    const send = (type: string, payload: Json) =>
      !res.writableEnded && res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`)
    const keepAlive = setInterval(() => !res.writableEnded && res.write(': keep-alive\n\n'), 15_000)
    try {
      await pooled(n, 4, async () => {
        const r = await generateImage(d, job, signal, (b64, index) =>
          send(`${kind}.partial_image`, { b64_json: b64, partial_image_index: index, created_at: created, ...meta({ b64, format: tool.output_format ?? 'png', size: imageDims(b64) }) }),
        )
        send(`${kind}.completed`, { b64_json: r.b64, created_at: created, ...meta(r), ...(r.usage && { usage: r.usage }), ...warnings([r]) })
      })
    } catch (e) {
      if (!signal.aborted) send('error', { error: { message: (e as Error).message, type: (e as { type?: string }).type ?? 'upstream_error' } })
    } finally {
      clearInterval(keepAlive)
      res.end()
    }
    return
  }

  const results = await pooled(n, 4, () => generateImage(d, job, signal))
  d.log(`${n === 1 ? 'image' : n + ' images'} done`)
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(
    JSON.stringify({
      created,
      data: results.map((r) => ({
        ...(asUrl ? { url: `data:${imageMime(r.format)};base64,${r.b64}` } : { b64_json: r.b64 }),
        ...(r.revisedPrompt && { revised_prompt: r.revisedPrompt }),
      })),
      ...meta(results[0]),
      ...warnings(results),
      model,
      ...(sumUsage(results.map((r) => r.usage)) && { usage: sumUsage(results.map((r) => r.usage)) }),
      ...(sumUsage(results.map((r) => r.modelUsage)) && { model_usage: sumUsage(results.map((r) => r.modelUsage)) }),
    }),
  )
}

/** The edit request as JSON (images: [{image_url}]) or as the multipart form the OpenAI SDKs send. */
async function editRequest(raw: Buffer, contentType: string): Promise<Json> {
  if (!/^multipart\/form-data/i.test(contentType)) {
    const o = JSON.parse(raw.toString('utf8') || '{}')
    const url = (x: any) => (typeof x === 'string' ? x : x?.image_url)
    if (o.images?.some((x: any) => !url(x))) throw httpError(400, 'Images must be given as image_url (a URL or a data URL); file ids are not supported.')
    return { ...o, images: (o.images ?? (o.image ? [o.image] : [])).map(url), mask: url(o.mask) }
  }
  const form = await new Response(new Uint8Array(raw), { headers: { 'content-type': contentType } }).formData()
  const o: Json = {}
  const toUrl = async (f: Blob) => {
    const buf = Buffer.from(await f.arrayBuffer())
    return `data:${sniffMime(buf, f.type)};base64,${buf.toString('base64')}`
  }
  o.images = []
  for (const [key, value] of form.entries()) {
    if (typeof value === 'string') {
      if (key !== 'image' && key !== 'image[]' && key !== 'mask') o[key] = value
    } else if (key === 'image' || key === 'image[]') {
      o.images.push(await toUrl(value))
    } else if (key === 'mask') {
      o.mask = await toUrl(value)
    }
  }
  if (o.stream !== undefined) o.stream = o.stream === 'true'
  return o
}

// ---- OpenAI chat.completions -> ChatGPT Responses -------------------------------------------

function textOf(c: any): string {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map((p) => (p?.type === 'text' ? p.text : '')).join('')
  return ''
}

const DATA_IMAGE_MD = /!\[[^\]]*\]\((data:image\/[^)\s]+)\)/g

/**
 * Images the bridge put in an earlier reply come back in the history as megabytes of base64. Take them out of the
 * text and return them separately, so they are not sent as text.
 */
function splitImages(m: Json): { text: string; urls: string[] } {
  const urls: string[] = []
  const text = textOf(m.content)
    .replace(DATA_IMAGE_MD, (_, url: string) => {
      urls.push(url)
      return '[image]'
    })
    .trim()
  for (const img of m.images ?? []) {
    const url = typeof img?.image_url === 'string' ? img.image_url : img?.image_url?.url
    if (url && !urls.includes(url)) urls.push(url)
  }
  return { text, urls }
}

function toResponsesBody(req: Json, model: string, withImageTool: boolean): Json {
  const instructions: string[] = []
  const input: Json[] = []
  const messages: Json[] = req.messages ?? []
  // Only the newest reply's pictures are shown to the model again, so "make it blue" works without resending them all.
  let lastImages = -1
  messages.forEach((m, i) => {
    if (m.role === 'assistant' && !m.tool_calls?.length && splitImages(m).urls.length) lastImages = i
  })
  messages.forEach((m, i) => {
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
      const { text, urls } = splitImages(m)
      if (text) input.push({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
      if (i === lastImages)
        input.push({
          type: 'message',
          role: 'user',
          content: [
            { type: 'input_text', text: '(For reference: the image(s) you made in your previous reply.)' },
            ...urls.map((url) => ({ type: 'input_image', image_url: url })),
          ],
        })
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
  })

  const tools: Json[] = []
  for (const t of req.tools ?? []) {
    if (t.type === 'function')
      tools.push({
        type: 'function',
        name: t.function.name,
        description: t.function.description,
        parameters: t.function.parameters ?? { type: 'object', properties: {} },
      })
    else if (t.type === 'image_generation') tools.push(imageTool({ ...t, ...t.image_generation }))
  }
  if (withImageTool && !tools.some((t) => t.type === 'image_generation')) tools.push({ type: 'image_generation' })

  const body: Json = {
    model,
    instructions: instructions.join('\n\n') || 'You are a helpful assistant.',
    input,
    tools,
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

async function chatCompletions(
  d: ProxyDeps,
  req: Json,
  res: http.ServerResponse,
  signal: AbortSignal,
  onResult: (details: Record<string, string | number | boolean | null>) => void,
) {
  const wantStream = !!req.stream
  const model = await resolveModel(d, req.model)
  // Only when the model is free to choose: with 'required' or a forced tool it could answer with a picture
  // instead of the call the client needs, and a picture would break a JSON-only reply.
  const offerImages =
    d.imagesInChat() &&
    (req.tool_choice == null || req.tool_choice === 'auto') &&
    !['json_object', 'json_schema'].includes(req.response_format?.type) &&
    !noImageModels.has(model)
  let up = await callUpstream(d, toResponsesBody(req, model, offerImages), signal)
  if (!up.ok && up.status === 400 && offerImages) {
    // Not every model takes the image tool; answer without it rather than failing the chat.
    const text = await up.text()
    if (/image_generation|image generation/i.test(text)) {
      noImageModels.add(model)
      d.log(`${model} does not accept the image tool; chatting without it`)
      up = await callUpstream(d, toResponsesBody(req, model, false), signal)
    } else {
      up = new Response(text, { status: up.status })
    }
  }
  if (!up.ok) {
    const text = await up.text()
    d.log(`upstream ${up.status}: ${text.slice(0, 300)}`)
    onResult({ 'model error': upstreamMessage(text), 'upstream status': up.status })
    res.writeHead(up.status, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ error: { message: upstreamMessage(text), type: 'upstream_error' } }))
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

  let keepAlive: NodeJS.Timeout | undefined
  if (wantStream) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' })
    // An image takes a while and sends nothing meanwhile; SSE comments keep clients with idle timeouts connected.
    keepAlive = setInterval(() => res.write(': keep-alive\n\n'), 15_000)
  }
  const write = (o: Json) => res.write(`data: ${JSON.stringify(o)}\n\n`)

  let text = ''
  let usage: Json | undefined
  let sawTool = false
  const calls: { id: string; name: string; args: string }[] = []
  const images: Json[] = []
  const toolIndex = new Map<string, number>()
  if (wantStream) write(chunk({ role: 'assistant', content: '' }))

  try {
    for await (const { event, data } of sse(up)) {
      if (event === 'response.output_text.delta') {
        text += data.delta
        if (wantStream) write(chunk({ content: data.delta }))
      } else if (event === 'response.output_item.added' && data.item?.type === 'image_generation_call') {
        d.log('generating an image…')
      } else if (event === 'response.output_item.done' && data.item?.type === 'image_generation_call' && data.item.result) {
        // The picture goes in the text as Markdown, which most chat apps show, and in `images` (the OpenRouter format).
        const url = `data:${imageMime(data.item.output_format)};base64,${data.item.result}`
        const image = { type: 'image_url', image_url: { url } }
        const md = `${text && !text.endsWith('\n') ? '\n\n' : ''}![image](${url})\n\n`
        images.push(image)
        text += md
        d.log(`image made (${Math.round((data.item.result.length * 3) / 4 / 1024)} KB)`)
        if (wantStream) write(chunk({ content: md, images: [image] }))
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
        onResult({ 'model error': String(msg).slice(0, 500), 'upstream status': 502 })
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
  } finally {
    clearInterval(keepAlive)
  }

  const finish = sawTool ? 'tool_calls' : 'stop'
  const safeReply = text.replace(/!\[[^\]]*\]\(data:image\/[^)\s]+\)/g, '[generated image]')
  const replyLog = safeReply.length > 20000 ? `${safeReply.slice(0, 20000)}\n[truncated in activity log]` : safeReply
  onResult({
    'model reply': replyLog || (calls.length ? `[tool calls: ${calls.map((call) => call.name).join(', ')}]` : '(empty reply)'),
    'tool calls': calls.map((call) => call.name).join(', '),
    'generated images': images.length,
    'upstream status': 200,
  })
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
              ...(images.length && { images }),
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

// ---- HTTP server ------------------------------------------------------------------------------

const MAX_BODY = 64 * 1024 * 1024

async function readBody(req: http.IncomingMessage): Promise<Buffer> {
  const parts: Buffer[] = []
  let size = 0
  for await (const c of req) {
    size += (c as Buffer).length
    if (size > MAX_BODY) throw httpError(413, 'The request is larger than 64 MB.')
    parts.push(c as Buffer)
  }
  return Buffer.concat(parts)
}

const parseJson = (raw: Buffer): Json => {
  try {
    return JSON.parse(raw.toString('utf8') || '{}')
  } catch {
    throw httpError(400, 'The request body is not valid JSON.')
  }
}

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
        const body = parseJson(await readBody(req))
        const messages = Array.isArray(body.messages) ? body.messages : []
        const contentLength = messages.reduce((total: number, message: Json) => {
          const value = typeof message.content === 'string' ? message.content : JSON.stringify(message.content ?? '')
          return total + value.length
        }, 0)
        const startedAt = Date.now()
        let completionDetails: Record<string, string | number | boolean | null> = {}
        const contentForLog = (value: unknown): string => {
          if (typeof value === 'string') return value
          if (!Array.isArray(value)) return ''
          return value.map((part: Json) => {
            if (typeof part === 'string') return part
            if (typeof part?.text === 'string') return part.text
            const type = String(part?.type ?? 'content')
            return type.includes('image') ? '[image attachment]' : `[${type}]`
          }).join('\n')
        }
        const lastUser = [...messages].reverse().find((message: Json) => message.role === 'user')
        const rawUserMessage = lastUser ? contentForLog(lastUser.content) : ''
        const userMessage = rawUserMessage.length > 20000 ? `${rawUserMessage.slice(0, 20000)}\n[truncated in activity log]` : rawUserMessage
        const requestDetails = {
          method: req.method,
          endpoint: req.url ?? path,
          model: body.model ?? '(default model)',
          streaming: !!body.stream,
          messages: messages.length,
          roles: [...new Set(messages.map((message: Json) => String(message.role ?? 'unknown')))].join(', ') || 'none',
          'user message': userMessage || '(no text message)',
          'input characters': contentLength,
          tools: Array.isArray(body.tools) ? body.tools.length : 0,
          'response format': body.response_format?.type ?? 'default',
        }
        res.once('finish', () => d.log(`chat ${body.model ?? '(default model)'} stream=${!!body.stream} status=${res.statusCode}`, {
          ...requestDetails,
          status: res.statusCode,
          'duration ms': Date.now() - startedAt,
          streaming: !!body.stream,
          'content type': String(res.getHeader('content-type') ?? 'unknown'),
          'upstream status': res.statusCode,
          ...completionDetails,
        }))
        return await chatCompletions(d, body, res, ac.signal, (details) => { completionDetails = details })
      }
      if (req.method === 'POST' && path === '/images/generations') {
        return await images(d, parseJson(await readBody(req)), false, res, ac.signal)
      }
      if (req.method === 'POST' && path === '/images/edits') {
        const body = await editRequest(await readBody(req), req.headers['content-type'] ?? '')
        return await images(d, body, true, res, ac.signal)
      }
      json(404, { error: { message: `Unknown route ${req.method} ${path}` } })
    } catch (e) {
      const err = e as Error & { status?: number; type?: string; code?: string }
      if (ac.signal.aborted) return
      d.log(`error: ${err.message.slice(0, 300)}`, {
        method: req.method ?? 'unknown',
        endpoint: req.url ?? 'unknown',
        status: err.status ?? 500,
        type: err.type ?? 'server_error',
      })
      if (!res.headersSent) json(err.status ?? 500, {
          error: { message: err.message, type: err.type ?? 'server_error', ...(err.code && { code: err.code }) },
        })
      else res.end()
    }
  }
  return tls ? https.createServer({ cert: tls.cert, key: tls.key, minVersion: 'TLSv1.2' }, handler) : http.createServer(handler)
}
