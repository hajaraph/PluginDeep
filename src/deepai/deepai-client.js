const { execFile } = require('node:child_process')
const { createHash, randomBytes } = require('node:crypto')
const { readFile } = require('node:fs/promises')
const { promisify } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')
const { modelUrl } = require('./deepai-auth.js')

const execFileAsync = promisify(execFile)

// Lane de facturation alignée sur le Desktop 0.3.59 (X-DeepAI-Code-Theos: 10).
// Les lanes plus anciennes finissent par être refusées en 426 ; probeLane essaie
// les lanes supérieures (8→14) puis redescend si besoin.
const LANE_VERSION = '10'
const APP_VERSION = '0.3.52'
const CHECK_IN_MIN_INTERVAL_MS = 30000
const CHECK_IN_REFUSED_LOCK_MS = 6 * 60 * 60 * 1000
const LANE_PROBE_COOLDOWN_MS = 60000

const REASONING_EFFORTS = [
  { id: 'off', label: 'Off' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'low', label: 'Low' },
  { id: 'medium', label: 'Medium' },
  { id: 'high', label: 'High' },
  { id: 'xhigh', label: 'Extra High' },
  { id: 'max', label: 'Max' }
]

// Le catalogue /models ne fournit aucun niveau de raisonnement : on ne peut pas
// dépendre d'une liste d'ids exacts, qui périme dès qu'un modèle est renommé
// (« GPT 6.3 Astra », « Qwen … »). Chaque famille a donc un profil de capacités
// appliqué par préfixe ; un id inconnu garde l'échelle implicite
// off/minimal/low/medium/high (jamais xhigh/max sans profil explicite).
const ALWAYS_THINKS = { off: null, minimal: null }
const LOW_OR_HIGH = { ...ALWAYS_THINKS, medium: null }
const NO_OFF = { off: null }
const QWEN = { ...ALWAYS_THINKS, medium: null, high: 'xhigh' }
const ON_OR_OFF = { off: 'none', minimal: null, low: null, medium: null }
const FROM_LOW = { off: 'none', minimal: null }
// DeepSeek (harness DeepSeek côté Desktop) : efforts off/low/high/max, max → xhigh, défaut high.
const DEEPSEEK_EFFORTS = { minimal: null, medium: null, max: 'xhigh' }
const MUSE = { ...NO_OFF, max: 'max', xhigh: 'xhigh' }
// Profils par famille, du plus spécifique au plus général. L'ordre compte :
// un préfixe plus long (ex. « claude-haiku ») doit passer avant le sien (« claude- »).
const THINKING_FAMILIES = [
  { prefix: 'deepseek-', map: DEEPSEEK_EFFORTS },
  { prefix: 'glm-', map: LOW_OR_HIGH },
  { prefix: 'kimi-', map: LOW_OR_HIGH },
  { prefix: 'qwen-', map: QWEN },
  { prefix: 'mimo-', map: ON_OR_OFF },
  { prefix: 'minimax-', map: ALWAYS_THINKS },
  { prefix: 'muse-ember', map: MUSE },
  { prefix: 'muse-', map: NO_OFF },
  { prefix: 'gpt-', map: FROM_LOW },
  { prefix: 'gemini-', map: ALWAYS_THINKS },
  { prefix: 'claude-haiku', map: FROM_LOW },
  { prefix: 'claude-', map: ALWAYS_THINKS }
]
// Exception historique : Claude Fable n'accepte pas « off ».
const THINKING_EXACT = { 'claude-fable-5-2': NO_OFF }

function thinkingLevelMap(model) {
  const id = model?.id
  if (typeof id !== 'string' || !id) return {}
  if (Object.hasOwn(THINKING_EXACT, id)) return THINKING_EXACT[id]
  const lower = id.toLowerCase().replace(/^qwen(?=\d)/, 'qwen-')
  for (const family of THINKING_FAMILIES) {
    if (lower.startsWith(family.prefix)) return family.map
  }
  return {}
}

