const { test } = require('node:test')
const assert = require('node:assert/strict')
const { Chat } = require('./chat')
const { rpc } = require('./rpc')
const { projectFiles, fileReference, resolveMention, resolveFolderMention, readSkill, compose, displayText } = require('./composer')

test('une mention de dossier conserve son chemin et son type après envoi', async () => {
  const message = compose('Lis @media', new Set(), new Map(), __dirname, new Set(['media']))
  assert.deepEqual(message.paths, ['media/'])
  const refs = []
  displayText(message.text, undefined, refs, __dirname)
  assert.equal(refs[0].folder, true)
  assert.equal(refs[0].path, 'media')
  assert.ok(await resolveFolderMention(__dirname, refs[0].path))
  assert.equal(await resolveFolderMention(__dirname, 'rpc.js'), undefined)
  assert.equal(await resolveFolderMention(__dirname, '../'), undefined)
})
const { reverseEdits, captureFiles } = require('./changes')
const { markdownFileLink } = require('./markdown')
const { reviewHtml } = require('./review')

const project = { id: 'demo', workspaceRoot: 'D:/Demo', defaultModelSelection: { instanceId: 'deepai', model: 'test' } }
const thread = { id: 't1', projectId: project.id, status: 'idle' }

function setup(threads, storage = new Map(), locale = 'fr') {
  const streams = {}
  const calls = []
  const changes = []
  const chat = new Chat({
    subscribe(tag, input, handle) {
      streams[tag] = handle
      return () => delete streams[tag]
    },
    async call(tag, command) {
      calls.push(command)
      return { sequence: calls.length }
    }
  }, 'd:/demo', {
    get: key => storage.get(key),
    async update(key, value) { storage.set(key, structuredClone(value)) }
  }, data => changes.push(data), undefined, locale)
  chat.start()
  chat.shell({ kind: 'snapshot', snapshot: { projects: [project], threads } })
  return { chat, streams, calls, changes }
}

test('joint une image seule au même message et refuse les formats non pris en charge', async () => {
  const { chat, streams, calls, changes } = setup([thread])
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { messages: [] } })
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  const saved = { type: 'image', id: 'img1', name: 'image.png', mimeType: 'image/png', sizeBytes: 68 }
  chat.client.call = async (tag, payload) => {
    calls.push({ tag, ...payload })
    return { attachments: [saved] }
  }
  await chat.send('', 'data:image/svg+xml;base64,YQ==')
  assert.equal(calls.length, 0)
  await chat.send('', image)
  assert.equal(calls[0].tag, 'assets.persistChatAttachments')
  assert.equal(calls[0].attachments[0].dataUrl, image)
  assert.equal(calls[1].messageId, calls[0].messageId)
  assert.equal(calls[1].threadId, thread.id)
  assert.equal(calls[1].type, 'message.dispatch')
  assert.deepEqual(calls[1].attachments, [saved])
  assert.match(calls[1].text, /directement l’image/)
  const [row] = chat.rows([{ ...calls[1], role: 'user' }])
  assert.equal(row.text, '')
  assert.equal(row.imageHint, calls[1].text)
  await chat.previewImage(saved.id)
  assert.deepEqual(changes.at(-1).preview, { id: saved.id, dataUrl: image })
  assert.equal(calls.length, 2)
  await chat.send('Décris la capture', image)
  assert.equal(chat.rows([{ ...calls[3], role: 'user' }])[0].text, 'Décris la capture')
  assert.doesNotMatch(calls[3].text, /data:image|image\.png/)
  saved.sizeBytes++
  await chat.send('Test', image)
  assert.equal(calls.length, 5)
  assert.equal(changes.at(-2).error, 'Impossible de joindre l’image.')
})

test('restaure les aperçus du fil depuis le serveur local uniquement', async t => {
  const { chat, changes } = setup([thread])
  chat.origin = 'http://127.0.0.1:3123'
  const image = { type: 'image', name: 'capture.png', mimeType: 'image/png', id: 'img', sizeBytes: 3 }
  const [row] = chat.rows([{ text: 'test', role: 'user', attachments: [image] }])
  assert.deepEqual(row.images, [{ id: 'img', name: 'capture.png' }])
  let relativeUrl = 'https://example.org/img'
  const requests = []
  chat.client.call = async (tag, payload) => {
    requests.push({ tag, ...payload })
    return { relativeUrl }
  }
  const read = t.mock.method(global, 'fetch', async () => new Response(Buffer.from('png')))
  await chat.previewImage('autre')
  await chat.previewImage('img')
  assert.equal(requests.length, 1)
  assert.equal(read.mock.callCount(), 0)
  relativeUrl = '/image'
  await chat.previewImage('img')
  assert.equal(requests[1].tag, 'assets.createUrl')
  assert.equal(requests[1].resource.attachmentId, 'img')
  assert.equal(read.mock.calls[0].arguments[0].href, chat.origin + relativeUrl)
  assert.deepEqual(changes.at(-1).preview, { id: 'img', dataUrl: 'data:image/png;base64,cG5n' })
  chat.select(null)
  await chat.previewImage('img')
  assert.equal(requests.length, 2)
})

test('la consigne anglaise accompagne uniquement les images et reste lisible après changement de langue', async () => {
  const { chat, streams, calls } = setup([thread], new Map(), 'en-US')
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { messages: [] } })
  assert.match(chat.imageHint, /^Read the attached image/)
  await chat.send('Explain this')
  assert.equal(calls[0].text, 'Explain this')
  const fr = setup([thread]).chat
  const [row] = fr.rows([{ role: 'user', text: 'Explain this\n\n' + chat.imageHint, attachments: [{ type: 'image', id: 'a' }] }])
  assert.equal(row.text, 'Explain this')
  assert.equal(row.imageHint, chat.imageHint)
})

