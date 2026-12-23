import { createHash, randomBytes } from 'node:crypto'
import http from 'node:http'
import { shell } from 'electron'

export const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann'
export const ISSUER = 'https://auth.openai.com'
const PORT = 1455
const REDIRECT = `http://localhost:${PORT}/auth/callback`

export interface Tokens {
  idToken: string
  accessToken: string
  refreshToken: string
  accountId: string
  email: string
  plan: string
  lastRefresh: number
}

const b64url = (b: Buffer) => b.toString('base64url')

function claims(jwt: string): Record<string, any> {
  try {
    return JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'))
  } catch {
    return {}
  }
}

function toTokens(p: any, prev?: Tokens): Tokens {
  const idToken: string = p.id_token || prev?.idToken || ''
  const accessToken: string = p.access_token || prev?.accessToken || ''
  const idc = claims(idToken)
  const acc = claims(accessToken)
  const auth = idc['https://api.openai.com/auth'] ?? {}
  const accAuth = acc['https://api.openai.com/auth'] ?? {}
  return {
    idToken,
    accessToken,
    refreshToken: p.refresh_token || prev?.refreshToken || '',
    accountId: auth.chatgpt_account_id || prev?.accountId || '',
    email: idc.email || prev?.email || '',
    plan: accAuth.chatgpt_plan_type || auth.chatgpt_plan_type || prev?.plan || '',
    lastRefresh: Date.now(),
  }
}

let pending: http.Server | null = null

export function cancelLogin() {
  pending?.close()
  pending = null
}

/** Browser PKCE login. Resolves with tokens once the user finished signing in. */
export function login(): Promise<Tokens> {
  cancelLogin()
  const verifier = b64url(randomBytes(64))
  const challenge = b64url(createHash('sha256').update(verifier).digest())
  const state = b64url(randomBytes(16))

  const url =
    `${ISSUER}/oauth/authorize?` +
    new URLSearchParams({
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      scope: 'openid profile email offline_access',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      id_token_add_organizations: 'true',
      codex_cli_simplified_flow: 'true',
      state,
      originator: 'gpt-bridge',
    })

  return new Promise<Tokens>((resolve, reject) => {
    const server = http.createServer(async (req, res) => {
      const u = new URL(req.url ?? '/', `http://localhost:${PORT}`)
      if (u.pathname !== '/auth/callback') {
        res.writeHead(404).end()
        return
      }
      const page = (title: string, msg: string) => {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        res.end(
          `<!doctype html><html lang="en"><meta charset="utf-8"><title>${title}</title>` +
            `<body style="font-family:Segoe UI,sans-serif;text-align:center;margin-top:90px"><h1>${title}</h1><p>${msg}</p></body></html>`,
        )
      }
      try {
        if (u.searchParams.get('state') !== state) throw new Error('state mismatch')
        const code = u.searchParams.get('code')
        if (!code) throw new Error(u.searchParams.get('error_description') || 'no code')
        const r = await fetch(`${ISSUER}/oauth/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: REDIRECT,
            client_id: CLIENT_ID,
            code_verifier: verifier,
          }),
        })
        if (!r.ok) throw new Error(`token exchange ${r.status}`)
        const tokens = toTokens(await r.json())
        page('Signed in', 'You can close this window and return to the app.')
        resolve(tokens)
      } catch (e) {
        page('Sign-in failed', String((e as Error).message))
        reject(e)
      } finally {
        setTimeout(() => server.close(), 500)
        pending = null
      }
    })
    server.on('error', (e: NodeJS.ErrnoException) =>
      reject(
        e.code === 'EADDRINUSE'
          ? new Error('Port 1455 is in use (ChatMock or Codex CLI may be running). Close it and try again.')
          : e,
      ),
    )
    server.listen(PORT, '127.0.0.1', () => {
      pending = server
      void shell.openExternal(url)
    })
    setTimeout(() => {
      if (pending === server) {
        server.close()
        pending = null
        reject(new Error('Sign-in timed out'))
      }
    }, 10 * 60_000)
  })
}

export async function refresh(t: Tokens): Promise<Tokens> {
  const r = await fetch(`${ISSUER}/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: t.refreshToken,
      client_id: CLIENT_ID,
    }),
  })
  if (!r.ok) throw new Error(`refresh failed ${r.status}`)
  return toTokens(await r.json(), t)
}

export function isExpiring(t: Tokens): boolean {
  const exp = claims(t.accessToken).exp
  return typeof exp === 'number' ? exp * 1000 - Date.now() < 120_000 : Date.now() - t.lastRefresh > 50 * 60_000
}