const DESKTOP_CHAT_KEYS = new Set([
  'model', 'messages', 'tools', 'tool_choice', 'parallel_tool_calls',
  'max_tokens', 'max_completion_tokens', 'temperature', 'top_p', 'stop',
  'stream', 'stream_options', 'store', 'seed', 'service_tier',
  'reasoning_effort', 'prompt_cache_key'
])

const DEFAULT_SYSTEM_PROMPT = "You are a helpful AI assistant. Answer the user's request directly."

// Les séparateurs CRLF et les caractères UTF-8 peuvent chevaucher deux paquets.
async function* sseEvents(stream) {
  const decoder = new TextDecoder()
  let buffer = ''
  let data = []
  let event = ''
  let afterCR = false
  for await (const chunk of stream) {
    let text = decoder.decode(chunk, { stream: true })
    if (!text) continue
    if (afterCR && text.startsWith('\n')) text = text.slice(1)
    afterCR = text.endsWith('\r')
    const lines = (buffer + text).split(/\r\n|\r|\n/)
    buffer = lines.pop()
    for (const line of lines) {
      if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
      else if (line.startsWith('event:')) event = line.slice(6).trim()
      else if (!line) {
        if (data.length) yield { event, data: data.join('\n') }
        event = ''
        data = []
      }
    }
  }
  buffer += decoder.decode()
  if (buffer.startsWith('data:')) data.push(buffer.slice(5).trimStart())
  if (data.length) yield { event, data: data.join('\n') }
}

class UpstreamError extends Error {
  constructor(status, code, message, body = '') {
    super(message)
    this.name = 'UpstreamError'
    this.status = status
    this.code = code
    this.body = body
    if (code === 'network_bound') {
      try {
        const payload = JSON.parse(body)
        const at = payload.error?.refresh_at ?? payload.refresh_at ?? payload.refreshAt
        const date = new Date(typeof at === 'number' && at < 1e12 ? at * 1000 : at)
        if (at && Number.isFinite(date.getTime())) this.refreshAt = date
      } catch { /* date facultative */ }
    }
  }

  get laneUnsupported() { return this.status === 426 || this.code === 'lane_version_unsupported' }
  get checkInRefused() { return this.code === 'check_in_refused' }
  get bodyRejected() {
    if (this.status !== 400) return false
    const text = this.body.toLowerCase()
    return text.includes('not one deepai code sends') || text.includes('cannot be accepted')
  }
}

function errorCodeOf(body) {
  try {
    const parsed = JSON.parse(body)
    const code = parsed?.error?.code ?? parsed?.code
    return typeof code === 'string' ? code : ''
  } catch { return '' }
}

function errorMessageOf(body) {
  try {
    const parsed = JSON.parse(body)
    if (typeof parsed?.error?.message === 'string') return parsed.error.message
    if (typeof parsed?.message === 'string') return parsed.message
  } catch { /* pas du JSON */ }
  return body.trim().slice(0, 200)
}

function laneCandidates(compiled = LANE_VERSION) {
  const base = Number.parseInt(compiled, 10)
  if (!Number.isFinite(base)) return [compiled]
  const out = []
  for (let lane = base; lane <= base + 6; lane += 1) out.push(String(lane))
  for (let lane = base - 1; lane >= 2; lane -= 1) out.push(String(lane))
  return out
}

function endpointFor(model) {
  return model?.api === 'openai-responses' ? 'responses' : 'chat'
}

function effortsForModel(model) {
  if (!model?.reasoning) return []
  const map = thinkingLevelMap(model)
  return REASONING_EFFORTS.filter(effort => {
    if (map[effort.id] === null || endpointFor(model) === 'responses' && effort.id === 'off') return false
    return effort.id !== 'xhigh' && effort.id !== 'max' || map[effort.id] !== undefined
  }).map(effort => ({ ...effort }))
}

