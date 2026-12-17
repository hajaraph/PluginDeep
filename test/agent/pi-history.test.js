const assert = require('node:assert/strict')
const { test } = require('node:test')
const {
  SUMMARY_PREFIX, slugForCwd, piSessionsDir, sessionHeader, piEntry,
  parsePiSession, piUserEntry, piAssistantEntry, piToolResultEntry,
  titleFromContent, userContent, contextReading
} = require('../../src/agent/pi-history.ts')

test('slug du cwd comme les dossiers sessions du Desktop', () => {
  assert.equal(slugForCwd('d:\\PluginDeep'), '--d--PluginDeep--')
  assert.equal(slugForCwd('D:\\Transport-CICD'), '--D--Transport-CICD--')
  assert.match(piSessionsDir('d:\\PluginDeep'), /sessions[\\/]+--d--PluginDeep--$/)
})

test('parse une session pi v3 : modèle, réflexion, messages et outils', () => {
  const lines = [
    sessionHeader('01a2766a-d675-74ea-9a79-c39b8f41f508', 'd:\\PluginDeep', '2026-12-14T21:17:22.933Z'),
    piEntry('model_change', 'aaaabbbb', { provider: 'deepai', modelId: 'glm-5.3-flash' }),
    piEntry('thinking_level_change', 'aaaabbbb', { thinkingLevel: 'high' }),
    piUserEntry('aaaabbbb', 'Lis a.js'),
    piAssistantEntry('aaaabbbb', {
      text: '', reasoning: 'je lis', modelId: 'glm-5.3-flash', thinkingLevel: 'high',
      toolCalls: [{ id: 'call_1', name: 'read_file', arguments: '{"path":"a.js"}' }]
    }),
    piToolResultEntry('aaaabbbb', 'call_1', 'read_file', '1| salut', false, 12),
    piAssistantEntry('aaaabbbb', {
      text: 'Fichier lu.', modelId: 'glm-5.3-flash', usage: { prompt_tokens: 10, completion_tokens: 5 }
    })
  ]
  const parsed = parsePiSession(lines.map(entry => JSON.stringify(entry)).join('\n'))
  assert.equal(parsed.cwd, 'd:\\PluginDeep')
  assert.equal(parsed.modelId, 'glm-5.3-flash')
  assert.equal(parsed.thinkingLevel, 'high')
  assert.equal(parsed.messages.length, 4)
  assert.deepEqual(parsed.messages[0], { role: 'user', content: 'Lis a.js' })
  assert.equal(parsed.messages[1].role, 'assistant')
  assert.equal(parsed.messages[1].reasoning_content, 'je lis')
  assert.equal(parsed.messages[1].tool_calls[0].function.name, 'read_file')
  assert.equal(parsed.messages[1].tool_calls[0].function.arguments, '{"path":"a.js"}')
  assert.deepEqual(parsed.messages[2], { role: 'tool', tool_call_id: 'call_1', content: '1| salut' })
  assert.equal(parsed.messages[3].content, 'Fichier lu.')
  assert.match(parsed.lastId, /^[0-9a-f]{8}$/)
})

test('entrées pi : en-tête v3, ids hex, blocs assistant/toolResult', () => {
  const header = sessionHeader('id-1', 'd:\\PluginDeep')
  assert.equal(header.version, '3')
  assert.equal(header.type, 'session')
  const user = piUserEntry(null, 'salut')
  assert.match(user.id, /^[0-9a-f]{8}$/)
  assert.equal(user.parentId, null)
  const assistant = piAssistantEntry(user.id, {
    text: 'oui', toolCalls: [{ id: '', name: 'run_command', arguments: '{"command":"ls"}' }]
  })
  const callBlock = assistant.message.content.find(block => block.type === 'toolCall')
  assert.match(callBlock.id, /^call_[0-9a-f]+$/)
  assert.deepEqual(callBlock.arguments, { command: 'ls' })
  assert.equal(assistant.message.stopReason, 'toolUse')
  const tool = piToolResultEntry(assistant.id, callBlock.id, 'run_command', '[code 0]\nx', false, 42)
  assert.equal(tool.message.role, 'toolResult')
  assert.equal(tool.message.toolCallId, callBlock.id)
  assert.equal(tool.message.durationMs, 42)
})

