const assert = require('node:assert/strict')
const { test } = require('node:test')
const { isProjectOverview, inspectionDefinitions, ToolProgress } = require('../../src/agent/tool-turn.ts')

const overview = 'analyse mon projet actuel et dis moi leur structure et ces fonction'

test('DSH réserve la lecture seule aux présentations de projet en français ou anglais', () => {
  assert.equal(isProjectOverview('dsh', overview), true)
  assert.equal(isProjectOverview('dsh', 'Explain this project’s architecture and implementation'), true)
  assert.equal(isProjectOverview('pi', overview), false)
  for (const request of [' et corrige les erreurs', ' et crée un fichier', ' via MCP', ' et lance les tests', ' avec PowerShell', ' and save a report']) {
    assert.equal(isProjectOverview('dsh', overview + request), false, request)
  }
  const allowed = ['list_files', 'search', 'read_file', 'skill']
  const names = [...allowed, 'run_command', 'edit_file', 'write_file', 'tool_search', 'remote']
  const defs = names.map(name => ({ function: { name } }))
  assert.deepEqual(inspectionDefinitions(defs).map(def => def.function.name), allowed)
})

test('DSH détecte trois inventaires identiques malgré des commandes différentes, Pi distingue les commandes', () => {
  const listing = 'src/agent/tools.ts\nsrc/shared/composer.ts\nsrc/agent/agent-context.ts\nsrc/extension.ts'
  for (const profile of ['dsh', 'pi']) {
    const progress = new ToolProgress(profile)
    assert.equal(progress.repeated('run_command', 'a', listing, false), false)
    assert.equal(progress.repeated('run_command', 'b', listing.replaceAll('\n', '\r\n'), false), false)
    assert.equal(progress.repeated('run_command', 'c', listing, false), profile === 'dsh')
  }
})

test('DSH distingue les recherches vides et oublie les résultats anciens ou antérieurs à une écriture', () => {
  const progress = new ToolProgress('dsh')
  const read = () => progress.repeated('list_files', '{}', 'src/index.js', false)
  assert.equal(read(), false)
  assert.equal(read(), false)
  for (let i = 0; i < 12; i++) assert.equal(progress.repeated('search', String(i), 'Aucun résultat.', false), false)
  assert.equal(read(), false)
  assert.equal(read(), false)
  progress.repeated('edit_file', '{}', 'ok', false)
  assert.equal(read(), false)
})
