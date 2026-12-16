const assert = require('node:assert/strict')
const test = require('node:test')
const { mkdtemp, readFile, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { loadPluginSettings, savePluginSettings } = require('../../src/config/plugin-settings.js')

test('le mode de permission persiste entre deux « démarrages » de VS Code', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-deep-settings-'))
  const file = join(dir, 'plugin-deep', 'settings.json')
  // « Ask » par défaut quand rien n'existe encore.
  assert.deepEqual(await loadPluginSettings(file), {})
  // L'utilisateur choisit Full access.
  await savePluginSettings({ permissionMode: 'full-access' }, file)
  // Nouveau processus (fermeture/réouverture de VS Code) : lecture à froid.
  const reloaded = await loadPluginSettings(file)
  assert.equal(reloaded.permissionMode, 'full-access')
  // La fusion conserve les autres réglages futurs.
  await savePluginSettings({ other: 1 }, file)
  assert.deepEqual(await loadPluginSettings(file), { permissionMode: 'full-access', other: 1 })
})

test('un fichier corrompu ou illisible retombe sur des réglages vides', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-deep-bad-'))
  const file = join(dir, 'settings.json')
  await writeFile(file, '{pas du json')
  assert.deepEqual(await loadPluginSettings(file), {})
  // L'écriture écrase le fichier corrompu.
  await savePluginSettings({ permissionMode: 'auto' }, file)
  assert.equal((await loadPluginSettings(file)).permissionMode, 'auto')
  assert.equal(JSON.parse(await readFile(file, 'utf8')).permissionMode, 'auto')
})