test('les messages affichent le Markdown sans interpréter HTML et liens dangereux', () => {
  const { chat } = setup([])
  const text = [
    '## Architecture', '', '**Hôte** et `webview`', '',
    '| Fichier | Rôle |', '| --- | --- |', '| chat.js | Interface |', '',
    '> Citation', '', '- Étape', '', '```js', 'const answer = 42', '```', '',
    '<img src=x onerror=alert(1)>', '![image](https://example.com/image.png)',
    '[lien dangereux](javascript:alert(1))', '[lien sûr](https://example.com)'
  ].join('\n')
  const [reply] = chat.rows([{ id: 'answer', role: 'assistant', text }])
  assert.match(reply.markdownHtml, /<h2>Architecture<\/h2>/)
  assert.match(reply.markdownHtml, /<table>/)
  assert.match(reply.markdownHtml, /<blockquote>/)
  assert.match(reply.markdownHtml, /<ul>/)
  assert.match(reply.markdownHtml, /<pre><code class="language-js">/)
  assert.deepEqual(chat.blocks.get('answer'), ['const answer = 42'])
  assert.match(reply.markdownHtml, /&lt;img/)
  assert.doesNotMatch(reply.markdownHtml, /<img\b/i)
  assert.doesNotMatch(reply.markdownHtml, /<a\b[^>]*href="javascript:/i)
  assert.match(reply.markdownHtml, /href="https:\/\/example\.com"/)
  const [prompt] = chat.rows([{ id: 'prompt', role: 'user', text: '## Ma demande\n\n**important**' }])
  assert.match(prompt.markdownHtml, /<h2>Ma demande<\/h2>/)
  assert.match(prompt.markdownHtml, /<strong>important<\/strong>/)
})

test('conserve les blocs texte et Markdown à copier sans inclure les balises HTML', () => {
  const { chat } = setup([])
  const text = ['```text', 'feat(chat): afficher <texte>', '', '- A & B', '```', '', '```md', '# Titre', '```'].join('\n')
  const [row] = chat.rows([{ id: 'm', role: 'assistant', text }])
  assert.match(row.markdownHtml, /language-text/)
  assert.match(row.markdownHtml, /language-md/)
  assert.deepEqual(chat.blocks.get('m'), ['feat(chat): afficher <texte>\n\n- A & B', '# Titre'])
  chat.select(null)
  assert.equal(chat.blocks.size, 0)
})

test('affiche les tâches imbriquées, les alertes et les alignements sans style en ligne', () => {
  const { chat } = setup([])
  const text = [
    '- [x] **Terminé**', '  - [ ] À faire', '- [X] \x60ok\x60', '- Ordinaire', '',
    '> [!WARNING]', '> **Attention**', '', '> Citation', '',
    '| Nom | Statut | Total |', '| :--- | :---: | ---: |', '| Exemple | OK | 35 |',
    '', 'Première ligne', 'Deuxième ligne', '', '~~~text', '- [x] source', '> [!TIP]', '~~~'
  ].join('\n')
  const [row] = chat.rows([{ id: 'md', role: 'assistant', text }])
  assert.equal(row.markdownHtml.match(/data-task="done"/g).length, 2)
  assert.match(row.markdownHtml, /<li data-task="open">À faire/)
  assert.match(row.markdownHtml, /<li>Ordinaire<\/li>/)
  assert.match(row.markdownHtml, /<blockquote data-alert="warning">\s*<p><strong>Attention/)
  assert.match(row.markdownHtml, /<blockquote>\s*<p>Citation/)
  assert.match(row.markdownHtml, /<th data-align="center">Statut/)
  assert.match(row.markdownHtml, /<td data-align="right">35/)
  assert.doesNotMatch(row.markdownHtml, /style=/)
  assert.match(row.markdownHtml, /Première ligne<br>\nDeuxième ligne/)
  assert.deepEqual(chat.blocks.get('md'), ['- [x] source\n> [!TIP]'])
  assert.equal(chat.replies.get('md'), text)
})

test('les liens automatiques distinguent le Web, les fichiers et les schémas interdits', () => {
  const { chat } = setup([])
  const text = 'Voir https://example.org/a?x=1&y=2, rpc.js et [test](chat.js#L42). ' +
    '[a](command:action) [b](data:image/png;base64,YQ==) [c](file:///tmp/f.txt) \x60https://example.org/code\x60'
  const [row] = chat.rows([{ role: 'assistant', text }])
  assert.equal(row.markdownHtml.match(/<a href=/g).length, 2)
  assert.match(row.markdownHtml, /href="https:\/\/example.org\/a\?x=1&amp;y=2"/)
  assert.match(row.markdownHtml, /href="chat.js#L42"/)
  assert.deepEqual(markdownFileLink('./src/a%20b.js#L42'), { path: 'src/a b.js', line: 42 })
  for (const href of ['#title', '%2e%2e/config', 'sub/../../x', '/abs', 'file:///a', 'D:/a', 'https://example.org', '%', 'x%00.js']) {
    assert.equal(markdownFileLink(href), undefined)
  }
})

test('colore le code terminé sans modifier la copie ni interpréter les balises', () => {
  const { chat } = setup([])
  const code = 'const x = "<img src=x>"'
  const text = ['~~~js', code, '~~~', '', '~~~unknown', '<button>ok</button>', '~~~'].join('\n')
  const message = { id: 'stream', role: 'assistant', text }
  const [partial] = chat.rows([{ ...message, streaming: true }])
  assert.doesNotMatch(partial.markdownHtml, /hljs-/)
  assert.equal(chat.replies.has('stream'), false)
  const [final] = chat.rows([message])
  assert.match(final.markdownHtml, /class="hljs-keyword">const/)
  assert.match(final.markdownHtml, /&lt;img src=x&gt;/)
  assert.doesNotMatch(final.markdownHtml, /<img|<button/)
  assert.deepEqual(chat.blocks.get('stream'), [code, '<button>ok</button>'])
  assert.equal(chat.replies.get('stream'), text)
  chat.select(null)
  assert.equal(chat.replies.size, 0)
})

function configure(streams, fields = {}) {
  const options = [{ id: 'low', label: 'Low', isDefault: true }, { id: 'max', label: 'Max' }]
  const providers = ['deepai', 'codex'].map((instanceId, i) => ({
    instanceId, enabled: true, displayName: instanceId, ...fields,
    models: [
      { slug: 'test', name: 'Test', capabilities: { optionDescriptors: [
        { id: i ? 'reasoningEffort' : 'thinking', type: 'select', options }
      ] } },
      { slug: 'simple', name: 'Simple' }
    ]
  }))
  streams.subscribeServerConfig({ config: { providers } })
}

test('les réglages Desktop du projet priment sur les préférences locales dès la création du fil', async () => {
  const storage = new Map([['defaults:d:\\demo', { modelSelection: project.defaultModelSelection, runtimeMode: 'full-access' }]])
  const { chat, streams, changes, calls } = setup([], storage)
  configure(streams)
  assert.equal(chat.mode, 'full-access')
  const selection = { instanceId: 'codex', model: 'test', options: [{ id: 'reasoningEffort', value: 'max' }] }
  streams.subscribeServerConfig({ type: 'settingsUpdated', payload: { settings: {
    defaultModelSelection: { instanceId: 'deepai', model: 'simple' }, defaultRuntimeMode: 'auto',
    projectSettingsOverrides: { demo: { defaultModelSelection: selection, defaultRuntimeMode: 'approval-required' } }
  } } })
  assert.equal(changes.at(-1).state.effort, 'Max')
  assert.equal(chat.mode, 'approval-required')
  assert.equal(calls.length, 0)
  await chat.send('Bonjour')
  assert.equal(calls[0].runtimeMode, 'approval-required')
  assert.deepEqual(calls.map(call => call.modelSelection), [selection, selection])
})

test('un fil existant conserve ses réglages et le bouton + reprend les valeurs globales de Desktop', async () => {
  const { chat, streams, calls } = setup([{ ...thread, modelSelection: project.defaultModelSelection, runtimeMode: 'approval-required' }])
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { messages: [] } })
  configure(streams)
  const model = { instanceId: 'codex', model: 'simple' }
  const settings = { projectSettingsFolded: true, defaultModelSelection: model, defaultRuntimeMode: 'full-access' }
  streams.subscribeServerConfig({ type: 'snapshot', config: { settings } })
  assert.deepEqual(chat.model, project.defaultModelSelection)
  assert.equal(chat.mode, 'approval-required')
  chat.newThread()
  assert.deepEqual(chat.model, model)
  assert.equal(chat.mode, 'full-access')
  await chat.setMode('approval-required')
  streams.subscribeServerConfig({ type: 'settingsUpdated', payload: { settings: {
    ...settings, defaultModelSelection: project.defaultModelSelection, defaultRuntimeMode: 'auto'
  } } })
  assert.deepEqual(chat.model, project.defaultModelSelection)
  assert.equal(chat.mode, 'approval-required')
  chat.newThread()
  assert.equal(chat.mode, 'auto')
  assert.equal(calls.length, 0)
})

test('les modèles indisponibles et les autorisations incompatibles ne sont pas appliqués', async () => {
  const { chat, streams } = setup([])
  configure(streams, { supportedRuntimeModes: ['approval-required', 'auto'] })
  const global = { instanceId: 'deepai', model: 'simple' }
  const settings = { defaultModelSelection: global, defaultRuntimeMode: 'auto', projectSettingsOverrides: {
    demo: { defaultModelSelection: { instanceId: 'absent', model: 'absent' }, defaultRuntimeMode: 'full-access' }
  } }
  streams.subscribeServerConfig({ config: { settings } })
  assert.deepEqual(chat.model, global)
  assert.equal(chat.mode, 'approval-required')
  await chat.setModel({ instanceId: 'codex', model: 'simple' })
  streams.subscribeServerConfig({ payload: { settings: { ...settings, projectSettingsOverrides: {} } } })
  assert.equal(chat.model.instanceId, 'codex')
  assert.equal(chat.mode, 'auto')
  chat.folder = 'D:/Autre'
  chat.select(null)
  assert.deepEqual(chat.model, global)
  assert.equal(chat.mode, 'auto')
})

test('sans réglages Desktop un nouveau fil conserve modèle, réflexion et accès complet sans copier ni renvoyer l’historique', async () => {
  const modelSelection = { instanceId: 'codex', model: 'test', options: [{ id: 'reasoningEffort', value: 'max' }] }
  const { chat, streams, changes, calls } = setup([{ ...thread, modelSelection, runtimeMode: 'full-access' }])
  configure(streams)
  const receive = streams['orchestration.subscribeThread']
  const item = { type: 'dynamic_tool', toolName: 'mcp__deepai-code__deepai_thread_read', id: 'a', runId: 'r', input: 'private' }
  receive({ kind: 'snapshot', projection: { messages: [], turnItems: [{ ...item, status: 'failed' }] } })
  assert.notEqual(changes.at(-2).activities[0].label, 'Historique consulté')
  receive({ kind: 'event', event: { type: 'turn-item.updated', payload: { ...item, status: 'completed' } } })
  assert.equal(changes.at(-1).activities[0].label, 'Historique consulté')
  chat.newThread()
  assert.equal(calls.length, 0)
  assert.equal(chat.mode, 'full-access')
  assert.equal(chat.history().length, 1)
  assert.equal(changes.at(-1).state.effort, 'Max')
  await chat.send('salut toi')
  assert.equal(chat.mode, 'full-access')
  assert.deepEqual(chat.model, modelSelection)
  assert.deepEqual(calls.map(c => c.type), ['thread.create', 'message.dispatch'])
  assert.notEqual(calls[0].threadId, thread.id)
  assert.equal(calls[0].runtimeMode, 'full-access')
  assert.deepEqual(calls[1].modelSelection, modelSelection)
  assert.equal(calls[1].text, 'salut toi')
  assert.equal(calls[1].context, undefined)
})

test('le modèle et sa réflexion suivent le nouveau fil puis chaque envoi', async () => {
  const { chat, calls, streams, changes } = setup([])
  configure(streams)
  assert.equal(changes.at(-1).state.effort, 'Low')
  const selection = { instanceId: 'codex', model: 'test' }
  await chat.setModel(selection)
  await chat.setModel({ ...selection, effort: 'max' })
  assert.equal(changes.at(-1).state.effort, 'Max')
  await chat.send('Bonjour')
  for (const call of calls) assert.deepEqual(call.modelSelection, { ...selection, options: [{ id: 'reasoningEffort', value: 'max' }] })
})

