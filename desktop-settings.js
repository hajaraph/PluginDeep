const { readFile } = require('node:fs/promises')
const { homedir } = require('node:os')
const { join } = require('node:path')
const { piHomeDir } = require('./pi-history')

// Mêmes réglages que DeepAI Code Desktop : PluginDeep lit la configuration
// stockée dans ~/.deepai-code/userdata (client-settings.json pour l'interface,
// deepai/pi/deepai/settings.json pour pi) au lieu d'en maintenir une copie.

function userdataDir() {
  return join(homedir(), '.deepai-code', 'userdata')
}

function modelIdFrom(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) value = value.model ?? value.modelId
  if (typeof value !== 'string' || !value) return undefined
  try {
    const parsed = JSON.parse(value)
    if (Array.isArray(parsed)) value = parsed.at(-1)
  } catch { /* identifiant simple, pas du JSON */ }
  if (typeof value !== 'string' || !value) return undefined
  return value.split('/').pop() || undefined
}

function parseClientSettings(raw) {
  const settings = raw && typeof raw === 'object' ? raw : {}
  const favorites = []
  for (const favorite of settings.favorites || []) {
    const id = modelIdFrom(favorite?.model)
    if (id) favorites.push(id)
  }
  const preferredModelIds = []
  const preferences = settings.providerModelPreferences
  if (preferences && typeof preferences === 'object') {
    for (const value of Object.values(preferences)) {
      const id = modelIdFrom(value && typeof value === 'object' ? (value.model ?? value.modelId ?? value) : value)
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

function parsePiSettings(raw) {
  const settings = raw && typeof raw === 'object' ? raw : {}
  const retry = settings.retry && typeof settings.retry === 'object' ? settings.retry : {}
  const maxRetries = Number(retry.maxRetries)
  const baseDelayMs = Number(retry.baseDelayMs)
  return {
    retry: {
      enabled: retry.enabled !== false,
      maxRetries: Number.isFinite(maxRetries) ? Math.min(10, Math.max(0, Math.floor(maxRetries))) : 0,
      baseDelayMs: Number.isFinite(baseDelayMs) && baseDelayMs > 0 ? baseDelayMs : 1000
    },
    compaction: settings.compaction && typeof settings.compaction === 'object' ? settings.compaction : {}
  }
}

function compactionFor(pi, modelId) {
  const compaction = pi?.compaction || {}
  const overrides = compaction.modelOverrides && typeof compaction.modelOverrides === 'object'
    ? compaction.modelOverrides : {}
  const override = overrides['deepai/' + modelId] || overrides[modelId] || {}
  const triggerTokens = Number(override.triggerTokens ?? compaction.triggerTokens)
  if (!Number.isFinite(triggerTokens) || triggerTokens <= 0) return undefined
  const keepRecentTokens = Number(override.keepRecentTokens ?? compaction.keepRecentTokens)
  return {
    triggerTokens,
    keepRecentTokens: Number.isFinite(keepRecentTokens) && keepRecentTokens > 0 ? keepRecentTokens : 8000
  }
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch { return undefined }
}

async function loadDesktopSettings() {
  const [clientRaw, piRaw] = await Promise.all([
    readJson(join(userdataDir(), 'client-settings.json')),
    readJson(join(piHomeDir(), 'settings.json'))
  ])
  return { client: parseClientSettings(clientRaw), pi: parsePiSettings(piRaw) }
}

module.exports = {
  userdataDir, modelIdFrom, parseClientSettings, parsePiSettings, compactionFor, loadDesktopSettings
}
