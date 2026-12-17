import { execFile } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { modelUrl } from './deepai-auth.ts'
import type { ApiMessage, ChatResult, ImageAttachment, ToolDefinition, UpstreamModel, UsageRecord } from '../types.ts'

const execFileAsync = promisify(execFile)

interface DeepAIClientOptions {
  fetch?: typeof fetch
  env?: NodeJS.ProcessEnv
  lane?: string
  maxRetries?: number
  baseDelayMs?: number
  machine?: string
}

interface ChatOptions {
  model?: UpstreamModel | string
  modelId?: string
  effort?: string
  messages?: ApiMessage[]
  tools?: ToolDefinition[]
  system?: string
  maxTokens?: number
  temperature?: number
  signal?: AbortSignal
  onText?: (delta: string) => void
  onReasoning?: (delta: string) => void
  onToolCall?: (call: StreamToolCall) => void
  onUsage?: (usage: UsageRecord) => void
}

interface StreamToolCall {
  index: number
  id: string
  name: string
  args: string
  complete?: boolean
}

interface StreamHandlers {
  onText?(delta: string): void
  onReasoning?(delta: string): void
  onToolCall?(call: StreamToolCall): void
  onFinish?(value: string): void
  onUsage?(usage: UsageRecord): void
}

interface CheckIn {
  nonce: string
  seconds: number
}

interface CheckInState {
  reading?: { balance: number; change?: number; checkedAt: number; stale?: boolean }
  pending?: Promise<void>
  challenge?: CheckIn
  notedAt: number
  attemptedAt: number
  ackedNonce: string
  refusedUntil: number
  lastRelay: number
}

type RequestBody = Record<string, unknown>
type Endpoint = 'chat' | 'responses'

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