test('les accès du brouillon sont filtrés et conservés dans le projet', async () => {
  const { chat, streams, calls, changes } = setup([])
  configure(streams, { supportedRuntimeModes: ['approval-required', 'auto'] })
  assert.deepEqual(changes.at(-1).state.modes, ['approval-required', 'auto'])
  await chat.setMode('full-access')
  assert.equal(chat.mode, 'approval-required')
  await chat.setMode('auto')
  assert.equal(chat.mode, 'auto')
  await chat.send('Test')
  assert.equal(calls[0].runtimeMode, 'auto')
  chat.select(null)
  assert.equal(chat.mode, 'auto')
  chat.folder = 'D:/Autre'
  chat.select(null)
  assert.equal(chat.mode, 'approval-required')
})

test('les choix survivent au redémarrage et respectent les capacités et le retour à Demander', async () => {
  const storage = new Map()
  const first = setup([], storage)
  configure(first.streams)
  const model = { instanceId: 'codex', model: 'test' }
  await first.chat.setModel(model)
  await first.chat.setModel({ ...model, effort: 'max' })
  await first.chat.setMode('full-access')
  const next = setup([thread], storage)
  configure(next.streams)
  assert.equal(next.chat.threadId, null)
  assert.equal(next.chat.mode, 'full-access')
  assert.equal(next.changes.at(-1).state.effort, 'Max')
  assert.equal(next.chat.model.instanceId, 'codex')
  configure(next.streams, { supportedRuntimeModes: ['approval-required'] })
  assert.equal(next.chat.mode, 'approval-required')
  configure(next.streams)
  await next.chat.setMode('approval-required')
  next.chat.newThread()
  assert.equal(next.chat.mode, 'approval-required')
})

test('applique les accès à l’envoi et ne livre pas le message si le serveur les refuse', async () => {
  const { chat, calls, streams, changes } = setup([thread])
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { messages: [] } })
  configure(streams)
  await chat.setMode('invalid')
  await chat.setMode('auto-accept-edits')
  assert.equal(calls.length, 0)
  await chat.send('Test')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].type, 'thread.runtime-mode.set')
  assert.equal(calls[0].threadId, thread.id)
  assert.equal(calls[0].runtimeMode, 'auto-accept-edits')
  chat.client.call = async (_, command) => { calls.push(command); throw new Error('private') }
  await chat.setMode('full-access')
  await assert.rejects(chat.send('bloqué'))
  assert.equal(calls.at(-1).type, 'thread.runtime-mode.set')
  assert.equal(chat.thread.runtimeMode, 'auto-accept-edits')
  assert.equal(chat.workspaceState.get(chat.defaultsKey).runtimeMode, 'full-access')
  chat.shell({ kind: 'thread.updated', location: 'active', thread: { ...thread, status: 'running', activityRunStartedAt: '2026-01-02T00:00:00Z' } })
  await chat.setMode('auto')
  assert.equal(calls.length, 3)
  assert.equal(changes.at(-1).state.startedAt, '2026-01-02T00:00:00Z')
})

test('une approbation expirée ou répétée ne peut pas répondre à la demande suivante', async () => {
  const pending = { id: 'request1', kind: 'command' }
  const { chat, calls, streams, changes } = setup([{ ...thread, status: 'waiting', pendingRuntimeRequest: pending }])
  const item = { type: 'approval_request', requestId: 'request1', requestKind: 'command', prompt: 'private', status: 'waiting' }
  const receive = streams['orchestration.subscribeThread']
  receive({ kind: 'snapshot', projection: { messages: [], turnItems: [item] } })
  assert.equal(changes.at(-1).state.approval, 'Commande')
  assert.doesNotMatch(JSON.stringify(changes), /private/)
  await chat.respond(item, 'acceptAlways')
  receive({ kind: 'event', event: { type: 'turn-item.updated', payload: { ...item, status: 'cancelled' } } })
  await chat.respond(item, 'accept')
  assert.equal(calls.length, 0)
  const next = { ...item, requestId: 'request2' }
  receive({ kind: 'event', event: { type: 'turn-item.updated', payload: next } })
  chat.shell({ kind: 'thread.updated', location: 'active', thread: { ...thread, status: 'waiting',
    pendingRuntimeRequest: { ...pending, id: 'request2' } } })
  await chat.respond(item, 'accept')
  await chat.respond(next, 'decline')
  await chat.respond(next, 'accept')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].type, 'runtime-request.respond')
  assert.equal(calls[0].requestId, 'request2')
  assert.equal(calls[0].decision, 'decline')
})

test('valide les choix et conserve les options distinctes sur un fil existant', async () => {
  const option = { id: 'serviceTier', value: 'default' }
  const selection = project.defaultModelSelection
  const { chat, calls, streams, changes } = setup([{ ...thread, modelSelection: { ...selection, options: [option] } }])
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { messages: [] } })
  configure(streams)
  await chat.setModel({ ...selection, effort: 'invalid' })
  await chat.setModel({ ...selection, model: 'invalid' })
  assert.equal(calls.length, 0)
  await chat.setModel({ ...selection, effort: 'max' })
  assert.equal(calls.length, 0)
  assert.deepEqual(chat.model.options, [option, { id: 'thinking', value: 'max' }])
  await chat.setModel({ instanceId: 'codex', model: 'simple' })
  assert.equal(calls.length, 0)
  assert.equal(chat.model.options, undefined)
  assert.equal(changes.at(-1).state.levels, undefined)
  await chat.send('Suivant')
  assert.equal(calls[0].type, 'message.dispatch')
  assert.deepEqual(calls[0].modelSelection, { instanceId: 'codex', model: 'simple' })
  chat.shell({ kind: 'thread.updated', thread: { ...thread, status: 'running' }, location: 'active' })
  await chat.setModel({ ...selection, model: 'simple' })
  assert.equal(calls.length, 1)
})

test('Queue mémorise le modèle du brouillon, Steer garde celui de la tâche en cours', async () => {
  const modelSelection = project.defaultModelSelection
  const { chat, streams, calls, changes } = setup([{ ...thread, status: 'running', activeRunId: 'r', modelSelection }])
  configure(streams)
  const receive = streams['orchestration.subscribeThread']
  receive({ kind: 'snapshot', projection: { messages: [], runs: [{ id: 'r', status: 'running', modelSelection }] } })
  const next = { instanceId: 'codex', model: 'test' }
  await chat.setModel(next)
  await chat.setModel({ ...next, effort: 'max' })
  assert.equal(changes.at(-1).state.activeEffort, 'Low')
  assert.equal(changes.at(-1).state.effort, 'Max')
  await chat.send('ancien', undefined, 'steer', 'other')
  assert.equal(calls.length, 0)
  const base = chat.baseline = { runId: 'r' }
  await chat.send('suite', undefined, 'queue', 'r')
  assert.equal(calls[0].dispatchMode.type, 'queue_after_active')
  assert.deepEqual(calls[0].modelSelection, { ...next, options: [{ id: 'reasoningEffort', value: 'max' }] })
  await chat.setMode('auto')
  await chat.send('précision', undefined, 'steer', 'r')
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[1].dispatchMode, { type: 'steer_active', targetRunId: 'r' })
  assert.deepEqual(calls[1].modelSelection, modelSelection)
  assert.equal(chat.baseline, base)
  const queued = { id: 'q', userMessageId: 'm', status: 'queued', modelSelection: next }
  receive({ event: { type: 'run.created', payload: queued } })
  receive({ event: { type: 'message.updated', payload: { id: 'm', runId: 'q', role: 'user', text: 'suite' } } })
  assert.equal(changes.at(-1).state.queue[0].label, 'suite')
  await chat.queueAction('steer', 'q', 'r')
  assert.equal(calls.at(-1).type, 'queued-message.promote-to-steer')
  assert.equal(calls.at(-1).targetRunId, 'r')
  assert.equal(changes.at(-1).state.queue.length, 0)
})

test('la file avec changement d’accès attend la fin de chaque tour sans toucher au brouillon', async () => {
  const running = { ...thread, status: 'running', activeRunId: 'r' }
  const { chat, streams, calls, changes } = setup([running])
  configure(streams)
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { messages: [] } })
  await chat.setMode('auto')
  await chat.send('A', undefined, 'queue', 'r')
  await chat.setMode('approval-required')
  await chat.send('B', undefined, 'queue', 'r')
  await chat.send('C', undefined, 'queue', 'r')
  await chat.queueAction('cancel', changes.at(-1).state.queue[2].id)
  assert.equal(calls.length, 0)
  const finish = async (latestRunId, runtimeMode) => {
    chat.shell({ kind: 'thread.updated', location: 'active', thread: { ...thread, status: 'completed', latestRunId, runtimeMode } })
    await new Promise(resolve => setImmediate(resolve))
  }
  await finish('r', 'approval-required')
  await finish('r', 'auto')
  assert.deepEqual(calls.map(c => c.type), ['thread.runtime-mode.set', 'message.dispatch'])
  assert.equal(calls[0].runtimeMode, 'auto')
  assert.equal(calls[1].text, 'A')
  assert.equal(chat.mode, 'approval-required')
  await finish('r2', 'auto')
  assert.equal(calls[2].runtimeMode, 'approval-required')
  assert.equal(calls[3].text, 'B')
  assert.equal(changes.at(-1).state.queue.length, 0)
  assert.equal(changes.filter(c => c.sent).length, 3)
})

