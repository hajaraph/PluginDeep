const { test } = require('node:test')
const assert = require('node:assert/strict')
const { profileForModel } = require('../../src/agent/agent-context.ts')
const { normalizeModel, imagesSupported } = require('../../src/deepai/deepai-client.ts')
const { messagesForModel, selectModel, compactionBoundary } = require('../../src/agent/conversation.ts')
const { parsePiSession, sessionHeader, piEntry, piUserEntry, piAssistantEntry, piToolResultEntry } = require('../../src/agent/pi-history.ts')

const pi = normalizeModel({ id: 'qwen4', reasoning: true, input: ['text', 'IMAGE'] })
const dsh = normalizeModel({ id: 'deepseek-v4.1-flash-1214', reasoning: true, input: ['image'] })
const text = normalizeModel({ id: 'plain', input: ['text'] })
const image = { mimeType: 'image/png', data: 'iVBORw0KGgo=' }
const call = id => ({ id, name: 'read_file', arguments: JSON.stringify({ path: id + '.png' }) })
const parse = entries => parsePiSession([sessionHeader('s', '/project'), ...entries].map(e => JSON.stringify(e)).join('\n'))

test('le profil explicite prime et le niveau de réflexion doit exister sur le nouveau modèle', () => {
  assert.equal(profileForModel(normalizeModel({ id: 'custom', harness: 'DSH' })), 'dsh')
  assert.equal(profileForModel(normalizeModel({ id: dsh.id, harness: 'PI' })), 'pi')
  assert.equal(imagesSupported(pi), true)
  assert.equal(text.contextWindow, undefined)
  assert.equal(selectModel(dsh, 'medium').effortId, 'high')
  assert.equal(selectModel(dsh, 'max').effortId, 'max')
  assert.equal(selectModel(text, 'high').effortId, undefined)
})

test('Pi → DSH → Pi conserve le fil, les auteurs, les images et les résultats après relecture', () => {
  const { messages, modelId, thinkingLevel } = parse([
    piUserEntry(null, '', [image]),
    piAssistantEntry(null, { text: 'Pi', modelId: pi.id, reasoning: 'pi-meta', toolCalls: [call('a')] }),
    piToolResultEntry(null, 'a', 'read_file', '[a.png]', false, 4, [image]),
    piEntry('model_change', null, { modelId: dsh.id }),
    piAssistantEntry(null, { text: 'DSH', modelId: dsh.id, thinkingLevel: 'max', reasoning: 'dsh-meta' }),
    piEntry('model_change', null, { modelId: pi.id }),
    piEntry('message', null, { message: { role: 'user', content: 'Suite' } }),
    piEntry('message', null, { message: { role: 'assistant', content: 'Pi encore' } })
  ])
  assert.equal(modelId, pi.id)
  assert.equal(thinkingLevel, undefined)
  assert.deepEqual(messages.filter(m => m.role === 'assistant').map(m => m.modelId), [pi.id, dsh.id, pi.id])
  const before = structuredClone(messages)
  const viaDsh = messagesForModel(messages, dsh)
  assert.equal(viaDsh[1].reasoning_content, '')
  assert.equal(viaDsh[4].reasoning_content, 'dsh-meta')
  assert.equal(viaDsh[2].tool_call_id, 'a')
  assert.equal(viaDsh[3].images[0].data, image.data)
  const viaText = messagesForModel(messages, text)
  assert.equal(viaText.some(m => m.images), false)
  assert.match(viaText[0].content, /text-only/)
  assert.match(viaText[2].content, /a\.png.*\n.*text-only/)
  const viaPi = messagesForModel(messages, pi)
  assert.equal(viaPi[0].images[0].data, image.data)
  assert.equal(viaPi[1].reasoning_content, 'pi-meta')
  assert.equal(viaPi[4].reasoning_content, undefined)
  assert.equal(viaPi[5].content, 'Suite')
  assert.deepEqual(messages, before)
})

test('les images du projet restent distinctes des pièces jointes après compaction et réouverture', () => {
  const logo = { ...image, data: 'workspace' }
  const second = { ...image, data: 'next' }
  const kept = piUserEntry(null, 'Autre capture', [second])
  const session = parse([
    piUserEntry(null, 'Ma première capture', [image]),
    piAssistantEntry(null, { modelId: pi.id, toolCalls: [call('logo')] }),
    piToolResultEntry(null, 'logo', 'read_file', 'logo.png', false, 2, [logo]),
    kept,
    piEntry('compaction', null, { summary: 'Résumé', firstKeptEntryId: kept.id })
  ])
  assert.deepEqual(session.attachments.map(i => i.data), [image.data, second.data])
  const history = [...session.messages,
    { role: 'assistant', tool_calls: [{ id: 'a', function: { name: 'view_attachment', arguments: '{"number":1}' } }] },
    { role: 'tool', tool_call_id: 'a', content: 'Image #1', images: [session.attachments[0]] }
  ]
  for (const model of [pi, dsh]) {
    const out = messagesForModel(history, model, session.attachments)
    assert.match(out[1].content, /User attachment #2/)
    assert.match(out.at(-1).content, /User attachment #1/)
    assert.deepEqual(out.flatMap(row => row.images || []).map(i => i.data), ['next', image.data])
  }
  assert.ok(!messagesForModel(history, text, session.attachments).some(row => row.images))
})

test('une interruption ou un ancien identifiant ne sépare pas les outils de leur réponse', () => {
  const { messages } = parse([
    piUserEntry(null, 'Lire'),
    piAssistantEntry(null, { modelId: dsh.id, toolCalls: [call('a'), call('b'), call('c')] }),
    piToolResultEntry(null, 'old-id', 'read_file', 'a', false, 1, [image]),
    piToolResultEntry(null, 'c', 'read_file', 'c', false, 1, [{ ...image, data: 'second' }]),
    piUserEntry(null, 'Reprendre')
  ])
  assert.equal(compactionBoundary(messages, 3), 1)
  assert.equal(compactionBoundary(messages, 4), 4)
  const out = messagesForModel(messages, pi)
  assert.deepEqual(out.slice(2, 5).map(m => m.tool_call_id), ['a', 'b', 'c'])
  assert.equal(out[2].content, 'a')
  assert.match(out[3].content, /interruption/)
  assert.equal(out[4].content, 'c')
  assert.deepEqual(out[5].images.map(i => i.data), [image.data, 'second'])
  assert.equal(out[6].content, 'Reprendre')
})