// Lane de facturation alignée sur le Desktop 0.3.59 (X-DeepAI-Code-Theos: 10).
// Les lanes plus anciennes finissent par être refusées en 426 ; probeLane essaie
// les lanes supérieures (8→14) puis redescend si besoin.
const LANE_VERSION = '10'
const APP_VERSION = '0.3.52'
export const CHECK_IN_MIN_INTERVAL_MS = 30000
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
type EffortMap = Record<string, string | null | undefined>
// Profils par famille, du plus spécifique au plus général. L'ordre compte :
// un préfixe plus long (ex. « claude-haiku ») doit passer avant le sien (« claude- »).
const THINKING_FAMILIES: Array<{ prefix: string; map: EffortMap }> = [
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
const THINKING_EXACT: Record<string, EffortMap> = { 'claude-fable-5-2': NO_OFF }

function thinkingLevelMap(model?: Pick<UpstreamModel, 'id'>): EffortMap {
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
async function* sseEvents(stream: AsyncIterable<Uint8Array>): AsyncGenerator<{ event: string; data: string }> {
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
      buffer = lines.pop() || ''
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
  status: number
  code: string
  body: string
  refreshAt?: Date
  retryAfterMs?: number

  constructor(status: number, code: string, message: string, body = '') {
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

function errorCodeOf(body: string): string {
  try {
    const parsed = JSON.parse(body)
    const code = parsed?.error?.code ?? parsed?.code
    return typeof code === 'string' ? code : ''
  } catch { return '' }
}

function errorMessageOf(body: string): string {
  try {
    const parsed = JSON.parse(body)
    if (typeof parsed?.error?.message === 'string') return parsed.error.message
    if (typeof parsed?.message === 'string') return parsed.message
  } catch { /* pas du JSON */ }
  return body.trim().slice(0, 200)
}

function laneCandidates(compiled = LANE_VERSION): string[] {
  const base = Number.parseInt(compiled, 10)
  if (!Number.isFinite(base)) return [compiled]
  const out = []
  for (let lane = base; lane <= base + 6; lane += 1) out.push(String(lane))
  for (let lane = base - 1; lane >= 2; lane -= 1) out.push(String(lane))
  return out
}

function endpointFor(model?: UpstreamModel | string): Endpoint {
  return typeof model === 'object' && model?.api === 'openai-responses' ? 'responses' : 'chat'
}

function effortsForModel(model?: UpstreamModel): Array<{ id: string; label: string }> {
  if (!model?.reasoning) return []
  const map = thinkingLevelMap(model)
  return REASONING_EFFORTS.filter(effort => {
    if (map[effort.id] === null || endpointFor(model) === 'responses' && effort.id === 'off') return false
    return effort.id !== 'xhigh' && effort.id !== 'max' || map[effort.id] !== undefined
  }).map(effort => ({ ...effort }))
}

function defaultEffort(model?: UpstreamModel): string | undefined {
  const efforts = effortsForModel(model)
  const preferred = model?.id?.startsWith('deepseek-v4.1-flash') ? 'high' : 'medium'
  return efforts.some(effort => effort.id === preferred) ? preferred :
    efforts.find(effort => effort.id !== 'off')?.id || efforts[0]?.id
}

function upstreamEffort(model: UpstreamModel | string | undefined, effort: string): string {
  const mapped = thinkingLevelMap(typeof model === 'object' ? model : undefined)[effort]
  return typeof mapped === 'string' ? mapped : effort === 'off' ? 'none' : effort
}

function isFreeModel(model?: Partial<UpstreamModel>): boolean {
  if (model?.theosPerRequest !== undefined) {
    const value = Number.parseFloat(model.theosPerRequest)
    if (Number.isFinite(value)) return value === 0
  }
  return model?.premier !== true
}

function normalizeModel(raw: unknown): UpstreamModel | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const model = raw as Record<string, unknown>
  const id = typeof model.id === 'string' ? model.id.trim() : ''
  if (!id) return undefined
  return {
    id,
    name: typeof model.name === 'string' && model.name ? model.name : id,
    reasoning: model.reasoning === true,
    input: Array.isArray(model.input) ? model.input.filter((value): value is string => typeof value === 'string').map(value => value.trim().toLowerCase()) : [],
    contextWindow: typeof model.contextWindow === 'number' && Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0 ? model.contextWindow : undefined,
    maxTokens: typeof model.maxTokens === 'number' && Number.isSafeInteger(model.maxTokens) && model.maxTokens > 0 ? model.maxTokens : 32768,
    premier: model.premier === true,
    ...(typeof model.harness === 'string' && /^(deepseek|dsh|pi)$/i.test(model.harness) ? { harness: model.harness.toLowerCase() } : {}),
    api: typeof model.api === 'string' ? model.api : undefined,
    theosPerRequest: typeof model.theosPerRequest === 'string' ? model.theosPerRequest : undefined,
    theosPerSecond: model.theosPerSecond && typeof model.theosPerSecond === 'object' && !Array.isArray(model.theosPerSecond) ?
      Object.fromEntries(Object.entries(model.theosPerSecond).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) : undefined
  }
}

const PLACEHOLDER_UUIDS = new Set([
  '00000000-0000-0000-0000-000000000000',
  'ffffffff-ffff-ffff-ffff-ffffffffffff',
  '03000200-0400-0500-0006-000700080009'
])

function machineFingerprint(raw: unknown): string {
  const value = String(raw || '').trim().toLowerCase()
  return value ? createHash('sha256').update(value, 'utf8').digest('hex') : ''
}

async function windowsRawUuid(): Promise<string> {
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

async function detectMachineFingerprint(env: NodeJS.ProcessEnv = process.env): Promise<string> {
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

function isValidCheckIn(value: unknown): value is CheckIn {
  if (!value || typeof value !== 'object') return false
  const challenge = value as Partial<CheckIn>
  return Number.isFinite(challenge.seconds) && (challenge.seconds || 0) > 0 &&
    /^[0-9a-f]{32}$/.test(challenge.nonce || '')
}

function imagesSupported(model?: UpstreamModel | string): boolean {
  return typeof model === 'object' && Array.isArray(model?.input) && model.input.includes('image')
}

// data URL complète si fournie, sinon base64 + mimeType (format des sessions pi).
function dataUrlFor(image: ImageAttachment): string {
  const data = typeof image?.data === 'string' ? image.data : ''
  const mimeType = typeof image?.mimeType === 'string' ? image.mimeType : 'image/png'
  if (!data) return ''
  return data.startsWith('data:') ? data : `data:${mimeType};base64,${data}`
}

// Chat Completions et Responses portent les mêmes pièces : texte + images en data URL.
// Les images ne partent que pour les modèles qui déclarent « image » dans input.
function wireContent(message: ApiMessage, supportsImages: boolean): string | Array<Record<string, unknown>> {
  const text = typeof message.content === 'string' ? message.content : String(message.content ?? '')
  const images = supportsImages && Array.isArray(message.images) ? message.images : []
  if (!images.length) return text
  return [
    ...images.map(image => ({ type: 'image_url', image_url: { url: dataUrlFor(image) } })),
    ...(text ? [{ type: 'text', text }] : [])
  ]
}

function responsesContent(message: ApiMessage, supportsImages: boolean): string | Array<Record<string, unknown>> {
  const text = typeof message.content === 'string' ? message.content : String(message.content ?? '')
  const images = supportsImages && Array.isArray(message.images) ? message.images : []
  if (!images.length) return text
  return [
    ...images.map(image => ({ type: 'input_image', detail: 'auto', image_url: dataUrlFor(image) })),
    ...(text ? [{ type: 'input_text', text }] : [])
  ]
}

class DeepAIClient {
  #checkIns = new Map<string, CheckInState>()
  #laneCheckedAt = 0

  private readonly fetchImpl: typeof fetch
  private readonly env: NodeJS.ProcessEnv
  lane: string
  readonly maxRetries: number
  readonly baseDelayMs: number
  apiKey: string
  machine: string
  private readonly instance: string
  private readonly startedAt: number

  constructor(options: DeepAIClientOptions = {}) {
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

  setApiKey(key: string): void { this.apiKey = String(key || '').trim() }
  setMachine(fingerprint: string): void { this.machine = String(fingerprint || '').trim() }

  #state(key = this.apiKey): CheckInState {
    let state = this.#checkIns.get(key)
    if (!state) {
      state = { notedAt: 0, attemptedAt: 0, ackedNonce: '', refusedUntil: 0, lastRelay: 0 }
      this.#checkIns.set(key, state)
    }
    return state
  }

  #headers(extra: Record<string, string> = {}): Record<string, string> {
    const headers: Record<string, string> = {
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

  async #toError(response: Response, operation: string): Promise<UpstreamError> {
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

  async #fetchModelsOnce(signal?: AbortSignal): Promise<UpstreamModel[]> {
    const response = await this.fetchImpl(modelUrl('/models', this.env), {
      method: 'GET', headers: this.#headers(), redirect: 'manual', signal
    })
    if (!response.ok) throw await this.#toError(response, 'Liste des modèles DeepAI')
    const payload = await response.json().catch(() => ({})) as Record<string, unknown>
    const list = Array.isArray(payload.data) ? payload.data :
      Array.isArray(payload.models) ? payload.models : []
    return list.map(normalizeModel).filter((model): model is UpstreamModel => Boolean(model))
  }

  async probeLane(signal?: AbortSignal): Promise<string> {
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

  async #revalidateLane(signal?: AbortSignal): Promise<string> {
    const now = Date.now()
    if (this.#laneCheckedAt > 0 && now - this.#laneCheckedAt < LANE_PROBE_COOLDOWN_MS) return this.lane
    this.#laneCheckedAt = now
    return this.probeLane(signal)
  }

  async listModels(signal?: AbortSignal): Promise<UpstreamModel[]> {
    try {
      return await this.#fetchModelsOnce(signal)
    } catch (error) {
      if (!(error instanceof UpstreamError) || !error.laneUnsupported) throw error
      const before = this.lane
      await this.probeLane(signal).catch(() => before)
      if (this.lane === before) throw error
      return this.#fetchModelsOnce(signal)
    }
  }

  #captureChallenge(key: string, body: string): void {
    let raw: unknown
    try {
      const parsed: unknown = JSON.parse(body)
      raw = isRecord(parsed) ? parsed.check_in : undefined
    } catch { return }
    if (!isRecord(raw)) return
    const candidate = {
      nonce: typeof raw.nonce === 'string' ? raw.nonce.trim() : '',
      seconds: typeof raw.seconds === 'number' ? raw.seconds : 0
    }
    if (!isValidCheckIn(candidate)) return
    const state = this.#state(key)
    state.challenge = candidate
    state.notedAt = Date.now()
  }

  async theos(signal?: AbortSignal): Promise<Record<string, unknown>> {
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
    try {
      const result: unknown = JSON.parse(body)
      return result && typeof result === 'object' && !Array.isArray(result) ? result as Record<string, unknown> : {}
    } catch { return {} }
  }

  get theosReading() {
    return this.#checkIns.get(this.apiKey)?.reading
  }

  async ensureCheckIn(signal?: AbortSignal, refreshBalance = false): Promise<void> {
    if (!this.apiKey) return
    const state = this.#state()
    if (state.pending) return state.pending
    const now = Date.now()
    if (state.refusedUntil > 0 && now < state.refusedUntil) return
    const challenge = state.challenge
    const hasChallenge = isValidCheckIn(challenge)
    const needAck = hasChallenge && challenge.nonce !== state.ackedNonce
    if (!refreshBalance && hasChallenge && !needAck && now - state.notedAt < (challenge.seconds * 1000) / 2) return
    if (state.attemptedAt > 0 && now - state.attemptedAt < CHECK_IN_MIN_INTERVAL_MS) return
    state.attemptedAt = now
    state.pending = this.theos(signal).then(({ balance }) => {
      const amount = typeof balance === 'string' && balance.trim() ? Number(balance) : balance
      if (typeof amount !== 'number' || !Number.isFinite(amount)) {
        if (state.reading) state.reading.stale = true
        return
      }
      const change = state.reading ? amount - state.reading.balance : undefined
      state.reading = { balance: amount, change, checkedAt: Date.now() }
    }).catch(() => {
      if (state.reading) state.reading.stale = true
    }).finally(() => { state.pending = undefined })
    return state.pending
  }

  #chatBody(options: ChatOptions & { modelId: string }): RequestBody {
    const supportsImages = imagesSupported(options.model)
    const messages = (options.messages || []).map(message => {
      const out: RequestBody = {
        role: message.role || 'user',
        content: wireContent(message, supportsImages)
      }
      if (message.role === 'assistant') {
        if (Array.isArray(message.tool_calls) && message.tool_calls.length) out.tool_calls = message.tool_calls
        if (typeof message.reasoning_content === 'string') {
          out.reasoning_content = message.reasoning_content
        }
      }
      if (message.role === 'tool' && message.tool_call_id) out.tool_call_id = message.tool_call_id
      return out
    })
    if (!messages.some(message => message.role === 'system' || message.role === 'developer')) {
      messages.unshift({ role: 'system', content: options.system || DEFAULT_SYSTEM_PROMPT })
    }
    const body: RequestBody = {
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

  #responsesBody(options: ChatOptions & { modelId: string }): RequestBody {
    const supportsImages = imagesSupported(options.model)
    const instructions = (options.messages || [])
      .filter(message => message.role === 'system')
      .map(message => message.content).filter(Boolean).join('\n\n') || options.system || DEFAULT_SYSTEM_PROMPT
    const input = (options.messages || []).flatMap<RequestBody>(message => {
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
    const body: RequestBody = { model: options.modelId, instructions, input, stream: true }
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

  #chatFallback(body: RequestBody): RequestBody {
    const strict: RequestBody = {}
    for (const [key, value] of Object.entries(body)) {
      if (DESKTOP_CHAT_KEYS.has(key)) strict[key] = value
    }
    const messages: RequestBody[] = Array.isArray(strict.messages) ? strict.messages : []
    if (!messages.some(message => message.role === 'system' || message.role === 'developer')) {
      strict.messages = [{ role: 'system', content: DEFAULT_SYSTEM_PROMPT }, ...messages]
    }
    return strict
  }

  async #post(modelEntry: UpstreamModel | undefined, body: RequestBody, signal?: AbortSignal): Promise<Response> {
    if (this.apiKey) this.#state().lastRelay = Date.now()
    const path = endpointFor(modelEntry) === 'responses' ? '/responses' : '/chat/completions'
    return this.fetchImpl(modelUrl(path, this.env), {
      method: 'POST', headers: this.#headers(), body: JSON.stringify(body), redirect: 'manual', signal
    })
  }

  async #readSse(response: Response, endpoint: Endpoint, handlers: StreamHandlers): Promise<boolean> {
    const streamedArgs = new Set<number>()
    for await (const { event, data } of sseEvents(response.body!)) {
      if (data.trim() === '[DONE]') return true
      if (!data.trim()) continue
      let parsed: unknown
      try { parsed = JSON.parse(data) as unknown } catch {
        throw new UpstreamError(200, 'invalid_stream', 'Événement DeepAI illisible.')
      }
      if (!isRecord(parsed)) continue
      const frame = parsed
      const type = typeof frame.type === 'string' ? frame.type : event
      const responseBody = isRecord(frame.response) ? frame.response : undefined
      if (frame.error || type === 'error' || type === 'response.failed') {
        const errorBody = isRecord(frame.error) ? frame.error :
          responseBody && isRecord(responseBody.error) ? responseBody.error : frame
        const code = typeof errorBody.code === 'string' ? errorBody.code : 'stream_error'
        const message = typeof errorBody.message === 'string' ? errorBody.message : 'Erreur dans le flux DeepAI.'
        throw new UpstreamError(200, code, message, data)
      }
      if (endpoint === 'responses') {
        if (type === 'response.output_text.delta' && typeof frame.delta === 'string') {
          handlers.onText?.(frame.delta)
        } else if (type === 'response.reasoning_summary_text.delta' && typeof frame.delta === 'string') {
          handlers.onReasoning?.(frame.delta)
        } else if (type === 'response.output_item.added' && isRecord(frame.item) && frame.item.type === 'function_call') {
          const item = frame.item
          const index = typeof frame.output_index === 'number' ? frame.output_index : 0
          handlers.onToolCall?.({
            index,
            id: typeof item.call_id === 'string' ? item.call_id : typeof item.id === 'string' ? item.id : '',
            name: typeof item.name === 'string' ? item.name : '', args: ''
          })
        } else if (type === 'response.function_call_arguments.delta' && typeof frame.delta === 'string') {
          const index = typeof frame.output_index === 'number' ? frame.output_index : 0
          streamedArgs.add(index)
          handlers.onToolCall?.({ index, id: '', name: '', args: frame.delta })
        } else if (type === 'response.function_call_arguments.done' && typeof frame.arguments === 'string') {
          const index = typeof frame.output_index === 'number' ? frame.output_index : 0
          streamedArgs.add(index)
          handlers.onToolCall?.({ index, id: '', name: typeof frame.name === 'string' ? frame.name : '', args: frame.arguments, complete: true })
        } else if (type === 'response.output_item.done' && isRecord(frame.item) && frame.item.type === 'function_call') {
          const item = frame.item
          const index = typeof frame.output_index === 'number' ? frame.output_index : 0
          handlers.onToolCall?.({
            index,
            id: typeof item.call_id === 'string' ? item.call_id : typeof item.id === 'string' ? item.id : '',
            name: typeof item.name === 'string' ? item.name : '',
            args: streamedArgs.has(index) || typeof item.arguments !== 'string' ? '' : item.arguments
          })
        } else if (type === 'response.completed' || type === 'response.incomplete') {
          if (isRecord(responseBody?.usage)) handlers.onUsage?.(responseBody.usage as UsageRecord)
          const incomplete = isRecord(responseBody?.incomplete_details) ? responseBody.incomplete_details : undefined
          const reason = incomplete?.reason
          handlers.onFinish?.(type === 'response.completed' ? 'stop' : reason === 'content_filter' ? reason : 'length')
        }
        continue
      }
      const choice = Array.isArray(frame.choices) && isRecord(frame.choices[0]) ? frame.choices[0] : undefined
      const delta = choice && isRecord(choice.delta) ? choice.delta : {}
      const reasoning = delta.reasoning_content || delta.reasoning
      if (typeof reasoning === 'string' && reasoning) handlers.onReasoning?.(reasoning)
      if (typeof delta.content === 'string' && delta.content) handlers.onText?.(delta.content)
      for (const rawTool of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
        if (!isRecord(rawTool)) continue
        const tool = rawTool
        const fn = isRecord(tool.function) ? tool.function : {}
        handlers.onToolCall?.({
          index: typeof tool.index === 'number' ? tool.index : 0,
          id: typeof tool.id === 'string' ? tool.id : '',
          name: typeof fn.name === 'string' ? fn.name : '',
          args: typeof fn.arguments === 'string' ? fn.arguments : ''
        })
      }
      if (typeof choice?.finish_reason === 'string') handlers.onFinish?.(choice.finish_reason)
      if (isRecord(frame.usage)) handlers.onUsage?.(frame.usage as UsageRecord)
    }
    return false
  }

  async chat(options: ChatOptions): Promise<ChatResult> {
    const modelEntry = options.model && typeof options.model === 'object' ? options.model : undefined
    const modelId = modelEntry?.id || (typeof options.model === 'string' ? options.model : options.modelId)
    if (!modelId) throw new Error('Modèle DeepAI manquant.')
    await this.ensureCheckIn(options.signal).catch(() => {})
    const endpoint = endpointFor(modelEntry)
    const requestOptions = { ...options, model: modelEntry, modelId }
    const body = endpoint === 'responses' ? this.#responsesBody(requestOptions) :
      this.#chatBody(requestOptions)
    if (body.tools) body.parallel_tool_calls = true
    if (Number.isSafeInteger(options.maxTokens) && typeof options.maxTokens === 'number' && options.maxTokens > 0) {
      body[endpoint === 'responses' ? 'max_output_tokens' : 'max_completion_tokens'] = options.maxTokens
    }
    if (Number.isFinite(options.temperature)) body.temperature = options.temperature

    let text = ''
    let reasoning = ''
    let usage: UsageRecord | undefined
    let finish = ''
    const toolCalls = new Map<number, { id: string; name: string; arguments: string }>()
    let streamed = false
    const handlers: StreamHandlers = {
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

    const attempt = async (requestBody: RequestBody): Promise<void> => {
      const response = await this.#post(modelEntry, requestBody, options.signal)
      if (!response.ok) throw await this.#toError(response, 'Requête DeepAI')
      if (!response.body) throw new Error('Réponse DeepAI vide.')
      const done = await this.#readSse(response, endpoint, handlers)
      if (!done && !finish && streamed) throw new UpstreamError(200, 'invalid_stream', 'Flux DeepAI interrompu.')
    }

    const errorInfo = (error: unknown): Partial<UpstreamError> & { name?: string } =>
      error && typeof error === 'object' ? error as Partial<UpstreamError> & { name?: string } : {}
    const retryable = (error: unknown): boolean => {
      const info = errorInfo(error)
      return !streamed && !options.signal?.aborted && (
        (info.status === 409 && info.code === 'session_busy') ||
        (info.status === 429 && info.code !== 'network_bound') ||
        (typeof info.status === 'number' && info.status >= 500 && info.status < 600) ||
        info.name === 'TypeError' || info.code === 'ECONNRESET' || info.code === 'ETIMEDOUT'
      )
    }
    let retries = 0
    for (;;) {
      try {
        await attempt(body)
        break
      } catch (error) {
        const info = errorInfo(error)
        if (streamed || options.signal?.aborted) throw error
        if (info.bodyRejected && endpoint === 'chat') {
          text = ''; reasoning = ''; toolCalls.clear(); streamed = false
          await attempt(this.#chatFallback(body))
          break
        }
        if (info.laneUnsupported) {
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
        if (info.retryAfterMs !== undefined && info.retryAfterMs > 30000) throw error
        const wait = info.retryAfterMs ?? Math.min(this.baseDelayMs * 2 ** (retries - 1), 30000)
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

export {
  APP_VERSION,
  DeepAIClient,
  LANE_VERSION,
  REASONING_EFFORTS,
  UpstreamError,
  defaultEffort,
  detectMachineFingerprint,
  endpointFor,
  effortsForModel,
  imagesSupported,
  isFreeModel,
  laneCandidates,
  machineFingerprint,
  normalizeModel
}