test('retirer le dernier message en file laisse la tâche active et son chronomètre intacts', async () => {
  const running = { ...thread, status: 'queued', latestRunId: 'q', activeRunId: 'r',
    activityRunStatus: 'running', activityRunStartedAt: '2026-01-02T00:00:00Z' }
  const { chat, streams, calls, changes } = setup([running])
  const receive = streams['orchestration.subscribeThread']
  const run = { id: 'q', userMessageId: 'm', status: 'queued' }
  const messages = [{ id: 'm', runId: 'q', role: 'user', text: 'suite' }]
  receive({ kind: 'snapshot', projection: { runs: [run], messages } })
  assert.equal(changes.at(-1).state.phase, 'running')
  await chat.queueAction('cancel', 'q', 'r')
  const cancelled = { ...run, status: 'cancelled' }
  receive({ event: { type: 'run.updated', payload: cancelled } })
  chat.shell({ kind: 'thread.updated', location: 'active', thread: { ...running, status: 'cancelled' } })
  const { state } = changes.at(-1)
  assert.equal(state.running, true)
  assert.equal(state.phase, 'running')
  assert.equal(state.runId, 'r')
  assert.equal(state.startedAt, running.activityRunStartedAt)
  assert.deepEqual(state.queue, [])
  assert.deepEqual(calls.map(c => [c.type, c.runId]), [['queued-run.cancel', 'q']])
  receive({ kind: 'snapshot', projection: { runs: [cancelled], messages } })
  assert.deepEqual(changes.at(-2).messages, [])
  chat.shell({ kind: 'thread.updated', location: 'active', thread: { ...running, status: 'cancelled', activeRunId: null, activityRunStatus: null } })
  assert.equal(changes.at(-1).state.running, false)
})

test('la durée finale exclut la file et reste disponible dans l’historique', () => {
  const { streams, changes } = setup([thread])
  configure(streams)
  const receive = streams['orchestration.subscribeThread']
  const run = { id: 'r', status: 'running', requestedAt: '2026-12-14T08:00:00Z', startedAt: '2026-12-14T08:02:00Z' }
  receive({ kind: 'snapshot', projection: { runs: [run], messages: [] } })
  assert.deepEqual(changes.at(-1).durations, [])
  const done = { ...run, status: 'completed', completedAt: '2026-12-14T08:03:05Z' }
  receive({ event: { type: 'run.updated', payload: done } })
  assert.deepEqual(changes.at(-1).durations, [['r', 65000]])
  receive({ kind: 'snapshot', projection: { runs: [done], messages: [] } })
  assert.deepEqual(changes.at(-1).durations, [['r', 65000]])
})

test('après un retrait natif, un message local modifié attend bien la fin du tour', async () => {
  const running = { ...thread, status: 'queued', activeRunId: 'r', latestRunId: 'q', activityRunStatus: 'running' }
  const { chat, streams, calls, changes } = setup([running])
  configure(streams)
  const receive = streams['orchestration.subscribeThread']
  const current = { id: 'r', status: 'running', ordinal: 1 }
  const queued = { id: 'q', userMessageId: 'm', status: 'queued', ordinal: 2 }
  receive({ kind: 'snapshot', projection: { runs: [current, queued], messages: [] } })
  await chat.setMode('auto')
  await chat.send('suite', undefined, 'queue', 'r')
  const local = changes.at(-1).state.queue[1]
  await chat.queueAction('edit', local.id, 'r')
  assert.equal(changes.find(c => c.queueDraft).queueDraft.text, 'suite')
  assert.deepEqual(changes.at(-1).state.queue.map(q => q.id), ['q'])
  assert.equal(calls.length, 0)
  await chat.send('suite modifiée', undefined, 'queue', 'r')
  await chat.queueAction('cancel', 'q', 'r')
  receive({ event: { type: 'run.updated', payload: { ...queued, status: 'cancelled' } } })
  const cancelled = { ...running, status: 'cancelled' }
  chat.shell({ kind: 'thread.updated', location: 'active', thread: cancelled })
  assert.deepEqual(calls.map(c => c.type), ['queued-run.cancel'])
  receive({ event: { type: 'run.updated', payload: { ...current, status: 'completed' } } })
  chat.shell({ kind: 'thread.updated', location: 'active', thread: { ...cancelled, activeRunId: null, activityRunStatus: null } })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls.map(c => c.type), ['queued-run.cancel', 'thread.runtime-mode.set', 'message.dispatch'])
  assert.equal(calls.at(-1).text, 'suite modifiée')
})

test('modifier retire le message natif et restaure ses mentions sans renvoi automatique', async () => {
  const running = { ...thread, status: 'running', activeRunId: 'r' }
  const { chat, streams, calls, changes } = setup([running])
  configure(streams)
  const run = { id: 'q', userMessageId: 'm', status: 'queued' }
  const text = 'Lis @rpc.js'
  const message = { id: 'm', runId: 'q', role: 'user', updatedAt: 'v1', text,
    context: { records: [{ kind: 'mention', contextId: 'old', path: 'rpc.js' }] } }
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { runs: [run], messages: [message] } })
  await chat.queueAction('edit', 'q')
  assert.deepEqual(calls.map(c => [c.type, c.runId]), [['queued-run.cancel', 'q']])
  assert.equal(changes.find(c => c.queueDraft).queueDraft.mentions[0].path, 'rpc.js')
  assert.deepEqual(changes.at(-1).state.queue, [])
  assert.equal(changes.at(-1).state.runId, 'r')
  await chat.send(text + ' aussi', undefined, 'queue', 'r')
  assert.equal(calls[1].dispatchMode.type, 'queue_after_active')
  assert.equal(calls[1].text, 'Lis [rpc.js](d:/demo/rpc.js) aussi')
  assert.equal(displayText(calls[1].text, calls[1].context, undefined, chat.cwd), text + ' aussi')
})

test('modifier avec une image attend sa restauration avant de retirer le message', async () => {
  const { chat, streams, changes, calls } = setup([{ ...thread, status: 'running', activeRunId: 'r' }])
  const run = { id: 'q', userMessageId: 'm', status: 'queued' }
  const image = { type: 'image', id: 'img', name: 'capture.png', mimeType: 'image/png', sizeBytes: 3 }
  const message = { id: 'm', runId: 'q', role: 'user', text: 'Lis ceci\n\n' + chat.imageHint, attachments: [image] }
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { runs: [run], messages: [message] } })
  await chat.queueAction('edit', 'q')
  assert.equal(changes.at(-1).state.queue.length, 1)
  assert.ok(!calls.some(c => c.type === 'queued-run.cancel'))
  chat.lastImage = { id: 'img', dataUrl: 'data:image/png;base64,cG5n' }
  await chat.queueAction('edit', 'q')
  assert.equal(calls.at(-1).type, 'queued-run.cancel')
  assert.deepEqual(changes.find(c => c.queueDraft).queueDraft, { text: 'Lis ceci', mentions: [], image: chat.lastImage.dataUrl })
})

test('une annulation refusée ou un message déjà actif ne produit pas de brouillon', async () => {
  const running = { ...thread, status: 'running', activeRunId: 'r' }
  const { chat, streams, changes } = setup([running])
  const run = { id: 'q', userMessageId: 'm', status: 'queued' }
  const message = { id: 'm', runId: 'q', role: 'user', text: 'suite' }
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { runs: [run], messages: [message] } })
  let attempts = 0
  chat.client.call = async () => { attempts++; throw new Error() }
  await chat.queueAction('edit', 'q')
  assert.equal(changes.at(-1).state.queue.length, 1)
  chat.shell({ kind: 'thread.updated', location: 'active', thread: { ...running, activeRunId: 'q' } })
  await chat.queueAction('edit', 'q')
  assert.equal(attempts, 1)
  assert.ok(!changes.some(c => c.queueDraft))
})

test('la file native est restaurée sans doublon et un message annulé ne démarre pas', async () => {
  const { chat, streams, calls, changes } = setup([{ ...thread, status: 'running', activeRunId: 'r' }])
  const runs = ['a', 'b'].map((id, i) => ({ id, userMessageId: 'm' + id, status: 'queued', queuePosition: 2 - i }))
  const messages = runs.map(run => ({ id: run.userMessageId, role: 'user', text: run.id, runId: run.id }))
  const receive = streams['orchestration.subscribeThread']
  receive({ kind: 'snapshot', projection: { runs, messages } })
  assert.deepEqual(changes.at(-2).messages, [])
  assert.deepEqual(changes.at(-1).state.queue.map(q => q.label), ['b', 'a'])
  await chat.queueAction('cancel', 'a')
  assert.equal(calls[0].type, 'queued-run.cancel')
  receive({ event: { type: 'run.updated', payload: { ...runs[1], status: 'starting' } } })
  assert.equal(changes.at(-2).messages[0].text, 'b')
  assert.equal(changes.at(-1).state.queue.length, 0)
})

test('diagnostique Pi sans afficher les détails bruts et ne renvoie rien automatiquement', async () => {
  const { chat, streams, changes, calls } = setup([{ ...thread, status: 'failed', lastError: 'Failed to open pi provider session /private' }])
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { messages: [] } })
  configure(streams, { driver: 'pi', installed: false })
  assert.match(changes.at(-1).state.failure, /Pi est introuvable/)
  await chat.send('Test')
  configure(streams, { driver: 'pi', installed: true })
  assert.match(changes.at(-1).state.failure, /Pi est détecté/)
  assert.doesNotMatch(JSON.stringify(changes), /private/)
  assert.equal(calls.length, 0)
})

