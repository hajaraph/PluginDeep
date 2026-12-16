const { readFile } = require('node:fs/promises')
const { homedir } = require('node:os')
const { join } = require('node:path')
const { piHomeDir } = require('../agent/pi-history.ts')

interface JsonRecord {
  [key: string]: unknown
}

export interface ClientSettings {
  favorites: string[]
  preferredModelIds: string[]
  sendShortcut?: string
  followUpBehavior?: string
  showSkillsInSlashMenu: boolean
}

export interface CompactionSettings {
  triggerTokens?: number
  keepRecentTokens?: number
  modelOverrides?: Record<string, { triggerTokens?: number; keepRecentTokens?: number }>
}

export interface PiSettings {
  retry: { enabled: boolean; maxRetries: number; baseDelayMs: number }
  compaction: CompactionSettings
}

// Mêmes réglages que DeepAI Code Desktop : PluginDeep lit la configuration
// stockée dans ~/.deepai-code/userdata (client-settings.json pour l'interface,
// deepai/pi/deepai/settings.json pour pi) au lieu d'en maintenir une copie.

function userdataDir(): string {
  return join(homedir(), '.deepai-code', 'userdata')
}

function modelIdFrom(value: unknown): string | undefined {
  if (isRecord(value)) value = value.model ?? value.modelId
  if (typeof value !== 'string' || !value) return undefined
  try {
    const parsed = JSON.parse(value)
    if (Array.isArray(parsed)) value = parsed.at(-1)
  } catch { /* identifiant simple, pas du JSON */ }
  if (typeof value !== 'string' || !value) return undefined
  return value.split('/').pop() || undefined
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}

function parseClientSettings(raw: unknown): ClientSettings {
  const settings = isRecord(raw) ? raw : {}
  const favorites = []
  for (const favorite of Array.isArray(settings.favorites) ? settings.favorites : []) {
    const id = modelIdFrom(favorite?.model)
    if (id) favorites.push(id)
  }
  const preferredModelIds = []
  const preferences = settings.providerModelPreferences
  if (isRecord(preferences)) {
    for (const value of Object.values(preferences)) {
      const id = modelIdFrom(value)
      if (id) preferredModelIds.push(id)
    }
  }
  return {
    favorites,
    preferredModelIds,
    sendShortcut: typeof settings.sendShortcut === 'string' ? settings.sendShortcut : undefined,
    followUpBehavior: typeof settings.followUpBehavior === 'string' ? settings.followUpBehavior : undefined,
    showSkillsInSlashMenu: settings.showSkillsInSlashMenu !== false
  }
}

function parsePiSettings(raw: unknown): PiSettings {
  const settings = isRecord(raw) ? raw : {}
  const retry = isRecord(settings.retry) ? settings.retry : {}
  const maxRetries = Number(retry.maxRetries)
  const baseDelayMs = Number(retry.baseDelayMs)
  return {
    retry: {
      enabled: retry.enabled !== false,
      maxRetries: Number.isFinite(maxRetries) ? Math.min(10, Math.max(0, Math.floor(maxRetries))) : 0,
      baseDelayMs: Number.isFinite(baseDelayMs) && baseDelayMs > 0 ? baseDelayMs : 1000
    },
    compaction: isRecord(settings.compaction) ? settings.compaction as CompactionSettings : {}
  }
}

const FREE_CONTEXT_WINDOW = 320000
const COMPACTION_DEFAULTS = { keepRecentTokens: 20000 }

// Compteurs de contexte : les seuils gérés par Desktop (~260k) sont liés à un id exact
// et absents pour un modèle renommé. On garde d'abord le seuil Desktop, puis on retombe
// sur la fenêtre du modèle (~75 % comme Desktop) au lieu de ne rien compacter.
function compactionFor(pi: PiSettings | undefined, modelId: string, contextWindow?: number): {
  triggerTokens: number
  keepRecentTokens: number
} | undefined {
  const compaction = pi?.compaction || {}
  const overrides = compaction.modelOverrides && typeof compaction.modelOverrides === 'object'
    ? compaction.modelOverrides : {}
  const override = overrides['deepai/' + modelId] || overrides[modelId] || {}
  const window = typeof contextWindow === 'number' && Number.isFinite(contextWindow) && contextWindow > 0 ? contextWindow : 0
  const cap = window ? Math.max(16384, Math.floor(window * 0.9)) : Infinity
  let triggerTokens = Number(override.triggerTokens ?? compaction.triggerTokens)
  if (!Number.isFinite(triggerTokens) || triggerTokens <= 0) {
    if (!window) return undefined
    triggerTokens = Math.min(Math.floor(window * 0.75), FREE_CONTEXT_WINDOW)
  }
  triggerTokens = Math.floor(Math.min(triggerTokens, cap))
  if (triggerTokens <= 0) return undefined
  const keepRecentTokens = Number(override.keepRecentTokens ?? compaction.keepRecentTokens)
  return {
    triggerTokens,
    keepRecentTokens: Number.isFinite(keepRecentTokens) && keepRecentTokens > 0 ? keepRecentTokens : COMPACTION_DEFAULTS.keepRecentTokens
  }
}

async function readJson(path: string): Promise<unknown> {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch { return undefined }
}

async function loadDesktopSettings(): Promise<{ client: ClientSettings; pi: PiSettings }> {
  const [clientRaw, piRaw] = await Promise.all([
    readJson(join(userdataDir(), 'client-settings.json')),
    readJson(join(piHomeDir(), 'settings.json'))
  ])
  return { client: parseClientSettings(clientRaw), pi: parsePiSettings(piRaw) }
}

export {
  userdataDir, modelIdFrom, parseClientSettings, parsePiSettings, compactionFor, loadDesktopSettings
}
