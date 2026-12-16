import http = require('node:http')
const { createHash, randomBytes, timingSafeEqual } = require('node:crypto')

export interface DeepAIAccount {
  apiKey: string
  username: string
  isPro: boolean
  obtainedAt: string
}

interface AuthOptions {
  fetch?: typeof fetch
  codeVerifier?: string
  env?: NodeJS.ProcessEnv
  signal?: AbortSignal
  timeoutMs?: number
}

export interface SignInSession {
  ready: Promise<string>
  wait(): Promise<DeepAIAccount>
  cancel(): void
}

const ORIGIN = 'https://api.deepai.org'
const MODEL_BASE = '/deepai_code'
const PATH_SIGN_IN = '/desktop_auth/'
const PATH_EXCHANGE = '/desktop_auth/exchange/'
const LOGIN_TTL_MS = 10 * 60 * 1000
const DEEPAI_SECRET_KEY = 'pluginDeep.deepai.account'

function upstreamOrigin(env: NodeJS.ProcessEnv = process.env): string {
  const override = (env.DEEPAI_API_ORIGIN || '').trim().replace(/\/+$/, '')
  if (override) {
    try {
      const parsed = new URL(override)
      if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.host) return override
    } catch { /* repli sur la production */ }
  }
  return ORIGIN
}

function modelUrl(path: string, env: NodeJS.ProcessEnv = process.env): string {
  return upstreamOrigin(env) + MODEL_BASE + path
}

function safeEqual(a: unknown, b: unknown): boolean {
  const left = Buffer.from(String(a))
  const right = Buffer.from(String(b))
  return left.length === right.length && timingSafeEqual(left, right)
}

function parseAccount(raw: string | undefined): DeepAIAccount | undefined {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (typeof parsed?.apiKey !== 'string' || !parsed.apiKey.trim()) return undefined
    return {
      apiKey: parsed.apiKey.trim(),
      username: typeof parsed.username === 'string' ? parsed.username : '',
      isPro: parsed.isPro === true,
      obtainedAt: typeof parsed.obtainedAt === 'string' ? parsed.obtainedAt : ''
    }
  } catch {
    return undefined
  }
}

function codeChallenge(verifier: string): string {
  return createHash('sha256').update(verifier, 'ascii').digest('base64url')
}

async function exchangeCode(code: string, options: AuthOptions = {}): Promise<DeepAIAccount> {
  const fetchImpl = options.fetch || fetch
  const verifier = typeof options.codeVerifier === 'string' && options.codeVerifier ? options.codeVerifier : undefined
  const body = verifier ? { code, code_verifier: verifier } : { code }
  const response = await fetchImpl(modelUrl(PATH_EXCHANGE, options.env), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'node',
      Accept: '*/*',
      'Accept-Language': '*',
      'Sec-Fetch-Mode': 'cors'
    },
    body: JSON.stringify(body),
    redirect: 'error',
    signal: options.signal
  })
  const text = await response.text().catch(() => '')
  if (!response.ok) {
    throw new Error(`Échange du code DeepAI refusé (HTTP ${response.status})${text ? ' : ' + text.slice(0, 300) : ''}`)
  }
  let payload
  try {
    payload = JSON.parse(text) as Record<string, unknown>
  } catch {
    throw new Error('Réponse imprévue lors de la connexion DeepAI.')
  }
  const apiKey = typeof payload.api_key === 'string' ? payload.api_key :
    typeof payload.key === 'string' ? payload.key : ''
  if (!apiKey.trim()) throw new Error('Connexion DeepAI réussie mais aucune clé reçue.')
  return {
    apiKey: apiKey.trim(),
    username: typeof payload.username === 'string' ? payload.username : '',
    isPro: payload.is_pro === true,
    obtainedAt: new Date().toISOString()
  }
}

function startDeepAISignIn(options: AuthOptions = {}): SignInSession {
  const state = randomBytes(32).toString('hex')
  const verifier = randomBytes(32).toString('base64url')
  const challenge = codeChallenge(verifier)
  const timeoutMs = options.timeoutMs ?? LOGIN_TTL_MS
  let server: http.Server | undefined
  let finished = false
  let timer: NodeJS.Timeout | undefined
  let settle: (account: DeepAIAccount) => void = () => {}
  let fail: (error: Error) => void = () => {}
  const done = new Promise<DeepAIAccount>((resolve, reject) => { settle = resolve; fail = reject })
  done.catch(() => {})

  const finish = (action: () => void): void => {
    if (finished) return
    finished = true
    clearTimeout(timer)
    try { server?.close() } catch { /* déjà fermé */ }
    action()
  }

  const ready = new Promise<string>((resolve, reject) => {
    const callbackServer = http.createServer((request, response) => {
      let url
      try {
        url = new URL(request.url || '/', 'http://127.0.0.1')
      } catch {
        response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Callback invalide.')
        return
      }
      if (url.pathname !== '/auth-callback') {
        response.writeHead(404).end('Not found')
        return
      }
      const code = url.searchParams.get('code') || ''
      const callbackState = url.searchParams.get('state') || ''
      if (request.method !== 'GET' || !code || code.length > 4096 || !safeEqual(callbackState, state)) {
        response.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Callback de connexion invalide.')
        return
      }
      exchangeCode(code, { ...options, codeVerifier: verifier })
        .then(account => {
          response
            .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
            .end('<!doctype html><meta charset="utf-8"><title>PluginDeep</title><body style="font-family:system-ui;text-align:center;padding:48px 16px"><h2>PluginDeep connecté à DeepAI</h2><p>Vous pouvez fermer cette page et revenir dans VS Code.</p></body>')
          finish(() => settle(account))
        })
        .catch(error => {
          response
            .writeHead(502, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
            .end('<!doctype html><meta charset="utf-8"><title>PluginDeep</title><body style="font-family:system-ui;text-align:center;padding:48px 16px"><h2>Connexion DeepAI refusée</h2><p>Revenez dans VS Code et réessayez.</p></body>')
          finish(() => fail(error instanceof Error ? error : new Error(String(error))))
        })
    })
    server = callbackServer
    callbackServer.on('error', reject)
    callbackServer.listen(0, '127.0.0.1', () => {
      const address = callbackServer.address()
      if (address && typeof address === 'object') {
        const params = new URLSearchParams({
          state, port: String(address.port),
          code_challenge: challenge, code_challenge_method: 'S256'
        })
        resolve(`${modelUrl(PATH_SIGN_IN, options.env)}?${params}`)
      } else reject(new Error('Port de retour DeepAI indisponible.'))
    })
  })
  ready.catch(() => {})

  timer = setTimeout(() => {
    finish(() => fail(new Error(`Délai de connexion DeepAI dépassé (${Math.round(timeoutMs / 60000)} min). Réessayez.`)))
  }, timeoutMs)
  timer.unref?.()

  return {
    ready,
    wait: () => done,
    cancel: () => finish(() => fail(Object.assign(
      new Error('Connexion DeepAI annulée.'), { code: 'DEEPAI_AUTH_CANCELLED' })))
  }
}

export {
  DEEPAI_SECRET_KEY,
  LOGIN_TTL_MS,
  PATH_EXCHANGE,
  PATH_SIGN_IN,
  codeChallenge,
  exchangeCode,
  modelUrl,
  parseAccount,
  startDeepAISignIn,
  upstreamOrigin
}