test('la liste / associe Skills du projet, commandes et outils MCP du seul fil actif', async () => {
  const { chat, streams, calls } = setup([thread])
  configure(streams, { workspaceSnapshots: [{
    cwd: 'D:/Demo', skills: [
      { name: 'demo', enabled: true }, { name: 'hidden', enabled: true, userInvocable: false },
      { name: 'manual', enabled: true, userInvocationOnly: true }, { name: 'disabled', enabled: false }
    ], slashCommands: [{ name: '/review' }]
  }] })
  const receive = streams['orchestration.subscribeThread']
  const tool = { type: 'dynamic_tool', toolName: 'mcp__demo__list', input: { detail: 'hidden' } }
  receive({ kind: 'snapshot', projection: { messages: [], turnItems: [tool] } })
  receive({ kind: 'event', event: { type: 'turn-item.updated', payload: { ...tool, toolName: 'deepai-code.find' } } })
  assert.deepEqual(chat.catalog().skills.map(s => s.name), ['demo'])
  assert.deepEqual(chat.catalog().commands.map(s => s.name), ['review', 'manual'])
  assert.deepEqual(chat.catalog().tools, ['mcp__demo__list', 'deepai-code.find'])
  await chat.send('/demo test /review /manual')
  assert.equal(calls[0].context.records[0].name, 'demo')
  assert.match(calls[0].text, /test \/review \/manual$/)
  const [manual] = chat.rows([{ role: 'user', id: 'cmd', text: '/manual test' }])
  assert.equal(manual.text, '/manual test')
  assert.equal(manual.mentions[0].name, 'manual')
  chat.select(null)
  assert.deepEqual(chat.catalog().tools, [])
})

test('affiche les commandes sans texte de réflexion brut, sorties ni valeurs secrètes', () => {
  const { streams, changes } = setup([{ ...thread, status: 'running', activeRunId: 'run' }])
  const receive = streams['orchestration.subscribeThread']
  const base = { runId: 'run', status: 'running', ordinal: 1 }
  const thinking = { ...base, id: 'step1', type: 'reasoning', text: 'private' }
  receive({ kind: 'snapshot', projection: {
    messages: [{ id: 'q', runId: 'run', role: 'user', text: 'Test' }],
    visibleTurnItems: [{ item: thinking }]
  } })
  assert.equal(changes.at(-1).state.runId, 'run')
  assert.equal(changes.at(-2).activities[0].label, 'Réflexion')
  assert.equal(changes.at(-2).messages[0].runId, 'run')
  const step = payload => {
    receive({ kind: 'event', event: { type: 'turn-item.updated', payload: { ...base, ...payload } } })
    return changes.at(-1).activities[0]
  }
  assert.equal(step({ ...thinking, status: 'completed', summary: 'Résumé visible' }).detail, 'Résumé visible')
  assert.equal(step({ id: 'step2', type: 'command_execution', input: 'npm test --coverage', output: 'private' }).detail, 'npm test')
  assert.equal(step({ id: 'step3', type: 'file_change', fileName: 'private/a.js', additions: 2, deletions: 1 }).detail, 'a.js +2 −1')
  const tool = { type: 'dynamic_tool', id: 'step4', toolName: 'example.read', input: { apiKey: 'private' }, toolSource: { key: 'mcp:example' } }
  assert.equal(step(tool).label, 'Outil MCP')
  assert.equal(step({ id: 'step5', type: 'todo_list', steps: [{ status: 'running', text: 'Tester' }] }).detail, 'Tester')
  assert.doesNotMatch(JSON.stringify(changes), /private/)
})

test('Read affiche la sortie texte du projet, avec indentation et masquage des secrets', () => {
  const { streams, changes } = setup([thread])
  const receive = streams['orchestration.subscribeThread']
  const step = { id: 'read', type: 'dynamic_tool', runId: 'r', status: 'completed', toolName: 'Read',
    input: { path: 'd:/demo/rpc.js' }, output: { result: { content: [
      { type: 'text', text: '  return "<div>"' }, { type: 'image', data: 'private' },
      { type: 'resource', resource: { text: 'password = "private"' } }
    ] } } }
  const emit = overrides => {
    receive({ event: { type: 'turn-item.updated', payload: { ...step, ...overrides } } })
    return changes.at(-1).activities[0]
  }
  assert.equal(emit({}).readOutput, '  return "<div>"\npassword = "[masqué]"')
  assert.equal(emit({ output: 'x'.repeat(70000) }).readOutput, 'x'.repeat(65536) + '…')
  for (const overrides of [{ status: 'running' }, { toolName: 'write' }, { input: { path: '.env' } },
    { input: { path: '../rpc.js' } }, { toolSource: { key: 'mcp:example' } }]) {
    assert.equal(emit(overrides).readOutput, undefined)
  }
  assert.doesNotMatch(JSON.stringify(changes), /private/)
})

test('une lecture omise est chargée à la demande une fois, seulement dans le bon fil', async () => {
  const { chat, streams, changes, calls } = setup([thread])
  const item = { id: 'read', type: 'dynamic_tool', threadId: thread.id, runId: 'r', status: 'completed',
    toolName: 'read_file', input: '{"file_path":"rpc.js"}', outputOmitted: true }
  const snapshot = () => streams['orchestration.subscribeThread']({ kind: 'snapshot',
    projection: { messages: [], visibleTurnItems: [{ item }] } })
  snapshot()
  assert.equal(changes.at(-2).activities[0].deferredRead, true)
  await chat.loadRead('unknown')
  assert.equal(calls.length, 0)
  chat.client.call = async (tag, payload) => {
    calls.push({ tag, ...payload })
    return { item: { ...item, outputOmitted: false, output: { result: 'source' } } }
  }
  const first = chat.loadRead('read')
  streams['orchestration.subscribeThread']({ event: { type: 'turn-item.updated', payload: item } })
  await Promise.all([first, chat.loadRead('read')])
  assert.deepEqual(calls, [{ tag: 'orchestration.getTurnItem', threadId: thread.id, itemId: 'read' }])
  assert.deepEqual(changes.at(-1).readResult, { id: 'read', runId: 'r', output: 'source' })
  snapshot()
  const loading = chat.loadRead('read')
  chat.select(null)
  await loading
  assert.equal(changes.filter(change => change.readResult).length, 1)
})

test('Read conserve les arguments quand la sortie est indisponible ou appartient à un autre fil', async () => {
  const { chat, streams, changes } = setup([thread])
  const item = { id: 'read', type: 'dynamic_tool', runId: 'r', status: 'completed',
    toolName: 'read', input: { path: 'rpc.js' }, outputOmitted: true }
  for (const call of [async () => { throw new Error('indisponible') },
    async () => ({ item: { ...item, threadId: 'other', outputOmitted: false, output: 'private' } })]) {
    chat.client.call = call
    streams['orchestration.subscribeThread']({ event: { type: 'turn-item.updated', payload: item } })
    assert.match(changes.at(-1).activities[0].toolInput, /rpc\.js/)
    await chat.loadRead('read')
    assert.equal(changes.at(-1).readResult.output, undefined)
  }
})

test('les références @ et / font un aller-retour sans lier les secrets, le code ou des chemins externes', () => {
  const paths = ['src/test file.js', 'app.js', '../outside', '.env.local', 'a.pem', 'node_modules/a.js', '.git/config']
  const files = projectFiles('D:/Demo', paths.map(path => ({ scheme: 'file', fsPath: 'D:/Demo/' + path })))
  assert.deepEqual([...files], paths.slice(0, 2))
  const text = '/demo lis @"src/test file.js" @app.js @../outside @.env.local \n\x60\x60\x60js\n @app.js /demo\n\x60\x60\x60'
  const skills = new Map([['demo', {}]])
  const message = compose(text, files, skills, 'D:/Demo')
  assert.deepEqual(message.context.records.map(r => r.name), ['demo'])
  assert.equal(displayText(message.text, message.context, undefined, 'D:/Demo'), text)
  assert.equal(compose('@app.js '.repeat(201), files, skills, 'D:/Demo'), undefined)
})

test('la revue du fichier reste locale et le texte envoyé conserve les mentions et la ponctuation', async () => {
  const { chat, calls, streams } = setup([{ ...thread, worktreePath: __dirname, runtimeMode: 'full-access' }])
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { messages: [] } })
  chat.files.add('rpc.js')
  chat.capture = async (cwd, paths) => {
    assert.deepEqual(paths, ['rpc.js'])
    return captureFiles(cwd, paths.map(path => ({ scheme: 'file', fsPath: require('node:path').join(cwd, path) })))
  }
  const text = 'Analyse uniquement @rpc.js, puis résume @rpc.js.'
  await chat.send(text)
  assert.equal(calls.length, 1)
  const sent = calls[0]
  assert.equal(sent.type, 'message.dispatch')
  const link = '[rpc.js](' + encodeURI(require.resolve('./rpc').replaceAll('\\', '/')) + ')'
  assert.equal(sent.text, 'Analyse uniquement ' + link + ', puis résume ' + link + '.')
  assert.equal(sent.paths, undefined)
  assert.ok(chat.baseline.files.has('rpc.js'))
  assert.doesNotMatch(JSON.stringify(sent), /module.exports|plugin-deep-files|t3-context:/)
  assert.deepEqual(sent.modelSelection, project.defaultModelSelection)
  const [row] = chat.rows([{ ...sent, id: 'm', role: 'user' }])
  assert.equal(row.text, text)
  assert.equal(row.mentions.length, 2)
  assert.doesNotMatch(row.markdownHtml, /module.exports|plugin-deep-files/)
  assert.match(row.markdownHtml, /t3-context:/)
})