function defaultEffort(model) {
  const efforts = effortsForModel(model)
  const preferred = model?.id?.startsWith('deepseek-v4.1-flash') ? 'high' : 'medium'
  return efforts.some(effort => effort.id === preferred) ? preferred :
    efforts.find(effort => effort.id !== 'off')?.id || efforts[0]?.id
}

function upstreamEffort(model, effort) {
  const mapped = thinkingLevelMap(model)[effort]
  return typeof mapped === 'string' ? mapped : effort === 'off' ? 'none' : effort
}

function isFreeModel(model) {
  if (model?.theosPerRequest !== undefined) {
    const value = Number.parseFloat(model.theosPerRequest)
    if (Number.isFinite(value)) return value === 0
  }
  return model?.premier !== true
}

function normalizeModel(raw) {
  if (!raw || typeof raw !== 'object') return undefined
  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!id) return undefined
  return {
    id,
    name: typeof raw.name === 'string' && raw.name ? raw.name : id,
    reasoning: raw.reasoning === true,
    input: Array.isArray(raw.input) ? raw.input.filter(value => typeof value === 'string') : [],
    contextWindow: Number.isSafeInteger(raw.contextWindow) && raw.contextWindow > 0 ? raw.contextWindow : 131072,
    maxTokens: Number.isSafeInteger(raw.maxTokens) && raw.maxTokens > 0 ? raw.maxTokens : 32768,
    premier: raw.premier === true,
    ...(raw.harness === 'deepseek' ? { harness: 'deepseek' } : {}),
    api: typeof raw.api === 'string' ? raw.api : undefined,
    theosPerRequest: typeof raw.theosPerRequest === 'string' ? raw.theosPerRequest : undefined,
    theosPerSecond: raw.theosPerSecond && typeof raw.theosPerSecond === 'object' && !Array.isArray(raw.theosPerSecond) ?
      Object.fromEntries(Object.entries(raw.theosPerSecond).filter(([, value]) => typeof value === 'string')) : undefined
  }
}

const PLACEHOLDER_UUIDS = new Set([
  '00000000-0000-0000-0000-000000000000',
  'ffffffff-ffff-ffff-ffff-ffffffffffff',
  '03000200-0400-0500-0006-000700080009'
])

function machineFingerprint(raw) {
  const value = String(raw || '').trim().toLowerCase()
  return value ? createHash('sha256').update(value, 'utf8').digest('hex') : ''
}

async function windowsRawUuid() {
  try {
    const { stdout } = await execFileAsync('powershell', [
      '-NoProfile', '-NonInteractive', '-Command',
      '(Get-CimInstance Win32_ComputerSystemProduct).UUID'
    ], { timeout: 8000, windowsHide: true })
    const uuid = stdout.trim()
    if (uuid && !PLACEHOLDER_UUIDS.has(uuid.toLowerCase())) return uuid
  } catch { /* repli registre */ }
  try {
    const { stdout } = await execFileAsync('reg', [
      'query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'
    ], { timeout: 8000, windowsHide: true })
    return /MachineGuid\s+REG_SZ\s+(\S+)/i.exec(stdout)?.[1]?.trim() || ''
  } catch { return '' }
}

async function detectMachineFingerprint(env = process.env) {
  const override = (env.DEEPAI_MACHINE_ID || '').trim()
  if (override) return machineFingerprint(override)
  let raw = ''
  if (process.platform === 'win32') raw = await windowsRawUuid()
  else if (process.platform === 'darwin') {
    try {
      const { stdout } = await execFileAsync('ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'], { timeout: 8000 })
      raw = /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(stdout)?.[1] || ''
    } catch { raw = '' }
  } else {
    for (const path of ['/sys/class/dmi/id/product_uuid', '/etc/machine-id']) {
      try {
        raw = (await readFile(path, 'utf8')).trim()
        if (raw && !PLACEHOLDER_UUIDS.has(raw.toLowerCase())) break
        raw = ''
      } catch { raw = '' }
    }
  }
  return machineFingerprint(raw)
}

