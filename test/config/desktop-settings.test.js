const { test } = require('node:test')
const assert = require('node:assert/strict')
const { compactionFor, modelIdFrom, parseClientSettings, parsePiSettings } = require('../../src/config/desktop-settings.ts')

test('modelIdFrom extrait l’identifiant des formes Desktop', () => {
  assert.equal(modelIdFrom('["deepai","claude-haiku-5-5"]'), 'claude-haiku-5-5')
  assert.equal(modelIdFrom('deepai/glm-5.3-flash'), 'glm-5.3-flash')
  assert.equal(modelIdFrom('deepseek-v4.1-flash'), 'deepseek-v4.1-flash')
  assert.equal(modelIdFrom({ model: 'deepai/cyber' }), 'cyber')
  assert.equal(modelIdFrom(''), undefined)
  assert.equal(modelIdFrom(undefined), undefined)
})

test('parseClientSettings lit favoris et préférences du Desktop', () => {
  const parsed = parseClientSettings({
    favorites: [
      { provider: 'deepai-deepseek', model: '["deepai","deepseek-v4.1-flash"]' },
      { provider: 'deepai', model: 'deepai/claude-haiku-5-5' },
      { model: '' }
    ],
    providerModelPreferences: { deepai: 'deepai/glm-5.3-flash', autre: { modelId: 'deepai/cyber' } },
    sendShortcut: 'enter',
    followUpBehavior: 'queue',
    showSkillsInSlashMenu: false
  })
  assert.deepEqual(parsed.favorites, ['deepseek-v4.1-flash', 'claude-haiku-5-5'])
  assert.deepEqual(parsed.preferredModelIds, ['glm-5.3-flash', 'cyber'])
  assert.equal(parsed.sendShortcut, 'enter')
  assert.equal(parsed.followUpBehavior, 'queue')
  assert.equal(parsed.showSkillsInSlashMenu, false)
})

test('parseClientSettings tolère un fichier absent', () => {
  const parsed = parseClientSettings(undefined)
  assert.deepEqual(parsed.favorites, [])
  assert.deepEqual(parsed.preferredModelIds, [])
  assert.equal(parsed.showSkillsInSlashMenu, true)
})

test('parsePiSettings assainit le retry pi', () => {
  assert.deepEqual(parsePiSettings({ retry: { enabled: true, maxRetries: 5, baseDelayMs: 5000 } }).retry,
    { enabled: true, maxRetries: 5, baseDelayMs: 5000 })
  assert.deepEqual(parsePiSettings({}).retry, { enabled: true, maxRetries: 0, baseDelayMs: 1000 })
  assert.equal(parsePiSettings({ retry: { enabled: false, maxRetries: 99 } }).retry.maxRetries, 10)
  assert.deepEqual(parsePiSettings(undefined).compaction, {})
})

test('compactionFor suit les seuils par modèle de pi', () => {
  const pi = parsePiSettings({
    compaction: {
      modelOverrides: {
        'deepai/claude-haiku-5-5': { triggerTokens: 68000, keepRecentTokens: 8000 },
        'deepai/deepai-cyber': { triggerTokens: 260000, keepRecentTokens: 20000 }
      }
    }
  })
  assert.deepEqual(compactionFor(pi, 'claude-haiku-5-5'), { triggerTokens: 68000, keepRecentTokens: 8000 })
  assert.deepEqual(compactionFor(pi, 'deepai-cyber'), { triggerTokens: 260000, keepRecentTokens: 20000 })
  // Sans seuil Desktop : plus de compaction silencieusement désactivée, repli sur la fenêtre du modèle.
  assert.deepEqual(compactionFor(pi, 'modele-renomme', 500000), { triggerTokens: 320000, keepRecentTokens: 20000 })
  assert.deepEqual(compactionFor(pi, 'modele-petit', 100000), { triggerTokens: 75000, keepRecentTokens: 20000 })
  // Un seuil Desktop trop grand pour la fenêtre du modèle est plafonné.
  assert.deepEqual(compactionFor(pi, 'deepai-cyber', 200000), { triggerTokens: 180000, keepRecentTokens: 20000 })
  assert.equal(compactionFor(pi, 'modele-sans-fenetre'), undefined)
  assert.equal(compactionFor({}, 'claude-haiku-5-5'), undefined)
})