test('une mention transmet le chemin absolu lisible et limite la capture locale au fichier choisi', async () => {
  const { chat, calls, streams } = setup([{ ...thread, runtimeMode: 'full-access' }])
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { messages: [] } })
  chat.files.add('rpc.js')
  const captures = []
  chat.capture = async (cwd, paths) => {
    captures.push(paths)
    return new Map([['rpc.js', 'example source']])
  }
  await chat.send('salut toi, analye @rpc.js')
  assert.deepEqual(captures, [['rpc.js']])
  assert.equal(calls[0].text, 'salut toi, analye [rpc.js](d:/demo/rpc.js)')
  assert.doesNotMatch(JSON.stringify(calls[0]), /example source/)
})

test('Desktop reçoit le lien seul quel que soit le mode et les anciennes copies restent hors du brouillon', async () => {
  for (const runtimeMode of ['approval-required', 'full-access']) {
    const { chat, streams, calls } = setup([{ ...thread, runtimeMode }], new Map(), 'en-US')
    streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { messages: [] } })
    chat.files.add('rpc.js')
    chat.capture = async () => new Map([['rpc.js', 'EXAMPLE_CONTENT']])
    const text = 'analyse seulement @rpc.js'
    await chat.send(text)
    assert.equal(calls[0].text, 'analyse seulement [rpc.js](d:/demo/rpc.js)')
    assert.equal(displayText('[rpc.js](d:%5Cdemo%5Crpc.js)', null, undefined, chat.cwd), '@rpc.js')
    assert.doesNotMatch(JSON.stringify(calls[0]), /EXAMPLE_CONTENT|plugin-deep-files|t3-context:/)
    const id = 'old'
    const context = { records: [{ kind: 'mention', path: 'rpc.js', contextId: id }] }
    const old = 'analyse seulement [@rpc.js](t3-context://v1/mention/' + id + ')\n\n<plugin-deep-files id="' + id + '">\nEXAMPLE_CONTENT\n</plugin-deep-files>'
    assert.equal(displayText(old, context), text)
    const mentions = []
    assert.doesNotMatch(displayText(old, context, mentions), /EXAMPLE_CONTENT|plugin-deep-files/)
    assert.equal(mentions[0].path, 'rpc.js')
    await chat.send('Hello')
    assert.equal(calls[1].text, 'Hello')
  }
})

test('la file et Steer ciblent les fichiers sans écraser la revue ni réinjecter les copies dans le brouillon', async () => {
  const running = { ...thread, status: 'running', activeRunId: 'r', runtimeMode: 'full-access' }
  const { chat, streams, calls, changes } = setup([running])
  const receive = streams['orchestration.subscribeThread']
  receive({ kind: 'snapshot', projection: { messages: [] } })
  const base = chat.baseline = { runId: 'r' }
  chat.files.add('rpc.js')
  chat.capture = async () => new Map([['rpc.js', 'example data']])
  await chat.send('Analyse uniquement @rpc.js', undefined, 'queue', 'r')
  const queued = calls[0]
  assert.equal(queued.text, 'Analyse uniquement [rpc.js](d:/demo/rpc.js)')
  receive({ event: { type: 'run.updated', payload: { id: 'q', userMessageId: queued.messageId, status: 'queued' } } })
  receive({ event: { type: 'message.updated', payload: { ...queued, id: queued.messageId, role: 'user', runId: 'q' } } })
  await chat.queueAction('edit', 'q')
  const draft = changes.find(c => c.queueDraft).queueDraft
  assert.doesNotMatch(draft.text, /example data|plugin-deep-files/)
  assert.equal(draft.mentions[0].path, 'rpc.js')
  await chat.send('Lis seulement @rpc.js', undefined, 'steer', 'r')
  assert.equal(calls.at(-1).text, 'Lis seulement [rpc.js](d:/demo/rpc.js)')
  assert.equal(calls.at(-1).dispatchMode.targetRunId, 'r')
  assert.equal(chat.baseline, base)
})

test('les liens Desktop conservent le chemin du dossier actif et les caractères spéciaux', async () => {
  const { chat, streams, calls } = setup([{ ...thread, worktreePath: 'D:/Autre projet' }])
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { messages: [] } })
  chat.files.add('src (v2)/a#1.js')
  const text = 'Lis @"src (v2)/a#1.js"'
  await chat.send(text)
  assert.equal(calls[0].text, 'Lis [a#1.js](D:/Autre%20projet/src%20%28v2%29/a%231.js)')
  const [row] = chat.rows([{ role: 'user', text: calls[0].text }])
  assert.equal(row.text, text)
  assert.equal(row.mentions[0].absolute, 'D:\\Autre projet\\src (v2)\\a#1.js')
  const other = '[rpc.js](D:%5Coutside%5Crpc.js)'
  assert.equal(displayText(other, null, [], chat.cwd), other)
})

test('les mentions de fichier et de Skill conservent leurs cibles pendant le fil uniquement', async () => {
  const { chat } = setup([thread])
  const skills = new Map([['demo', { displayName: 'Design Review' }]])
  const text = '/demo lis @"src test/rpc.js" et @autre/rpc.js'
  const message = compose(text, new Set(['src test/rpc.js', 'autre/rpc.js']), skills, chat.cwd)
  assert.ok(message.text.includes('d:/demo/src%20test/rpc.js'))
  const [row] = chat.rows([{ role: 'user', ...message }])
  assert.equal(row.text, text)
  assert.equal(row.mentions[0].displayName, 'Design Review')
  assert.equal(row.mentions[0].name, 'demo')
  assert.equal(chat.mentions.get(row.mentions[1].id).path, 'src test/rpc.js')
  assert.equal(chat.mentions.get(row.mentions[2].id).path, 'autre/rpc.js')
  for (const { id } of row.mentions) assert.ok(row.markdownHtml.includes('/' + id + '"'))
  assert.equal(chat.rows([{ role: 'assistant', ...message }])[0].mentions, undefined)
  chat.select(null)
  assert.equal(chat.mentions.size, 0)
  const resolved = await resolveMention(__dirname, 'rpc.js')
  assert.ok(resolved)
  const { realpath } = require('node:fs/promises')
  const expected = await realpath(require.resolve('./rpc'))
  assert.equal(resolved, expected)
  for (const path of ['../rpc.js', '.env', 'data.pem', 'rpc.js:stream', 'D:/demo/file.js']) {
    assert.equal(await resolveMention(__dirname, path), undefined)
  }
})

test('le nom affiché du Skill vient des métadonnées ou du titre, tout en gardant la commande', async t => {
  const { mkdtemp, mkdir, writeFile, rm, rmdir } = require('node:fs/promises')
  const { tmpdir } = require('node:os')
  const { join } = require('node:path')
  const root = await mkdtemp(join(tmpdir(), 'pd-skill-'))
  const folder = join(root, 'alias')
  await mkdir(folder)
  const path = join(folder, 'SKILL.md')
  t.after(async () => {
    await rm(path, { force: true })
    await rmdir(folder)
    await rmdir(root)
  })
  await writeFile(path, '---\r\nname: alias\r\n---\r\n# Design Review\n')
  assert.equal((await readSkill(root, 'alias')).displayName, 'Design Review')
  await writeFile(path, '---\nname: "real-name"\ndisplay_name: Review UI\n---\n# Review')
  const local = await readSkill(root, 'alias')
  assert.equal(local.name, 'real-name')
  assert.equal(local.displayName, 'Review UI')
  const { chat, streams } = setup([])
  configure(streams, { skills: [local] })
  assert.equal(chat.catalog().skills[0].displayName, 'Review UI')
  assert.equal(chat.skillPath('real-name'), local.path)
  assert.equal(chat.catalog().skills[0].path, undefined)
})

test('les changements sont regroupés par fichier et réponse, sans doublon ni contenu brut', async () => {
  const { chat, streams, changes, calls } = setup([thread])
  const receive = streams['orchestration.subscribeThread']
  const edit = { type: 'file_change', fileName: 'src/app.js', runId: 'r', id: '1', status: 'completed', diffStr: '-old\n+private\n' }
  receive({ kind: 'snapshot', projection: { messages: [], turnItems: [
    edit, edit, { ...edit, id: '2', additions: 5, deletions: 2 }, { ...edit, id: '3', status: 'failed' },
    { ...edit, id: '4', runId: 'other', fileName: 'other.js' }
  ] } })
  const summaries = changes.at(-2).summaries
  assert.equal(summaries.length, 2)
  assert.deepEqual(summaries[0].files, [{ path: 'src/app.js', additions: 6, deletions: 3 }])
  assert.equal(summaries[0].canUndo, false)
  assert.doesNotMatch(JSON.stringify(changes), /private/)
  assert.match(await chat.diff('r'), /old/)
  const files = [{ path: 'src/app.js', additions: 2, deletions: 0 }]
  const checkpoint = { runId: 'r', files, status: 'ready', appRunOrdinal: 5 }
  receive({ kind: 'event', event: { type: 'checkpoint.captured', payload: checkpoint } })
  assert.deepEqual(changes.at(-1).summaries[0].files, files)
  await chat.diff('r')
  assert.deepEqual(calls.at(-1), { threadId: thread.id, fromTurnCount: 4, toTurnCount: 5, ignoreWhitespace: false })
  receive({ kind: 'snapshot', projection: { messages: [], checkpoints: [checkpoint] } })
  assert.deepEqual(changes.at(-2).summaries[0].files, files)
})

