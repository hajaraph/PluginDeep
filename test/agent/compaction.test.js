const { test } = require('node:test')
const assert = require('node:assert/strict')
const { planCompaction, projectedUsage, summarizeHistory } = require('../../src/agent/compaction.ts')
const { sessionHeader, parsePiSession, piEntry, piUserEntry, piAssistantEntry, piToolResultEntry } = require('../../src/agent/pi-history.ts')

const model = { id: 'demo', contextWindow: 32000, maxTokens: 4096 }
const limits = { triggerTokens: 24000, keepRecentTokens: 2000 }
const user = content => ({ role: 'user', content })
const assistant = content => ({ role: 'assistant', content })
const toolCall = (id, path) => ({
  ...assistant(''),
  tool_calls: [{ id, type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path }) } }]
})
const tool = (id, content) => ({ role: 'tool', content, tool_call_id: id })

test('le contrôle après un outil ajoute seulement les nouveaux résultats au dernier relevé', () => {
  const history = [user('ancienne demande'), assistant('x'.repeat(70000)), user('suite'),
    toolCall('a', 'a.ts'), tool('a', 'abcdef')]
  assert.equal(projectedUsage(history, 23994), 24000)
  assert.equal(projectedUsage(history, 23994, 9000), 24000)
  assert.ok(projectedUsage(history) > 23000)
  assert.equal(planCompaction(history, limits, 23999), undefined)
  assert.equal(planCompaction(history, limits, 24000).split, 2)
})

test('/compact conserve le dernier échange et ne résume jamais un fil vide ou déjà réduit', () => {
  const history = [user('but'), assistant('début'), user('suite'), assistant('fin')]
  assert.equal(planCompaction(history, limits, 100), undefined)
  assert.equal(planCompaction(history, limits, 100, true).split, 2)
  for (const entries of [[], [user('but')], history.slice(2)]) {
    assert.equal(planCompaction(entries, limits, 100, true), undefined)
  }
})

test('une fenêtre réduite reste compactable si le réglage de rétention dépasse son seuil', () => {
  const history = [user('but'), assistant('x'.repeat(26000)), user('suite'), assistant('fin')]
  const plan = planCompaction(history, { triggerTokens: 8000, keepRecentTokens: 20000 }, 8750)
  assert.equal(plan.split, 2)
  assert.equal(plan.pinned, -1)
})

test('une longue tâche garde la consigne active, son image et le groupe d’outils récent à la réouverture', () => {
  const image = { mimeType: 'image/png', data: 'iVBORw0KGgo=' }
  const entries = [sessionHeader('s', '/project'), piUserEntry(null, 'Consigne', [image])]
  for (const id of ['a', 'b']) {
    entries.push(piAssistantEntry(null, { modelId: 'pi', toolCalls: [{ id, name: 'read_file', arguments: '{}' }] }))
    entries.push(piToolResultEntry(null, id, 'read_file', 'x'.repeat(9000), false, 10))
  }
  const read = () => parsePiSession(entries.map(e => JSON.stringify(e)).join('\n'))
  const before = read()
  const plan = planCompaction(before.messages, limits, 25000)
  assert.equal(plan.split, 3)
  assert.equal(plan.pinned, 0)
  entries.push(piEntry('compaction', null, {
    summary: 'fait', firstKeptEntryId: before.messageIds[plan.split],
    details: { preservedUserId: before.messageIds[plan.pinned] }
  }))
  const after = read()
  assert.deepEqual(after.messages.map(m => m.role), ['user', 'user', 'assistant', 'tool'])
  assert.equal(after.messages[1].content, 'Consigne')
  assert.equal(after.messages[1].images[0].data, image.data)
  assert.equal(after.messages[2].tool_calls[0].id, after.messages[3].tool_call_id)
  assert.equal(after.messages.length, after.messageIds.length)
})

test('la compaction progressive transmet tout le texte, même après 60 000 caractères, sans les octets des images', async () => {
  const text = 'début ' + '📂é'.repeat(35000) + ' FIN_IMPORTANTE'
  const messages = [user(text), toolCall('a', 'src/main.ts'), tool('a', 'OK'),
    { ...assistant('fait'), reasoning_content: 'hidden-meta',
      tool_calls: [{ function: { name: 'edit_file', arguments: '{"path":"core.ts"}' } }] },
    { ...tool('b', 'done'), images: [{ data: 'raw-image-data', mimeType: 'image/png' }] }]
  const chunks = []
  const steps = []
  const result = await summarizeHistory({ chat: async request => {
    assert.ok(request.maxTokens < model.contextWindow)
    assert.equal(request.tools, undefined)
    const [previous, fragment] = request.messages[1].content.split('\nTranscript fragment:\n')
    if (chunks.length) assert.match(previous, new RegExp('summary ' + chunks.length + '$'))
    chunks.push(fragment)
    return { text: 'summary ' + chunks.length, finish: 'stop' }
  } }, model, messages, new AbortController().signal, step => steps.push(step))
  assert.ok(chunks.length > 2)
  assert.deepEqual(steps.at(-1), { current: chunks.length, total: chunks.length })
  const transcript = chunks.join('')
  assert.ok(transcript.includes(text))
  assert.doesNotMatch(transcript, /raw-image-data|hidden-meta|�/)
  assert.deepEqual(result.readFiles, ['src/main.ts'])
  assert.deepEqual(result.modifiedFiles, ['core.ts'])
  assert.match(result.summary, /core\.ts/)
})

test('un résumé tronqué ou une annulation au milieu des blocs laisse les messages intacts', async () => {
  for (const stop of ['length', 'content_filter', 'abort', 'empty', 'error']) {
    const controller = new AbortController()
    let count = 0
    const history = [user('z'.repeat(100000))]
    const saved = structuredClone(history)
    const client = { chat: async () => {
      if (++count === 1) return { text: 'intermédiaire' }
      if (stop === 'abort') controller.abort()
      if (stop === 'error') throw new Error('unavailable')
      return { text: stop === 'empty' ? ' ' : 'incomplet', finish: stop }
    } }
    await assert.rejects(summarizeHistory(client, model, history, controller.signal, () => {}))
    assert.equal(count, 2)
    assert.deepEqual(history, saved)
  }
})