test('parse ignore les lignes invalides et les systèmes', () => {
  const text = [
    JSON.stringify(sessionHeader('id-2', 'd:\\X')),
    'pas du json',
    JSON.stringify(piEntry('message', null, { message: { role: 'system', content: '' } })),
    JSON.stringify(piUserEntry(null, 'bonjour'))
  ].join('\n')
  const parsed = parsePiSession(text)
  assert.deepEqual(parsed.messages, [{ role: 'user', content: 'bonjour' }])
  assert.equal(parsePiSession('rien'), undefined)
})

test('parse applique l’entrée compaction de pi et suit l’usage', () => {
  const user1 = piUserEntry(null, 'premier')
  const assistant1 = piAssistantEntry(user1.id, { text: 'réponse 1', usage: { prompt_tokens: 1234 } })
  const user2 = piUserEntry(assistant1.id, 'deuxième')
  const compaction = piEntry('compaction', user2.id, {
    summary: 'Résumé pi', firstKeptEntryId: user2.id, tokensBefore: 99999
  })
  const assistant2 = piAssistantEntry(compaction.id, { text: 'réponse 2', usage: { prompt_tokens: 77 } })
  const parsed = parsePiSession([
    sessionHeader('id-9', 'd:\\X'), user1, assistant1, user2, compaction, assistant2
  ].map(entry => JSON.stringify(entry)).join('\n'))
  assert.equal(parsed.messages.length, 3)
  assert.equal(parsed.messages[0].role, 'user')
  assert.equal(parsed.messages[0].content, SUMMARY_PREFIX + '\nRésumé pi')
  assert.deepEqual(parsed.messages[1], { role: 'user', content: 'deuxième' })
  assert.equal(parsed.messages[2].content, 'réponse 2')
  assert.equal(parsed.lastUsageInput, 77)
  assert.equal(parsed.messageIds.length, parsed.messages.length)
  assert.equal(parsed.messageIds[1], user2.id)
})

test('parse repart du résumé marqué dans l’historique', () => {
  const user1 = piUserEntry(null, 'vieux contexte')
  const assistant1 = piAssistantEntry(user1.id, { text: 'ok' })
  const summary = piUserEntry(assistant1.id, SUMMARY_PREFIX + '\nRésumé local')
  const assistant2 = piAssistantEntry(summary.id, { text: 'suite' })
  const parsed = parsePiSession([
    sessionHeader('id-10', 'd:\\X'), user1, assistant1, summary, assistant2
  ].map(entry => JSON.stringify(entry)).join('\n'))
  assert.equal(parsed.messages.length, 2)
  assert.equal(parsed.messages[0].content, SUMMARY_PREFIX + '\nRésumé local')
  assert.equal(parsed.messages[1].content, 'suite')
})

test('titres : les marqueurs [Image: …] et <t3_context> ne polluent plus le nom de session', () => {
  const content = [{
    type: 'text',
    text: 'peut tu renforcé les outils car parfois [Image: {5041E8EE-1111}.png; ref=image_abc] car on ça alors\n\n<t3_context version="1">\n<context kind="image" id="image_abc">\nname: x.png\n</context>\n</t3_context>'
  }, { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }]
  const title = titleFromContent(content)
  assert.equal(title, 'peut tu renforcé les outils car parfois  car on ça alors')
  assert.equal(titleFromContent('premier\nsecond'), 'premier')
  assert.equal(titleFromContent(''), '')
})

test('images : parser ne perd pas les blocs image et les conserve hors du texte', () => {
  const content = userContent('Regarde', [{ data: 'iVBORw0KGgo=', mimeType: 'image/png' }])
  const entry = piEntry('message', null, { message: { role: 'user', content, timestamp: 1 } })
  const parsed = parsePiSession([sessionHeader('id-11', 'd:\\X'), entry].map(e => JSON.stringify(e)).join('\n'))
  assert.equal(parsed.messages[0].content, 'Regarde')
  assert.deepEqual(parsed.messages[0].images, [{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }])
  const onlyImage = piUserEntry(null, '', [{ data: 'AAAA', mimeType: 'image/png' }])
  assert.deepEqual(onlyImage.message.content, [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }])
})