test('la revue associe les blocs aux fichiers, aligne les lignes et échappe le contenu', () => {
  const { createTwoFilesPatch } = require('diff')
  const file = 'space & name.js'
  const diff = createTwoFilesPatch('a/' + file, 'b/' + file, 'unchanged\nconst n = 1\n',
    'unchanged\nconst n = 2\n</script><img src=x>\n', '', '', { context: 0 })
  const english = require('./media/en.json')
  const html = reviewHtml(diff, [{ path: 'missing.txt' }, { path: file }], 'en-US', s => english[s])
  assert.match(html, /No preview available for this file/)
  assert.match(html, /space &amp; name.js/)
  assert.match(html, /1 unchanged line/)
  assert.match(html, /<b>\+2<\/b><b>−1<\/b>/)
  assert.match(html, /class="del"><i>2<\/i>/)
  assert.match(html, /class="add"><i>3<\/i>/)
  assert.match(html, /<mark>/)
  assert.doesNotMatch(html, /<img src=x>/)
  assert.match(html, /default-src 'none'/)
  assert.equal(reviewHtml(diff, [{ path: 'other.js' }], 'fr', s => s), undefined)
  assert.equal(reviewHtml('-old\n+new', [{ path: file }], 'fr', s => s), undefined)
})

test('une annulation exige les deux empreintes et refuse un fichier retouché ou différent', () => {
  const hash = text => require('node:crypto').createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0' + text).digest('hex').slice(0, 8)
  const before = 'abc\n', after = 'def\n'
  const diff = 'diff --git a/a.js b/a.js\nindex ' + hash(before) + '..' + hash(after) + ' 100644\n--- a/a.js\n+++ b/a.js\n@@ -1 +1 @@\n-abc\n+def\n'
  const files = [{ path: 'a.js' }]
  const [edit] = reverseEdits(diff, files)
  assert.equal(edit.restore(after), before)
  assert.equal(edit.restore(after + 'user edit\n'), undefined)
  assert.equal(reverseEdits(diff.replace('-abc', '-xyz'), files)[0].restore(after), undefined)
  assert.equal(reverseEdits(diff, [{ path: 'b.js' }]), undefined)
  assert.equal(reverseEdits(diff.replace(/^index .*$/m, ''), files), undefined)
})

test('les chemins du texte et des outils restent dans le projet', () => {
  const root = require('node:path').resolve('Demo')
  for (const value of ['./src/app.js#L12', 'Demo/src/app.js:12', root + '/src/app.js:12:4']) {
    assert.deepEqual(fileReference(root, value), { path: 'src/app.js', line: 12 })
  }
  assert.equal(fileReference(root, 'src\\file name.js').path, 'src/file name.js')
  for (const value of ['../secret', 'src/../x', '.env', '//server/share', 'a.js:extra', 'https://x.com', '.git/config']) {
    assert.equal(fileReference(root, value), undefined)
  }
})

test('la suppression cible un fil inactif du projet et attend la confirmation du serveur', async () => {
  const storage = new Map([['reviews', [{ threadId: 't1' }, { threadId: 'other' }]]])
  const { chat, calls } = setup([thread, { ...thread, id: 'other', projectId: 'x' },
    { ...thread, id: 'busy', status: 'running' }], storage)
  await chat.deleteThread('busy')
  await chat.deleteThread('other')
  assert.equal(calls.length, 0)
  const call = chat.client.call
  chat.client.call = async () => { throw Error('offline') }
  await assert.rejects(chat.deleteThread('t1'))
  assert.equal(chat.threadId, 't1')
  chat.client.call = call
  await chat.deleteThread('t1')
  assert.equal(calls[0].type, 'thread.delete')
  assert.equal(calls[0].threadId, 't1')
  assert.equal(chat.threadId, null)
  assert.deepEqual(storage.get('reviews'), [{ threadId: 'other' }])
})

test('sans Git, la revue compare au début du tour et survit à la réouverture du fil', async t => {
  const { mkdtemp, writeFile, unlink, rmdir } = require('node:fs/promises')
  const root = await mkdtemp(require('node:path').join(require('node:os').tmpdir(), 'pd-review-'))
  const fileName = 'file name.md'
  const fsPath = require('node:path').join(root, fileName)
  const before = 'A\r\nB\r\n'
  await writeFile(fsPath, before)
  t.after(async () => { await unlink(fsPath); await rmdir(root) })
  const storage = new Map()
  const { chat, changes, streams, calls } = setup([{ ...thread, worktreePath: root }], storage)
  const receive = streams['orchestration.subscribeThread']
  receive({ kind: 'snapshot', projection: { messages: [] } })
  chat.capture = cwd => captureFiles(cwd, [{ scheme: 'file', fsPath }])
  await chat.send('Modifier le fichier')
  const runId = 'local'
  const message = { id: calls.at(-1).messageId, role: 'user', text: 'Modifier le fichier', runId }
  receive({ event: { type: 'message.updated', payload: message } })
  const item = { id: 'edit', runId, type: 'file_change', fileName: fsPath, status: 'completed' }
  async function change(text) {
    await writeFile(fsPath, text)
    const notify = chat.notify
    await new Promise(resolve => {
      chat.notify = data => {
        notify(data)
        if (data.summaries && !data.activities) resolve()
      }
      receive({ event: { type: 'turn-item.updated', payload: item } })
    })
    chat.notify = notify
    return changes.at(-1).summaries[0]
  }
  assert.equal((await change('temp')).canUndo, true)
  assert.deepEqual((await change(before)).files, [])
  const after = 'A\r\nC\r\nD\r\n'
  const summary = await change(after)
  assert.deepEqual(summary.files, [{ path: fileName, additions: 2, deletions: 1 }])
  const next = setup([{ ...thread, worktreePath: root }], storage)
  next.streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { messages: [message], turnItems: [item] } })
  assert.deepEqual(next.changes.at(-2).summaries[0], summary)
  const [edit] = reverseEdits(await next.chat.diff(runId), summary.files)
  assert.equal(edit.restore(after), before)
  assert.equal(edit.restore(after + 'manual'), undefined)
  next.streams['orchestration.subscribeThread']({ event: {
    type: 'turn-item.updated', payload: { ...item, id: 'other', fileName: 'unavailable.md' }
  } })
  const mixed = next.changes.at(-1).summaries[0]
  assert.equal(mixed.files.length, 2)
  assert.equal(mixed.canView, true)
  assert.equal(mixed.canUndo, false)
  assert.match(await next.chat.diff(runId), /\+D/)
})

function rewindSetup(status = 'ready') {
  const session = setup([{ ...thread, latestRunId: 'r2' }])
  const receive = session.streams['orchestration.subscribeThread']
  const runs = [1, 2].map(ordinal => ({ ordinal, id: 'r' + ordinal, userMessageId: 'm' + ordinal, status: 'completed' }))
  const messages = runs.map(run => ({ id: run.userMessageId, runId: run.id, role: 'user', inputIntent: 'turn_start',
    text: 'Lis [rpc.js](D:/Demo/rpc.js)', createdAt: '2026-12-14T08:35:00Z' }))
  messages.push({ ...messages[1], id: 'steer', inputIntent: 'steer' })
  const projection = { runs, messages, checkpointScopes: [{ id: 'main', advancesAppRunCount: true }], checkpoints: [
    { id: 'initial', scopeId: 'main', ordinalWithinScope: 0, appRunOrdinal: null, status: 'ready' },
    { id: 'other', scopeId: 'side', ordinalWithinScope: 0, appRunOrdinal: null, status: 'ready' },
    { id: 'after1', scopeId: 'main', runId: 'r1', appRunOrdinal: 1, status, files: [] }
  ] }
  receive({ kind: 'snapshot', projection })
  return { ...session, receive, projection }
}

test('la copie conserve @fichier et le retour attend la confirmation de DeepAI avant de restaurer le brouillon', async () => {
  const { chat, changes, receive, projection, streams } = rewindSetup()
  const [first, second, steer] = changes.at(-2).messages
  assert.equal(first.sentAt, projection.messages[0].createdAt)
  assert.equal(second.canRevert, true)
  assert.equal(steer.canRevert, false)
  assert.equal(chat.replies.get('m2'), 'Lis @rpc.js')
  let command
  chat.client.call = async (tag, payload) => { command = payload }
  const reverting = chat.revertMessage('m2', () => false)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(command.type, 'checkpoint.rollback')
  assert.equal(command.checkpointId, 'after1')
  assert.equal(command.scopeId, 'main')
  assert.equal(command.restoreFiles, false)
  assert.equal(changes.some(c => c.queueDraft), false)
  const rolled = { ...projection.runs[1], status: 'rolled_back' }
  receive({ event: { type: 'run.updated', payload: rolled } })
  await reverting
  const draft = changes.find(c => c.queueDraft).queueDraft
  assert.equal(draft.mentions[0].path, 'rpc.js')
  assert.equal(chat.sending, false)
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { ...projection, runs: [projection.runs[0], rolled] } })
  assert.deepEqual(changes.at(-2).messages.map(m => m.id), ['m1'])
  assert.equal(chat.replies.has('m2'), false)
})

