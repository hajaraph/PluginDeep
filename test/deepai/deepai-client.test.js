const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { messagesForModel } = require('../../src/agent/conversation.ts')
const {
  CHECK_IN_MIN_INTERVAL_MS, DeepAIClient, defaultEffort, detectMachineFingerprint, effortsForModel,
  isFreeModel, laneCandidates, machineFingerprint
} = require('../../src/deepai/deepai-client.ts')

const NONCE = 'a'.repeat(32)

function jsonResponse(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => (typeof payload === 'string' ? payload : JSON.stringify(payload)),
    json: async () => payload
  }
}

function sseResponse(frames) {
  const text = frames.map(frame => `data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n'
  return new Response(text, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

test('niveaux Think par famille : capacités Desktop, Max et Extra High seulement si supportés', () => {
  assert.deepEqual(effortsForModel({ reasoning: false }).map(e => e.id), [])
  assert.deepEqual(effortsForModel({ reasoning: true }).map(e => e.id),
    ['off', 'minimal', 'low', 'medium', 'high'])
  assert.deepEqual(
    effortsForModel({ reasoning: true, api: 'openai-responses' }).map(e => e.id),
    ['minimal', 'low', 'medium', 'high'])
  assert.deepEqual(effortsForModel({ id: 'muse-ember', reasoning: true }).map(e => e.id),
    ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(effortsForModel({ id: 'deepseek-v4.1-flash', reasoning: true }).map(e => e.id),
    ['off', 'low', 'high', 'max'])
  // DeepSeek V4.1 Flash 1017 comme Fast : mêmes niveaux
  assert.deepEqual(effortsForModel({ id: 'deepseek-v4.1-flash-fast', reasoning: true }).map(e => e.id),
    ['off', 'low', 'high', 'max'])
  // Nouveau modèle absent de la table : échelle implicite, jamais xhigh/max
  assert.deepEqual(effortsForModel({ id: 'nouveau-modele', reasoning: true }).map(e => e.id),
    ['off', 'minimal', 'low', 'medium', 'high'])
  // qwen : low et high (high mappé sur xhigh côté requête)
  assert.deepEqual(effortsForModel({ id: 'qwen-3.8-flash', reasoning: true }).map(e => e.id),
    ['low', 'high'])
  // mimo : off/high seulement
  assert.deepEqual(effortsForModel({ id: 'mimo-2.6-pro', reasoning: true }).map(e => e.id),
    ['off', 'high'])
  // claude fable : pas de off
  assert.deepEqual(effortsForModel({ id: 'claude-fable-5-2', reasoning: true }).map(e => e.id),
    ['minimal', 'low', 'medium', 'high'])
  assert.equal(defaultEffort({ reasoning: true }), 'medium')
  assert.equal(defaultEffort({ id: 'deepseek-v4.1-flash', reasoning: true }), 'high')
  assert.equal(defaultEffort({ id: 'deepseek-v4.1-flash-fast', reasoning: true }), 'high')
  // Snapshots datées (id stable, nom avec version) : mêmes efforts que le modèle de base
  assert.deepEqual(effortsForModel({ id: 'deepseek-v4.1-flash-1214', reasoning: true }).map(e => e.id),
    ['off', 'low', 'high', 'max'])
  assert.deepEqual(effortsForModel({ id: 'deepseek-v4.1-flash-fast-1017', reasoning: true }).map(e => e.id),
    ['off', 'low', 'high', 'max'])
  assert.equal(defaultEffort({ id: 'deepseek-v4.1-flash-1214', reasoning: true }), 'high')
  // Modèles renommés d'une même famille : le profil familial s'applique sans table d'ids
  assert.deepEqual(effortsForModel({ id: 'gpt-6.3-astra', reasoning: true }).map(e => e.id),
    ['off', 'low', 'medium', 'high'])
  for (const id of ['qwen-4-35b-a3b', 'qwen4-35b-a3b']) {
    assert.deepEqual(effortsForModel({ id, reasoning: true }).map(e => e.id), ['low', 'high'])
  }
  assert.deepEqual(effortsForModel({ id: 'glm-5.4', reasoning: true }).map(e => e.id),
    ['low', 'high'])
  assert.equal(isFreeModel({ theosPerRequest: '0' }), true)
  assert.equal(isFreeModel({ theosPerRequest: '12', premier: true }), false)
  assert.deepEqual(laneCandidates('8').slice(0, 3), ['8', '9', '10'])
  assert.equal(laneCandidates('8').at(-1), '2')
})

test('empreinte machine = sha256 de l’UUID en minuscules, surcharge par variable', async () => {
  const uuid = 'ABCDEF00-1234-5678-90AB-CDEF01234567'
  assert.equal(machineFingerprint(uuid), createHash('sha256').update(uuid.toLowerCase()).digest('hex'))
  assert.equal(machineFingerprint(''), '')
  assert.equal(await detectMachineFingerprint({ DEEPAI_MACHINE_ID: uuid }),
    createHash('sha256').update(uuid.toLowerCase()).digest('hex'))
})

test('liste les modèles et sonde une nouvelle lane sur 426', async () => {
  const lanesVues = []
  const fetchImpl = async (url, options) => {
    const lane = options.headers['X-DeepAI-Code-Theos']
    lanesVues.push(lane)
    assert.equal(options.headers['Api-Key'], 'cle-test')
    if (lane === '10') return jsonResponse(426, { error: { code: 'lane_version_unsupported', message: 'old' } })
    return jsonResponse(200, {
      data: [
        { id: 'modele-a', name: 'Modèle A', reasoning: true, contextWindow: 320000, maxTokens: 64000, theosPerRequest: '0', input: ['text', 'image'] },
        { id: 'modele-b', reasoning: false, theosPerRequest: '12', theosPerSecond: { input: '0.5', output: '1.2', bad: 3 } }
      ]
    })
  }
  const client = new DeepAIClient({ fetch: fetchImpl })
  client.setApiKey('cle-test')
  client.setMachine('f'.repeat(64))
  const models = await client.listModels()
  assert.equal(client.lane, '11')
  assert.deepEqual(models.map(m => m.id), ['modele-a', 'modele-b'])
  assert.equal(models[0].contextWindow, 320000)
  assert.equal(models[0].theosPerRequest, '0')
  assert.equal(models[1].theosPerSecond.input, '0.5')
  assert.equal(models[1].theosPerSecond.output, '1.2')
  assert.equal(models[1].theosPerSecond.bad, undefined)
  assert.ok(lanesVues.includes('10') && lanesVues.includes('11'))
})

test('Theos partage le relevé, respecte le délai et sépare les soldes des comptes', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const balances = [10, '7.5', null, 0, 15]
  let count = 0
  const client = new DeepAIClient({ fetch: async () => jsonResponse(200, {
    balance: balances[count++], check_in: { nonce: NONCE, seconds: 600 }
  }) })
  const refresh = () => client.ensureCheckIn(undefined, true)
  client.setApiKey('a')
  await Promise.all([refresh(), client.ensureCheckIn(), refresh()])
  assert.deepEqual(client.theosReading, { balance: 10, change: undefined, checkedAt: now })
  now += CHECK_IN_MIN_INTERVAL_MS - 1
  await refresh()
  assert.equal(count, 1)
  now++
  await refresh()
  assert.equal(client.theosReading.change, -2.5)
  now += CHECK_IN_MIN_INTERVAL_MS
  await refresh()
  assert.equal(client.theosReading.balance, 7.5)
  assert.equal(client.theosReading.stale, true)
  now += CHECK_IN_MIN_INTERVAL_MS
  await refresh()
  assert.deepEqual(client.theosReading, { balance: 0, change: -7.5, checkedAt: now })
  client.setApiKey('b')
  assert.equal(client.theosReading, undefined)
  await refresh()
  assert.deepEqual(client.theosReading, { balance: 15, change: undefined, checkedAt: now })
  client.setApiKey('')
  assert.equal(client.theosReading, undefined)
})

test('chat streamé : check-in /theos, en-têtes, texte + réflexion + usage', async () => {
  const appels = []
  const fetchImpl = async (url, options) => {
    appels.push({ url, options })
    if (url.endsWith('/theos')) {
      return jsonResponse(200, { balance: 10, granted: 10, check_in: { nonce: NONCE, seconds: 600 } })
    }
    if (url.endsWith('/chat/completions')) {
      return sseResponse([
        { choices: [{ delta: { reasoning_content: 'réflexion ' } }] },
        { choices: [{ delta: { content: 'Bonjour ' } }] },
        { choices: [{ delta: { content: 'le monde' }, finish_reason: 'stop' }], usage: { total_tokens: 12 } }
      ])
    }
    throw new Error('URL inattendue ' + url)
  }
  const client = new DeepAIClient({ fetch: fetchImpl })
  client.setApiKey('cle-test')
  client.setMachine('f'.repeat(64))

  const morceaux = []
  const reflexion = []
  const result = await client.chat({
    model: { id: 'modele-a', reasoning: true },
    effort: 'high',
    messages: [{ role: 'user', content: 'Dis bonjour' }],
    onText: delta => morceaux.push(delta),
    onReasoning: delta => reflexion.push(delta)
  })
  assert.equal(result.text, 'Bonjour le monde')
  assert.equal(result.reasoning, 'réflexion ')
  assert.deepEqual(reflexion, ['réflexion '])
  assert.deepEqual(morceaux, ['Bonjour ', 'le monde'])
  assert.equal(result.usage.total_tokens, 12)

  const theos = appels.find(a => a.url.endsWith('/theos'))
  const chat = appels.find(a => a.url.endsWith('/chat/completions'))
  assert.ok(theos && chat)
  assert.match(theos.options.headers['X-DeepAI-Code-Beacon'] || '', /v=0\.3\.52;up=\d+;pi=0/)
  assert.equal(chat.options.headers['Api-Key'], 'cle-test')
  assert.equal(chat.options.headers['X-DeepAI-Code-Machine'], 'f'.repeat(64))
  const body = JSON.parse(chat.options.body)
  assert.equal(body.model, 'modele-a')
  assert.equal(body.reasoning_effort, 'high')
  assert.equal(body.stream, true)
  assert.equal(body.messages[0].role, 'system')

  // Deuxième appel : le nonce du premier /theos doit être renvoyé (accusé de réception).
  // On force l’intervalle en attendant le rythme minimal via un nouvel appel direct /theos.
  await client.theos()
  const secondTheos = appels.filter(a => a.url.endsWith('/theos')).at(-1)
  assert.equal(secondTheos.options.headers['X-DeepAI-Code-Check-In'], NONCE)
})

test('Max est envoyé nativement à Muse Ember et converti en xhigh pour DeepSeek', async () => {
  const bodies = []
  const client = new DeepAIClient({
    fetch: async (url, options) => url.endsWith('/theos') ?
      jsonResponse(200, {}) : (bodies.push(JSON.parse(options.body)), sseResponse([{ choices: [{ delta: { content: 'OK' } }] }]))
  })
  for (const model of [{ id: 'muse-ember', reasoning: true }, { id: 'deepseek-v4.1-flash', reasoning: true }]) {
    await client.chat({ model, effort: 'max', messages: [{ role: 'user', content: 'salut' }] })
  }
  assert.deepEqual(bodies.map(body => body.reasoning_effort), ['max', 'xhigh'])
})

test('400 « forme rejetée » :second essai avec le corps au format Desktop', async () => {
  let chats = 0
  const corps = []
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/theos')) return jsonResponse(200, { check_in: { nonce: NONCE, seconds: 600 } })
    chats += 1
    corps.push(JSON.parse(options.body))
    if (chats === 1) return jsonResponse(400, { error: { code: 'invalid_request_error', message: 'This request cannot be accepted.' } })
    return sseResponse([{ choices: [{ delta: { content: 'OK' } }] }])
  }
  const client = new DeepAIClient({ fetch: fetchImpl })
  client.setApiKey('cle-test')
  const result = await client.chat({
    model: { id: 'modele-a', reasoning: true },
    effort: 'low',
    messages: [{ role: 'user', content: 'salut' }]
  })
  assert.equal(chats, 2)
  assert.equal(result.text, 'OK')
  assert.equal(corps[1].messages[0].role, 'system')
  assert.equal(corps[1].reasoning_effort, 'low')
})

test('erreur sociale : le code remonte tel quel pour un message clair', async () => {
  const fetchImpl = async (url) => {
    if (url.endsWith('/theos')) return jsonResponse(200, { check_in: { nonce: NONCE, seconds: 600 } })
    return jsonResponse(403, { error: { code: 'social_login_required', message: 'Google or Apple required' } })
  }
  const client = new DeepAIClient({ fetch: fetchImpl })
  client.setApiKey('cle-test')
  await assert.rejects(
    client.chat({ model: 'modele-a', messages: [{ role: 'user', content: 'salut' }] }),
    error => error.status === 403 && error.code === 'social_login_required')
})

test('outils : tool_calls streamés assemblés, corps avec tools et historiques transmis', async () => {
  const corps = []
  let chats = 0
  const tools = [{
    type: 'function',
    function: { name: 'read_file', description: 'Lire un fichier', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }
  }]
  const fetchImpl = async (url, options) => {
    if (url.endsWith('/theos')) return jsonResponse(200, { check_in: { nonce: NONCE, seconds: 600 } })
    chats += 1
    corps.push(JSON.parse(options.body))
    if (chats === 1) {
      return sseResponse([
        { choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"a.js"}' } }] }, finish_reason: 'tool_calls' }] }
      ])
    }
    return sseResponse([{ choices: [{ delta: { content: 'Fichier lu.' }, finish_reason: 'stop' }] }])
  }
  const client = new DeepAIClient({ fetch: fetchImpl })
  client.setApiKey('cle-test')
  const first = await client.chat({
    model: { id: 'modele-a', reasoning: true }, tools,
    messages: [{ role: 'user', content: 'Lis a.js' }]
  })
  assert.equal(first.toolCalls.length, 1)
  assert.equal(first.toolCalls[0].id, 'call_1')
  assert.equal(first.toolCalls[0].name, 'read_file')
  assert.equal(first.toolCalls[0].arguments, '{"path":"a.js"}')
  assert.equal(corps[0].tool_choice, 'auto')
  assert.equal(corps[0].parallel_tool_calls, true)
  assert.equal(corps[0].tools[0].function.name, 'read_file')

  const history = [
    { role: 'user', content: 'Lis a.js' },
    {
      role: 'assistant', content: '', reasoning_content: 'je lis',
      tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'read_file', arguments: '{"path":"a.js"}' } }]
    },
    { role: 'tool', tool_call_id: 'call_1', content: '1| salut' }
  ]
  const second = await client.chat({ model: { id: 'modele-a', reasoning: true }, tools, messages: history })
  assert.equal(second.text, 'Fichier lu.')
  const sent = corps[1].messages
  const assistant = sent.find(m => Array.isArray(m.tool_calls))
  assert.ok(assistant)
  assert.equal(assistant.reasoning_content, 'je lis')
  assert.equal(assistant.tool_calls[0].function.name, 'read_file')
  const tool = sent.find(m => m.role === 'tool')
  assert.equal(tool.tool_call_id, 'call_1')
  assert.equal(tool.content, '1| salut')
})

test('images : envoyées en image_url aux modèles multimodaux, jamais aux autres', async () => {
  const bodies = []
  const client = new DeepAIClient({
    fetch: async (url, options) => url.endsWith('/theos') ?
      jsonResponse(200, {}) : (bodies.push(JSON.parse(options.body)), sseResponse([{ choices: [{ delta: { content: 'OK' } }] }]))
  })
  const image = { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }
  const user = { role: 'user', content: 'Regarde', images: [image] }
  await client.chat({ model: { id: 'm1', reasoning: true, input: ['text', 'image'] }, messages: [user] })
  await client.chat({ model: { id: 'm1', reasoning: true, input: ['text'] }, messages: [user] })
  await client.chat({ model: { id: 'm1', reasoning: true, input: ['text', 'image'] }, messages: [user], tools: [{ type: 'function', function: { name: 'f', parameters: {} } }] })
  const multimodal = bodies[0].messages.find(m => m.role === 'user')
  assert.deepEqual(multimodal.content, [
    { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
    { type: 'text', text: 'Regarde' }
  ])
  assert.equal(bodies[1].messages.find(m => m.role === 'user').content, 'Regarde')
  // Le fallback Desktop conserve les images.
  const stripped = bodies[2]
  assert.ok(Array.isArray(stripped.messages.find(m => m.role === 'user').content))
})

test('images Responses API : input_image en data URL', async () => {
  const bodies = []
  const client = new DeepAIClient({
    fetch: async (url, options) => url.endsWith('/theos') ?
      jsonResponse(200, {}) : (bodies.push(JSON.parse(options.body)), sseResponse([{ type: 'response.output_text.delta', delta: 'OK' }]))
  })
  await client.chat({
    model: { id: 'm1', reasoning: true, input: ['text', 'image'], api: 'openai-responses' },
    messages: [
      { role: 'system', content: 'Contexte AGENTS.md' },
      { role: 'system', content: '<available_skills/>' },
      { role: 'user', content: 'Lis', images: [{ data: 'AAAA', mimeType: 'image/jpeg' }] }
    ]
  })
  const body = bodies[0]
  const user = body.input.find(item => item.role === 'user')
  assert.equal(body.instructions, 'Contexte AGENTS.md\n\n<available_skills/>')
  assert.equal(body.input.length, 1)
  assert.deepEqual(user.content, [
    { type: 'input_image', detail: 'auto', image_url: 'data:image/jpeg;base64,AAAA' },
    { type: 'input_text', text: 'Lis' }
  ])
})

test('un résultat image passe de Pi à DSH et Responses après le bloc des outils', async () => {
  const history = [
    { role: 'user', content: 'Lis' },
    { role: 'assistant', modelId: 'pi', reasoning_content: 'pi-meta', content: '',
      tool_calls: [{ id: 'r1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'r1', content: 'logo.png', images: [{ data: 'iVBORw0KGgo=', mimeType: 'image/png' }] }
  ]
  const bodies = []
  const client = mockStream(body => {
    bodies.push(body)
    return sseResponse(body.input ? [{ type: 'response.output_text.delta', delta: 'OK' }] : [{ choices: [{ delta: { content: 'OK' } }] }])
  })
  for (const model of [{ id: 'deepseek-v4.1-flash', input: ['image'] }, { id: 'gpt-6', input: ['image'], api: 'openai-responses' }]) {
    await client.chat({ model, messages: messagesForModel(history, model) })
  }
  const url = 'data:image/png;base64,iVBORw0KGgo='
  assert.doesNotMatch(JSON.stringify(bodies), /pi-meta/)
  const [assistant, result, images] = bodies[0].messages.slice(-3)
  assert.equal(assistant.reasoning_content, '')
  assert.equal(result.tool_call_id, 'r1')
  assert.equal(images.content[0].image_url.url, url)
  const [call, output, user] = bodies[1].input.slice(-3)
  assert.equal(call.call_id, 'r1')
  assert.equal(output.call_id, call.call_id)
  assert.equal(output.output, 'logo.png')
  assert.equal(user.content[0].image_url, url)
})

function mockStream(reply) {
  return new DeepAIClient({
    fetch: async (url, opts) => url.endsWith('/theos') ? jsonResponse(200, {}) : reply(JSON.parse(opts.body))
  })
}

test('SSE : CRLF, CR, LF et UTF-8 découpés octet par octet', async () => {
  for (const eol of ['\r\n', '\r', '\n']) {
    const data = [': ok', 'data: {"choices":', 'data: [{"delta":{"content":"été 🎈"}}]}', '', 'data: [DONE]', '', ''].join(eol)
    const client = mockStream(body => {
      assert.equal(body.max_completion_tokens, 200)
      assert.equal(body.temperature, 0)
      return new Response(new ReadableStream({
        start(controller) {
          for (const byte of Buffer.from(data)) controller.enqueue(Uint8Array.of(byte))
          controller.close()
        }
      }))
    })
    const result = await client.chat({ model: 'test', maxTokens: 200, temperature: 0 })
    assert.equal(result.text, 'été 🎈')
  }
})

test('SSE : erreurs, sortie vide, arguments invalides et flux interrompu', async () => {
  for (const [response, code] of [
    [sseResponse([]), 'empty_response'],
    [sseResponse(['{']), 'invalid_stream'],
    [sseResponse([{ error: { code: 'session_busy' } }]), 'session_busy'],
    [sseResponse([{ choices: [{ delta: { tool_calls: [{ function: { arguments: '{}' } }] } }] }]), 'unnamed_tool_call'],
    [sseResponse([{ choices: [{ delta: { tool_calls: [{ function: { name: 'read_file', arguments: '{"path":' } }] } }] }]), 'invalid_tool_arguments'],
    [new Response('data: {"choices":[{"delta":{"content":"début"}}]}\n\n'), 'invalid_stream']
  ]) {
    await assert.rejects(mockStream(() => response).chat({ model: 'test' }), { code })
  }
  const failed = mockStream(() => sseResponse([{ type: 'response.failed', response: { error: { code: 'email_unverified' } } }]))
  await assert.rejects(failed.chat({ model: { id: 'test', api: 'openai-responses' } }), { code: 'email_unverified' })
})

test('aucun appel exécuté après une limite de sortie ou un filtrage', async () => {
  for (const finish of ['length', 'content_filter']) {
    const client = mockStream(() => sseResponse([{ choices: [{
      delta: { content: 'début', tool_calls: [{ function: { name: 'test', arguments: '{}' } }] }, finish_reason: finish
    }] }]))
    const result = await client.chat({ model: 'test' })
    assert.equal(result.text, 'début')
    assert.equal(result.finish, finish)
    assert.deepEqual(result.toolCalls, [])
    const api = mockStream(() => sseResponse([
      { type: 'response.output_item.added', item: { type: 'function_call', name: 'test' } },
      { type: 'response.incomplete', response: { incomplete_details: { reason: finish === 'length' ? 'max_output_tokens' : finish } } }
    ]))
    const partial = await api.chat({ model: { id: 'test', api: 'openai-responses' } })
    assert.equal(partial.finish, finish)
    assert.deepEqual(partial.toolCalls, [])
  }
})

test('Responses : résumé et appels parallèles avec arguments fragmentés ou complets', async () => {
  const item = { type: 'function_call', name: 'test', call_id: 'a', arguments: '{"n":1}' }
  const client = mockStream(body => {
    assert.equal(body.parallel_tool_calls, true)
    assert.equal(body.max_output_tokens, 123)
    return sseResponse([
      { type: 'response.reasoning_summary_text.delta', delta: 'résumé' },
      { type: 'response.output_item.added', output_index: 0, item },
      { type: 'response.function_call_arguments.delta', output_index: 0, delta: '{"n":' },
      { type: 'response.function_call_arguments.delta', output_index: 0, delta: '1}' },
      { type: 'response.function_call_arguments.done', output_index: 0, arguments: item.arguments },
      { type: 'response.output_item.done', output_index: 0, item },
      { type: 'response.output_item.done', output_index: 1, item: { ...item, call_id: 'b' } },
      { type: 'response.completed', response: { usage: { input_tokens: 10 } } }
    ])
  })
  const result = await client.chat({
    model: { id: 'test', api: 'openai-responses' }, tools: [{ function: { name: 'test' } }], maxTokens: 123
  })
  assert.equal(result.reasoning, 'résumé')
  assert.equal(result.usage.input_tokens, 10)
  assert.deepEqual(result.toolCalls.map(call => [call.id, call.arguments]), [['a', '{"n":1}'], ['b', '{"n":1}']])
})

test('session occupée : délai du fournisseur, sans rejouer un flux déjà commencé', async () => {
  let attempts = 0
  const client = new DeepAIClient({
    maxRetries: 2, baseDelayMs: 1,
    fetch: async () => {
      attempts++
      if (attempts === 1) return new Response('{"code":"session_busy"}', { status: 409, headers: { 'retry-after': '0' } })
      return sseResponse([{ choices: [{ delta: { content: 'texte' } }] }, { error: { code: 'session_busy' } }])
    }
  })
  await assert.rejects(client.chat({ model: 'test' }), { code: 'session_busy' })
  assert.equal(attempts, 2)
})

test('quota réseau : préserve la date de renouvellement et ne réessaie pas', async () => {
  let attempts = 0
  const refresh = '2030-01-02T00:00:00.000Z'
  const client = new DeepAIClient({
    maxRetries: 2, baseDelayMs: 1,
    fetch: async () => {
      attempts++
      return jsonResponse(429, { error: { code: 'network_bound' }, refresh_at: refresh })
    }
  })
  await assert.rejects(client.chat({ model: 'test' }), error => error.refreshAt.toISOString() === refresh)
  assert.equal(attempts, 1)
})