function isValidCheckIn(value) {
  return Boolean(value) && Number.isFinite(value.seconds) && value.seconds > 0 &&
    /^[0-9a-f]{32}$/.test(value.nonce || '')
}

function imagesSupported(model) {
  return Array.isArray(model?.input) && model.input.includes('image')
}

// data URL complète si fournie, sinon base64 + mimeType (format des sessions pi).
function dataUrlFor(image) {
  const data = typeof image?.data === 'string' ? image.data : ''
  const mimeType = typeof image?.mimeType === 'string' ? image.mimeType : 'image/png'
  if (!data) return ''
  return data.startsWith('data:') ? data : `data:${mimeType};base64,${data}`
}

// Chat Completions et Responses portent les mêmes pièces : texte + images en data URL.
// Les images ne partent que pour les modèles qui déclarent « image » dans input.
function wireContent(message, supportsImages) {
  const text = typeof message.content === 'string' ? message.content : String(message.content ?? '')
  const images = supportsImages && Array.isArray(message.images) ? message.images : []
  if (!images.length) return text
  return [
    ...images.map(image => ({ type: 'image_url', image_url: { url: dataUrlFor(image) } })),
    ...(text ? [{ type: 'text', text }] : [])
  ]
}

function responsesContent(message, supportsImages) {
  const text = typeof message.content === 'string' ? message.content : String(message.content ?? '')
  const images = supportsImages && Array.isArray(message.images) ? message.images : []
  if (!images.length) return text
  return [
    ...images.map(image => ({ type: 'input_image', detail: 'auto', image_url: dataUrlFor(image) })),
    ...(text ? [{ type: 'input_text', text }] : [])
  ]
}

class DeepAIClient {
  #checkIns = new Map()
  #laneCheckedAt = 0

  constructor(options = {}) {
    this.fetchImpl = options.fetch || fetch
    this.env = options.env || process.env
    this.lane = options.lane || LANE_VERSION
    this.maxRetries = options.maxRetries || 0
    this.baseDelayMs = options.baseDelayMs || 1000
    this.apiKey = ''
    this.machine = options.machine || ''
    this.instance = randomBytes(16).toString('hex')
    this.startedAt = Date.now()
  }

  setApiKey(key) { this.apiKey = String(key || '').trim() }
  setMachine(fingerprint) { this.machine = String(fingerprint || '').trim() }

