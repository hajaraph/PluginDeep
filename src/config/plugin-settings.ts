import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const DIRECT_MODES = ['approval-required', 'auto', 'full-access'] as const
export type DirectMode = typeof DIRECT_MODES[number]

export function permissionMode(value: unknown): DirectMode | undefined {
  return DIRECT_MODES.find(mode => mode === value)
}

// Réglages persistants de PluginDeep, comme ceux du Desktop, dans
// ~/.deepai-code/userdata/plugin-deep/settings.json : ils survivent à la
// fermeture de VS Code et sont relus à chaque démarrage.

function pluginSettingsFile() {
  return join(homedir(), '.deepai-code', 'userdata', 'plugin-deep', 'settings.json')
}

async function loadPluginSettings(file: string = pluginSettingsFile()): Promise<Record<string, unknown>> {
  try {
    const raw = JSON.parse(await readFile(file, 'utf8'))
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  } catch {
    return {}
  }
}

export async function loadPermissions(file?: string) {
  const settings = await loadPluginSettings(file)
  const saved = settings.permissionMode
  return {
    mode: permissionMode(saved === 'auto-accept-edits' ? 'auto' : saved) ?? 'approval-required',
    sandboxOnly: saved === 'sandbox' || settings.sandboxOnly === true
  }
}

async function savePluginSettings(patch: Record<string, unknown>, file: string = pluginSettingsFile()): Promise<Record<string, unknown> | null> {
  try {
    const current = await loadPluginSettings(file)
    const next = { ...current, ...patch }
    await mkdir(join(file, '..'), { recursive: true })
    await writeFile(file, JSON.stringify(next, null, 2))
    return next
  } catch {
    return null
  }
}

export { pluginSettingsFile, loadPluginSettings, savePluginSettings }
