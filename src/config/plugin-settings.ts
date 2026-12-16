const { mkdir, readFile, writeFile } = require('node:fs/promises')
const { homedir } = require('node:os')
const { join } = require('node:path')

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