  #state(key = this.apiKey) {
    let state = this.#checkIns.get(key)
    if (!state) {
      state = { challenge: undefined, notedAt: 0, attemptedAt: 0, ackedNonce: '', refusedUntil: 0, lastRelay: 0 }
      this.#checkIns.set(key, state)
    }
    return state
  }

  #headers(extra = {}) {
    const headers = {
      'User-Agent': 'node',
      Accept: '*/*',
      'Accept-Language': '*',
      'Sec-Fetch-Mode': 'cors',
      'Content-Type': 'application/json',
      'X-DeepAI-Code-Theos': this.lane,
      'X-DeepAI-Code-Instance': this.instance,
      ...extra
    }
    if (this.machine) headers['X-DeepAI-Code-Machine'] = this.machine
    if (this.apiKey) headers['Api-Key'] = this.apiKey
    return headers
  }

  async #toError(response, operation) {
    const body = await response.text().catch(() => '')
    const error = new UpstreamError(
      response.status, errorCodeOf(body),
      `${operation} refusé (HTTP ${response.status})${errorMessageOf(body) ? ' : ' + errorMessageOf(body) : ''}`,
      body)
    const retryAfter = response.headers?.get('retry-after')
    if (retryAfter) {
      const ms = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()
      if (Number.isFinite(ms) && ms >= 0) error.retryAfterMs = ms
    }
    return error
  }

  async #fetchModelsOnce(signal) {
    const response = await this.fetchImpl(modelUrl('/models', this.env), {
      method: 'GET', headers: this.#headers(), redirect: 'manual', signal
    })
    if (!response.ok) throw await this.#toError(response, 'Liste des modèles DeepAI')
    const payload = await response.json().catch(() => ({}))
    const list = Array.isArray(payload.data) ? payload.data :
      Array.isArray(payload.models) ? payload.models : []
    return list.map(normalizeModel).filter(Boolean)
  }

  async probeLane(signal) {
    const previous = this.lane
    for (const lane of laneCandidates()) {
      this.lane = lane
      try {
        const response = await this.fetchImpl(modelUrl('/models', this.env), {
          method: 'GET', headers: this.#headers(), redirect: 'manual', signal
        })
        if (response.ok || response.status === 401) return lane
        if (response.status !== 426) { this.lane = previous; return previous }
      } catch { this.lane = previous; return previous }
    }
    this.lane = previous
    return previous
  }

  async #revalidateLane(signal) {
    const now = Date.now()
    if (this.#laneCheckedAt > 0 && now - this.#laneCheckedAt < LANE_PROBE_COOLDOWN_MS) return this.lane
    this.#laneCheckedAt = now
    return this.probeLane(signal)
  }

  async listModels(signal) {
    try {
      return await this.#fetchModelsOnce(signal)
    } catch (error) {
      if (!error.laneUnsupported) throw error
      const before = this.lane
      await this.probeLane(signal).catch(() => before)
      if (this.lane === before) throw error
      return this.#fetchModelsOnce(signal)
    }
  }

  #captureChallenge(key, body) {
    let raw
    try { raw = JSON.parse(body)?.check_in } catch { return }
    const candidate = {
      nonce: typeof raw?.nonce === 'string' ? raw.nonce.trim() : '',
      seconds: typeof raw?.seconds === 'number' ? raw.seconds : 0
    }
    if (!isValidCheckIn(candidate)) return
    const state = this.#state(key)
    state.challenge = candidate
    state.notedAt = Date.now()
  }

  async theos(signal) {
    const key = this.apiKey
    const state = this.#state(key)
    const headers = this.#headers()
    const challenge = state.challenge
    const ttl = challenge && challenge.seconds > 0 ? challenge.seconds : 600
    if (challenge?.nonce) headers['X-DeepAI-Code-Check-In'] = challenge.nonce
    const relayed = state.lastRelay > 0 && Date.now() - state.lastRelay < ttl * 1000
    const up = Math.max(0, Math.floor((Date.now() - this.startedAt) / 1000))
    headers['X-DeepAI-Code-Beacon'] = `v=${APP_VERSION};up=${up};pi=${relayed ? 1 : 0}`
    const sentNonce = headers['X-DeepAI-Code-Check-In'] || ''

    const response = await this.fetchImpl(modelUrl('/theos', this.env), {
      method: 'GET', headers, redirect: 'manual', signal
    })
    const body = await response.text().catch(() => '')
    if (sentNonce) state.ackedNonce = sentNonce
    state.attemptedAt = Date.now()
    this.#captureChallenge(key, body)
    if (!response.ok) {
      const error = new UpstreamError(
        response.status, errorCodeOf(body),
        `Check-in DeepAI refusé (HTTP ${response.status})${errorMessageOf(body) ? ' : ' + errorMessageOf(body) : ''}`,
        body)
      if (error.checkInRefused) state.refusedUntil = Date.now() + CHECK_IN_REFUSED_LOCK_MS
      throw error
    }
    try { return JSON.parse(body) } catch { return {} }
  }

  async ensureCheckIn(signal) {
    if (!this.apiKey) return
    const state = this.#state()
    const now = Date.now()
    if (state.refusedUntil > 0 && now < state.refusedUntil) return
    const challenge = state.challenge
    const hasChallenge = isValidCheckIn(challenge)
    const needAck = hasChallenge && challenge.nonce !== state.ackedNonce
    if (hasChallenge && !needAck && now - state.notedAt < (challenge.seconds * 1000) / 2) return
    if (state.attemptedAt > 0 && now - state.attemptedAt < CHECK_IN_MIN_INTERVAL_MS) return
    try { await this.theos(signal) } catch { /* le check-in ne bloque pas l’inférence */ }
  }

  #chatBody(options) {
    const supportsImages = imagesSupported(options.model)
    const messages = (options.messages || []).map(message => {
      const out = {
        role: message.role || 'user',
        content: wireContent(message, supportsImages)
      }
      if (message.role === 'assistant') {
        if (Array.isArray(message.tool_calls) && message.tool_calls.length) out.tool_calls = message.tool_calls
        if (typeof message.reasoning_content === 'string' && message.reasoning_content) {
          out.reasoning_content = message.reasoning_content
        }
      }
      if (message.role === 'tool' && message.tool_call_id) out.tool_call_id = message.tool_call_id
      return out
    })
    if (!messages.some(message => message.role === 'system' || message.role === 'developer')) {
      messages.unshift({ role: 'system', content: options.system || DEFAULT_SYSTEM_PROMPT })
    }
    const body = {
      model: options.modelId,
      messages,
      stream: true,
      stream_options: { include_usage: true },
      store: false
    }
    if (options.effort) body.reasoning_effort = upstreamEffort(options.model, options.effort)
    if (options.tools?.length) {
      body.tools = options.tools
      body.tool_choice = 'auto'
    }
    return body
  }

  #responsesBody(options) {
    const supportsImages = imagesSupported(options.model)
    const instructions = (options.messages || [])
      .filter(message => message.role === 'system')
      .map(message => message.content).filter(Boolean).join('\n\n') || options.system || DEFAULT_SYSTEM_PROMPT
    const input = (options.messages || []).flatMap(message => {
      if (message.role === 'system') return []
      if (message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length) {
        const items = []
        if (message.content) items.push({ role: 'assistant', content: message.content })
        for (const call of message.tool_calls) {
          items.push({
            type: 'function_call', call_id: call.id,
            name: call.function?.name || '', arguments: call.function?.arguments || '{}'
          })
        }
        return items
      }
      if (message.role === 'tool') {
        return [{
          type: 'function_call_output', call_id: message.tool_call_id,
          output: typeof message.content === 'string' ? message.content : String(message.content ?? '')
        }]
      }
      const content = responsesContent(message, supportsImages)
      return [{ role: message.role || 'user', content }]
    })
    const body = { model: options.modelId, instructions, input, stream: true }
    const effort = options.effort && options.effort !== 'off' && options.effort !== 'none' ?
      upstreamEffort(options.model, options.effort) : undefined
    if (effort) body.reasoning = { effort }
    if (options.tools?.length) {
      body.tools = options.tools.map(tool => ({
        type: 'function', name: tool.function.name,
        description: tool.function.description, parameters: tool.function.parameters
      }))
      body.tool_choice = 'auto'
    }
    return body
  }

  #chatFallback(body) {
    const strict = {}
    for (const [key, value] of Object.entries(body)) {
      if (DESKTOP_CHAT_KEYS.has(key)) strict[key] = value
    }
    const messages = Array.isArray(strict.messages) ? strict.messages : []
    if (!messages.some(message => message.role === 'system' || message.role === 'developer')) {
      strict.messages = [{ role: 'system', content: DEFAULT_SYSTEM_PROMPT }, ...messages]
    }
    return strict
  }

  async #post(modelEntry, body, signal) {
    if (this.apiKey) this.#state().lastRelay = Date.now()
    const path = endpointFor(modelEntry) === 'responses' ? '/responses' : '/chat/completions'
    return this.fetchImpl(modelUrl(path, this.env), {
      method: 'POST', headers: this.#headers(), body: JSON.stringify(body), redirect: 'manual', signal
    })
  }

  async #readSse(response, endpoint, handlers) {
    const streamedArgs = new Set()
    for await (const { event, data } of sseEvents(response.body)) {
      if (data.trim() === '[DONE]') return true
      if (!data.trim()) continue
      let frame
      try { frame = JSON.parse(data) } catch {
        throw new UpstreamError(200, 'invalid_stream', 'Événement DeepAI illisible.')
      }
      const type = frame?.type || event
      if (frame?.error || type === 'error' || type === 'response.failed') {
        const error = frame?.error || frame?.response?.error || frame
        throw new UpstreamError(200, error?.code || 'stream_error', error?.message || 'Erreur dans le flux DeepAI.', data)
      }
      if (!frame || typeof frame !== 'object') continue
      if (endpoint === 'responses') {
        if (type === 'response.output_text.delta' && typeof frame.delta === 'string') {
          handlers.onText?.(frame.delta)
        } else if (type === 'response.reasoning_summary_text.delta' && typeof frame.delta === 'string') {
          handlers.onReasoning?.(frame.delta)
        } else if (type === 'response.output_item.added' && frame.item?.type === 'function_call') {
          handlers.onToolCall?.({
            index: frame.output_index || 0,
            id: frame.item.call_id || frame.item.id || '',
            name: frame.item.name || '', args: ''
          })
        } else if (type === 'response.function_call_arguments.delta' && typeof frame.delta === 'string') {
          streamedArgs.add(frame.output_index || 0)
          handlers.onToolCall?.({ index: frame.output_index || 0, id: '', name: '', args: frame.delta })
        } else if (type === 'response.function_call_arguments.done' && typeof frame.arguments === 'string') {
          const index = frame.output_index || 0
          streamedArgs.add(index)
          handlers.onToolCall?.({ index, id: '', name: frame.name || '', args: frame.arguments, complete: true })
        } else if (type === 'response.output_item.done' && frame.item?.type === 'function_call') {
          handlers.onToolCall?.({
            index: frame.output_index || 0,
            id: frame.item.call_id || frame.item.id || '', name: frame.item.name || '',
            args: streamedArgs.has(frame.output_index || 0) ? '' : frame.item.arguments || ''
          })
        } else if (type === 'response.completed' || type === 'response.incomplete') {
          handlers.onUsage?.(frame.response?.usage)
          const reason = frame.response?.incomplete_details?.reason
          handlers.onFinish?.(type === 'response.completed' ? 'stop' : reason === 'content_filter' ? reason : 'length')
        }
        continue
      }
      const choice = frame.choices?.[0]
      const delta = choice?.delta || {}
      const reasoning = delta.reasoning_content || delta.reasoning
      if (typeof reasoning === 'string' && reasoning) handlers.onReasoning?.(reasoning)
      if (typeof delta.content === 'string' && delta.content) handlers.onText?.(delta.content)
      for (const tool of delta.tool_calls || []) {
        handlers.onToolCall?.({
          index: tool.index || 0,
          id: tool.id || '',
          name: tool.function?.name || '',
          args: tool.function?.arguments || ''
        })
      }
      if (choice?.finish_reason) handlers.onFinish?.(choice.finish_reason)
      if (frame.usage) handlers.onUsage?.(frame.usage)
    }
    return false
  }

  async chat(options) {
    const modelEntry = options.model && typeof options.model === 'object' ? options.model : undefined
    const modelId = modelEntry?.id || options.model || options.modelId
    if (!modelId) throw new Error('Modèle DeepAI manquant.')
    await this.ensureCheckIn(options.signal).catch(() => {})
    const endpoint = endpointFor(modelEntry)
    const body = endpoint === 'responses' ? this.#responsesBody({ ...options, modelId }) :
      this.#chatBody({ ...options, modelId })
    if (body.tools) body.parallel_tool_calls = true
    if (Number.isSafeInteger(options.maxTokens) && options.maxTokens > 0) {
      body[endpoint === 'responses' ? 'max_output_tokens' : 'max_completion_tokens'] = options.maxTokens
    }
    if (Number.isFinite(options.temperature)) body.temperature = options.temperature

    let text = ''
    let reasoning = ''
    let usage
    let finish = ''
    const toolCalls = new Map()
    let streamed = false
    const handlers = {
      onText: delta => { streamed = true; text += delta; options.onText?.(delta) },
      onReasoning: delta => { streamed = true; reasoning += delta; options.onReasoning?.(delta) },
      onToolCall: tool => {
        streamed = true
        let slot = toolCalls.get(tool.index)
        if (!slot) { slot = { id: '', name: '', arguments: '' }; toolCalls.set(tool.index, slot) }
        if (tool.id) slot.id = tool.id
        if (tool.name) slot.name = tool.name
        slot.arguments = tool.complete ? tool.args : slot.arguments + tool.args
        options.onToolCall?.(tool)
      },
      onFinish: value => { finish = value },
      onUsage: value => { usage = value; options.onUsage?.(value) }
    }

    const attempt = async requestBody => {
      const response = await this.#post(modelEntry, requestBody, options.signal)
      if (!response.ok) throw await this.#toError(response, 'Requête DeepAI')
      if (!response.body) throw new Error('Réponse DeepAI vide.')
      const done = await this.#readSse(response, endpoint, handlers)
      if (!done && !finish && streamed) throw new UpstreamError(200, 'invalid_stream', 'Flux DeepAI interrompu.')
    }

    const retryable = error => !streamed && !options.signal?.aborted && (
      (error?.status === 409 && error.code === 'session_busy') ||
      (error?.status === 429 && error.code !== 'network_bound') || (error?.status >= 500 && error?.status < 600) ||
      error?.name === 'TypeError' || error?.code === 'ECONNRESET' || error?.code === 'ETIMEDOUT'
    )
    let retries = 0
    for (;;) {
      try {
        await attempt(body)
        break
      } catch (error) {
        if (streamed || options.signal?.aborted) throw error
        if (error.bodyRejected && endpoint === 'chat') {
          text = ''; reasoning = ''; toolCalls.clear(); streamed = false
          await attempt(this.#chatFallback(body))
          break
        }
        if (error.laneUnsupported) {
          const before = this.lane
          await this.#revalidateLane(options.signal).catch(() => before)
          if (this.lane === before) throw error
          text = ''; reasoning = ''; toolCalls.clear(); streamed = false
          await attempt(body)
          break
        }
        if (!retryable(error) || retries >= (this.maxRetries || 0)) throw error
        retries++
        text = ''; reasoning = ''; toolCalls.clear(); usage = undefined; finish = ''
        if (error.retryAfterMs > 30000) throw error
        const wait = error.retryAfterMs ?? Math.min(this.baseDelayMs * 2 ** (retries - 1), 30000)
        await delay(wait, undefined, { signal: options.signal })
      }
    }
    const calls = [...toolCalls.values()]
    if (finish === 'length' || finish === 'content_filter') {
      // Un appel tronqué ne doit jamais être exécuté, même si ses arguments semblent valides.
      return { text, reasoning, usage, finish, toolCalls: [] }
    }
    if (calls.some(call => !call.name.trim()) || (finish === 'tool_calls' && !calls.length)) {
      throw new UpstreamError(200, 'unnamed_tool_call', 'Appel d’outil sans nom.')
    }
    for (const call of calls) {
      let args
      try { args = JSON.parse(call.arguments || '{}') } catch { /* rejet ci-dessous */ }
      if (!args || typeof args !== 'object' || Array.isArray(args)) {
        throw new UpstreamError(200, 'invalid_tool_arguments', 'Arguments d’outil invalides.')
      }
    }
    if (!text.trim() && !calls.length) throw new UpstreamError(200, 'empty_response', 'Réponse DeepAI vide.')
    return { text, reasoning, usage, finish, toolCalls: calls }
  }
}

module.exports = {
  APP_VERSION,
  DeepAIClient,
  LANE_VERSION,
  REASONING_EFFORTS,
  UpstreamError,
  defaultEffort,
  detectMachineFingerprint,
  endpointFor,
  effortsForModel,
  isFreeModel,
  laneCandidates,
  machineFingerprint,
  normalizeModel
}
