const assert = require('node:assert/strict')
const test = require('node:test')
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { DIRECT_MODES, loadPermissions, loadPluginSettings, savePluginSettings } = require('../../src/config/plugin-settings.ts')

test('le mode de permission persiste entre deux « démarrages » de VS Code', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-deep-settings-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'plugin-deep', 'settings.json')
  // « Ask » par défaut quand rien n'existe encore.
  assert.deepEqual(await loadPluginSettings(file), {})
  assert.equal((await loadPermissions(file)).mode, 'approval-required')
  for (const permissionMode of DIRECT_MODES) {
    await savePluginSettings({ permissionMode }, file)
    assert.equal((await loadPermissions(file)).mode, permissionMode)
  }
  // La fusion conserve les autres réglages futurs.
  await savePluginSettings({ other: 1 }, file)
  assert.deepEqual(await loadPluginSettings(file), { permissionMode: DIRECT_MODES.at(-1), other: 1 })
})

test('les anciens réglages conservent les éditions automatiques ou le verrou de sandbox', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-migrate-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'settings.json')
  assert.deepEqual(DIRECT_MODES, ['approval-required', 'auto', 'full-access'])
  await savePluginSettings({ permissionMode: 'auto-accept-edits' }, file)
  assert.deepEqual(await loadPermissions(file), { mode: 'auto', sandboxOnly: false })
  await savePluginSettings({ permissionMode: 'sandbox' }, file)
  assert.deepEqual(await loadPermissions(file), { mode: 'approval-required', sandboxOnly: true })
  await savePluginSettings({ permissionMode: 'full-access', sandboxOnly: true }, file)
  assert.deepEqual(await loadPermissions(file), { mode: 'full-access', sandboxOnly: true })
})

test('un mode inconnu ou un fichier invalide exige une approbation', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'plugin-deep-bad-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'settings.json')
  await savePluginSettings({ permissionMode: 'unknown' }, file)
  assert.equal((await loadPermissions(file)).mode, 'approval-required')
  await writeFile(file, '{pas du json')
  assert.deepEqual(await loadPluginSettings(file), {})
  assert.equal((await loadPermissions(file)).mode, 'approval-required')
  // L'écriture écrase le fichier corrompu.
  await savePluginSettings({ permissionMode: 'auto' }, file)
  assert.equal((await loadPluginSettings(file)).permissionMode, 'auto')
  assert.equal(JSON.parse(await readFile(file, 'utf8')).permissionMode, 'auto')
})