test('le premier message cible le point initial principal et le refus serveur ne réécrit pas le brouillon', async () => {
  const { chat, changes, receive } = rewindSetup()
  const commands = []
  chat.client.call = async (_, command) => {
    commands.push(command)
    receive({ event: { type: 'thread.metadata-updated', payload: { rollbackFailure: { requestId: command.commandId } } } })
  }
  await chat.revertMessage('m1', ready => ready)
  assert.equal(commands[0].checkpointId, 'initial')
  assert.equal(commands[0].restoreFiles, true)
  assert.ok(changes.some(c => c.error?.includes('non confirmé')))
  assert.equal(changes.some(c => c.queueDraft), false)
  assert.equal(chat.sending, false)
})

test('aucun retour après annulation, point périmé, Steer ou démarrage simultané', async () => {
  const { chat, calls } = rewindSetup()
  await chat.revertMessage('m1', () => undefined)
  await chat.revertMessage('steer', () => true)
  await chat.revertMessage('m2', () => {
    chat.shell({ kind: 'thread.updated', location: 'active', thread: { ...thread, status: 'running', activeRunId: 'new' } })
    return false
  })
  assert.equal(calls.length, 0)
  for (const status of ['stale', 'missing']) {
    const session = rewindSetup(status)
    await session.chat.revertMessage('m2', () => true)
    assert.equal(session.calls.length, 0)
  }
})

test('les autres fils actualisent l’historique sans redessiner la conversation', () => {
  const { chat, changes } = setup([thread])
  const count = changes.length
  chat.shell({ kind: 'thread.updated', location: 'active', thread: { ...thread, id: 'other' } })
  assert.equal(chat.history().length, 2)
  assert.equal(changes.length, count)
  chat.shell({ kind: 'thread.removed', threadId: 'other' })
  assert.equal(chat.history().length, 1)
  assert.equal(changes.length, count)
})

test('l’historique suit les tâches des autres fils sans confondre activité et sélection', () => {
  const other = { ...thread, id: 'other' }
  const { chat, changes } = setup([thread, other])
  const count = changes.length
  const running = { ...other, status: 'cancelled', activeRunId: 'r', activityRunStatus: 'running' }
  chat.shell({ kind: 'thread.updated', location: 'active', thread: running })
  assert.equal(chat.canDelete(running), false)
  chat.shell({ kind: 'thread.updated', location: 'active', thread: { ...running, title: 'Analyse' } })
  assert.deepEqual(changes.slice(count), [{ historyActivity: { id: other.id, busy: true } }])
  chat.shell({ kind: 'thread.updated', location: 'active', thread: { ...other, status: 'completed' } })
  assert.deepEqual(changes.at(-1), { historyActivity: { id: other.id, busy: false } })
  assert.equal(chat.threadId, thread.id)
  assert.equal(chat.canDelete(chat.threads.get(other.id)), true)
})

test('reprend le fil du projet sans envoyer de commande et transmet les fragments de réponse', () => {
  const { chat, streams, calls, changes } = setup([thread, { ...thread, id: 'other', projectId: 'other' }])
  assert.equal(chat.threadId, 't1')
  assert.equal(chat.history().length, 1)
  const receive = streams['orchestration.subscribeThread']
  receive({ kind: 'snapshot', projection: { messages: [] } })
  const payload = { id: 'a', role: 'assistant', text: 'Bonjour', streaming: true }
  receive({ kind: 'event', event: { type: 'message.updated', payload } })
  assert.deepEqual(changes.at(-1).messages, [{ ...payload, markdownHtml: '<p>Bonjour</p>\n' }])
  assert.deepEqual(calls, [])
})

test('un enrichissement tardif du projet ne fait pas disparaître le nouveau fil', async () => {
  const { chat, calls } = setup([])
  assert.equal(calls.length, 0)
  await chat.send('Premier message')
  assert.deepEqual(calls.map(c => c.type), ['thread.create', 'message.dispatch'])
  assert.equal(calls[0].runtimeMode, 'approval-required')
  assert.equal(calls[1].threadId, calls[0].threadId)
  assert.equal(calls[1].text, 'Premier message')
  assert.equal(calls[1].dispatchMode.type, 'start_immediately')
  const running = { ...thread, id: calls[0].threadId, status: 'running' }
  chat.shell({ kind: 'thread.updated', thread: running, location: 'active' })
  chat.shell({ kind: 'snapshot', resolvedRepositoryIdentityRoots: [project.workspaceRoot],
    snapshot: { projects: [project], threads: [] } })
  assert.equal(chat.thread, running)
})

test('le flux est acquitté puis interrompu sans accepter de messages tardifs', () => {
  const frames = []
  const socket = { readyState: 1, send: value => frames.push(JSON.parse(value)) }
  const client = rpc(socket, () => {})
  const received = []
  const cancel = client.subscribe('orchestration.subscribeShell', {}, value => received.push(value), assert.fail)
  const data = JSON.stringify({ _tag: 'Chunk', requestId: frames[0].id, values: ['ok'] })
  socket.onmessage({ data })
  cancel()
  socket.onmessage({ data })
  assert.deepEqual(received, ['ok'])
  assert.deepEqual(frames.map(m => m._tag), ['Request', 'Ack', 'Interrupt'])
})

test('met en pause puis reprend un objectif via les commandes DeepAI Desktop', async () => {
  const appGoal = { id: 'goal-1', status: 'active' }
  const { chat, calls, changes, streams } = setup([{ ...thread, appGoal }])
  streams['orchestration.subscribeThread']({ kind: 'snapshot', projection: { messages: [] } })

  assert.equal(changes.at(-1).state.goalStatus, 'active')
  await chat.togglePause(appGoal.id, false)
  assert.equal(calls.at(-1).type, 'app-goal.pause')
  assert.equal(calls.at(-1).threadId, thread.id)
  assert.equal(calls.at(-1).goalId, appGoal.id)
  assert.equal(changes.at(-1).state.goalStatus, 'paused')

  await chat.togglePause(appGoal.id, true)
  assert.equal(calls.at(-1).type, 'app-goal.resume')
  assert.equal(changes.at(-1).state.goalStatus, 'active')

  chat.select(null)
  await chat.togglePause(appGoal.id, false)
  assert.equal(calls.length, 2)
})

test('la pause reste disponible après le retrait du dernier message en file', async () => {
  const cancelled = { ...thread, status: 'cancelled', latestRunId: 'q' }
  const { chat, calls, changes, streams } = setup([{ ...cancelled, activeRunId: 'r', activityRunStatus: 'running' }])
  const receive = streams['orchestration.subscribeThread']
  receive({ kind: 'snapshot', projection: { messages: [], runs: [
    { id: 'r', status: 'running', ordinal: 1 },
    { id: 'q', status: 'cancelled', userMessageId: 'm', ordinal: 2 }
  ] } })
  await chat.togglePause('r', false)
  receive({ event: { type: 'run.updated', payload: { id: 'r', status: 'interrupted', ordinal: 1 } } })
  chat.shell({ kind: 'thread.updated', location: 'active', thread: cancelled })
  assert.equal(changes.at(-1).state.taskPaused, true)
  assert.equal(changes.at(-1).state.pauseTarget, 'r')
  await chat.togglePause('r', true)
  assert.deepEqual(calls.map(call => call.type), ['run.interrupt', 'message.dispatch'])
})

test('pause du tour courant et reprise explicite dans le même fil sans effacer le brouillon', async () => {
  const storage = new Map()
  const running = { ...thread, status: 'running', activeRunId: 'run1' }
  const session = setup([running], storage)
  const snapshot = { kind: 'snapshot', projection: { messages: [] } }
  session.streams['orchestration.subscribeThread'](snapshot)
  await session.chat.togglePause('stale', false)
  await session.chat.togglePause('run1', true)
  assert.equal(session.calls.length, 0)
  await session.chat.togglePause('run1', false)
  await session.chat.togglePause('run1', false)
  assert.equal(session.calls.length, 1)
  assert.equal(session.calls[0].type, 'run.interrupt')
  assert.equal(session.calls[0].runId, 'run1')
  assert.equal(session.changes.at(-1).state.taskPaused, false)

  const paused = { ...thread, status: 'interrupted', latestRunId: 'run1' }
  const { chat, calls, changes, streams } = setup([paused], storage)
  streams['orchestration.subscribeThread'](snapshot)
  assert.equal(changes.at(-1).state.taskPaused, true)
  assert.equal(calls.length, 0)
  await chat.togglePause('run1', true)
  await chat.togglePause('run1', true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].type, 'message.dispatch')
  assert.equal(calls[0].threadId, thread.id)
  assert.match(calls[0].text, /^Reprends/)
  assert.ok(changes.some(event => event.resumed))
  assert.ok(!changes.some(event => event.sent))
  assert.equal(changes.at(-1).state.taskPaused, false)
})