test('images : les instructions injectées par les anciennes versions sont retirées au chargement', () => {
  const suffix = '\n\nRead the attached image directly. Do not search for a file or run a script or tool to read it. If you cannot see the image, say so.'
  const entry = piEntry('message', null, {
    message: {
      role: 'user',
      content: userContent('supprime le pourcentage' + suffix, [{ data: 'iVBORw0KGgo=', mimeType: 'image/png' }]),
      timestamp: 1
    }
  })
  const parsed = parsePiSession([sessionHeader('id-12', 'd:\\X'), entry].map(e => JSON.stringify(e)).join('\n'))
  assert.equal(parsed.messages[0].content, 'supprime le pourcentage')
  assert.equal(parsed.messages[0].images.length, 1)
  const french = piEntry('message', null, {
    message: { role: 'user', content: [{ type: 'text', text: 'salut\n\nLis directement l’image jointe, sans chercher de fichier ni lancer de script ou d’outil pour la lire. Si tu ne vois pas l’image, signale-le.' }] }
  })
  const parsedFr = parsePiSession([sessionHeader('id-13', 'd:\\X'), french].map(e => JSON.stringify(e)).join('\n'))
  assert.equal(parsedFr.messages[0].content, 'salut')
})

test('Pi conserve le contexte total avec le cache et les tokens Think des deux API', () => {
  for (const [api, usage] of [
    ['openai-responses', { input_tokens: 90, output_tokens: 15, input_tokens_details: { cached_tokens: 30 }, output_tokens_details: { reasoning_tokens: 6 } }],
    ['openai-completions', { prompt_tokens: 90, completion_tokens: 15, prompt_tokens_details: { cached_tokens: 30 }, completion_tokens_details: { reasoning_tokens: 6 } }]
  ]) {
    const row = piAssistantEntry(null, { modelId: 'test', text: 'ok', usage, api })
    assert.equal(row.message.api, api)
    assert.equal(row.message.usage.input, 60)
    assert.equal(row.message.usage.cacheRead, 30)
    assert.equal(row.message.usage.reasoning, 6)
    assert.equal(row.message.usage.totalTokens, 105)
    const lines = [sessionHeader('test', 'd:\\test'), row].map(x => JSON.stringify(x)).join('\n')
    assert.equal(parsePiSession(lines).lastUsageInput, 90)
    assert.deepEqual(parsePiSession(lines).lastUsage, { modelId: 'test', input: 90, output: 15, used: 105 })
  }
})

test('la jauge compte le cache et la réflexion une seule fois et garde le modèle qui a émis le relevé', () => {
  const usage = { prompt_tokens: 14000, prompt_cache_hit_tokens: 3000, completion_tokens: 137,
    completion_tokens_details: { reasoning_tokens: 100 }, total_tokens: 14137 }
  const expected = { modelId: 'pi', input: 14000, output: 137, used: 14137 }
  assert.deepEqual(contextReading(usage, 'pi'), expected)
  assert.deepEqual(contextReading({ input: 10000, cacheRead: 3000, cacheWrite: 1000, output: 137 }, 'pi'), expected)
  const rows = [sessionHeader('test', '/project'), piAssistantEntry(null, { modelId: 'pi', text: 'ok', usage }),
    piEntry('model_change', null, { modelId: 'dsh' })]
  const read = () => parsePiSession(rows.map(m => JSON.stringify(m)).join('\n'))
  assert.deepEqual(read().lastUsage, expected)
  assert.equal(read().modelId, 'dsh')
  rows.push(piAssistantEntry(null, { modelId: 'dsh', text: 'suite' }))
  assert.equal(read().lastUsage, undefined)
  rows.push(piAssistantEntry(null, { modelId: 'pi', text: 'ok', usage }), piEntry('compaction', null, { summary: 'résumé' }))
  assert.equal(read().lastUsage, undefined)
})
