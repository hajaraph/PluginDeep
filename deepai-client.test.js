const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const {
  DeepAIClient, defaultEffort, detectMachineFingerprint, effortsForModel,
  isFreeModel, laneCandidates, machineFingerprint
} = require('./deepai-client')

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

test('niveaux Think par modèle : capacités Desktop, Max et Extra High seulement si supportés', () => {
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
  assert.equal(defaultEffort({ reasoning: true }), 'medium')
  assert.equal(defaultEffort({ id: 'deepseek-v4.1-flash', reasoning: true }), 'high')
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
      jsonResponse(200, {}) : (bodies.push(JSON.parse(options.body)), sseResponse([]))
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
