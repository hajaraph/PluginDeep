const assert = require('node:assert/strict')
const { test } = require('node:test')
const { readFileSync } = require('node:fs')
const { mkdtemp, readFile, rm } = require('node:fs/promises')
const { createRequire } = require('node:module')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { setTimeout: delay } = require('node:timers/promises')
const { compileFunction } = require('node:vm')
const { transformSync } = require('esbuild')

const filename = require.resolve('../../src/extension.ts')
const fromExtension = createRequire(filename)
const source = transformSync(readFileSync(filename, 'utf8'), { loader: 'ts', format: 'cjs' }).code
const load = compileFunction(source, ['module', 'require'], { filename })

async function until(read) {
  for (let i = 0; i < 500; i++) {
    const value = await read()
    if (value) return value
    await delay(10)
  }
  assert.fail('Événement attendu absent')
}

// Piloter le vrai gestionnaire de messages avec une webview et un fournisseur locaux.
async function panel(t, mode = 'full-access', model = { id: 'test' }) {
  const root = await mkdtemp(join(tmpdir(), 'plugin-threads-'))
  const dir = join(root, '.history')
  const messages = []
  const calls = []
  const subscriptions = []
  let provider, receive
  const disposable = { dispose() {} }
  const uri = fsPath => ({ fsPath, scheme: 'file' })
  const vscode = {
    Uri: { joinPath: (base, ...parts) => uri(join(base.fsPath, ...parts)) },
    workspace: {
      workspaceFolders: [{ uri: uri(root) }], isTrusted: true,
      onDidSaveTextDocument: () => disposable,
      getConfiguration: () => ({ get: (_, fallback) => fallback })
    },
    env: { language: 'fr' },
    commands: { registerCommand: () => disposable, executeCommand() {} },
    window: { registerWebviewViewProvider(_, value) { provider = value; return disposable } }
  }
  class Client {
    setApiKey() {}
    setMachine() {}
    chat(request) {
      return new Promise((resolve, reject) => {
        request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true })
        calls.push({ ...request, reject, reply: (text, toolCalls = []) => resolve({ text, toolCalls }) })
      })
    }
  }
  const mocks = {
    './agent/pi-history.ts': { piSessionsDir: () => dir },
    './agent/agent-context.ts': { loadSkills: async () => [], loadAgentsContext: async () => '' },
    './config/desktop-settings.ts': { loadDesktopSettings: async () => ({ client: {}, pi: {} }) },
    './config/plugin-settings.ts': { loadPermissions: async () => ({ mode, sandboxOnly: true }) },
    './deepai/deepai-auth.ts': { parseAccount: () => ({}) },
    './deepai/deepai-client.ts': { DeepAIClient: Client, detectMachineFingerprint: async () => '' },
    './deepai/model-catalog.ts': { ModelCatalog: class { async get() { return { models: [model] } } } }
  }
  const mod = { exports: {} }
  load(mod, key => key === 'vscode' ? vscode : mocks[key] ? { ...fromExtension(key), ...mocks[key] } : fromExtension(key))
  mod.exports.activate({ extensionUri: uri(join(__dirname, '../..')), secrets: { get() {} }, subscriptions })
  t.after(async () => {
    for (const action of subscriptions) action.dispose()
    await rm(root, { recursive: true, force: true, maxRetries: 5 })
  })
  provider.resolveWebviewView({
    webview: {
      asWebviewUri: value => value.fsPath,
      onDidReceiveMessage(fn) { receive = fn; return disposable },
      postMessage(message) { messages.push(structuredClone(message)) }
    },
    onDidChangeVisibility: () => disposable, onDidDispose() {}
  })
  const send = (type, text, extra) => receive({ type, text, ...extra })
  const history = async () => { await send('history'); return messages.at(-1).history }
  await send('ready')
  assert.equal(messages.at(-1).state?.ready, true)
  return { dir, messages, send, history, next: () => until(() => calls.shift()) }
}

test('une capture est jointe, consultable dans son fil et indépendante des fichiers du projet', async t => {
  const { send, next, messages, history, dir } = await panel(t, 'approval-required', { id: 'qwen4', input: ['text', 'image'] })
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII='
  const image = 'data:image/png;base64,' + png
  const task = send('send', 'Ma capture', { image })
  const request = await next()
  assert.ok(request.tools.some(tool => tool.function.name === 'view_attachment'))
  assert.match(request.messages.at(-1).content, /User attachment #1/)
  assert.equal(request.messages.at(-1).images[0].data, png)
  const user = messages.flatMap(m => m.messages || []).find(row => row.role === 'user')
  assert.equal(user.text, 'Ma capture')
  await send('previewImage', user.images[0].id)
  assert.equal(messages.at(-1).preview.dataUrl, image)
  request.reply('', [{ name: 'view_attachment', arguments: '{}' }])
  const follow = await next()
  assert.deepEqual(follow.messages.flatMap(row => row.images || []).map(i => i.data), [png])
  assert.equal(follow.messages.at(-1).images[0].data, png)
  assert.match(follow.messages.at(-1).content, /User attachment #1/)
  follow.reply('Vu')
  await task
  const [thread] = await history()
  const log = await readFile(join(dir, thread.id), 'utf8')
  assert.equal(log.split(png).length, 2)
  await send('newThread')
  const other = send('send', 'Autre fil')
  const empty = await next()
  assert.ok(!empty.tools.some(tool => tool.function.name === 'view_attachment'))
  assert.ok(!empty.messages.some(row => row.images?.length))
  empty.reply('OK')
  await other
  await send('selectThread', thread.id)
  const again = send('send', 'Relis la capture')
  const restored = await next()
  assert.equal(restored.messages.find(row => row.images?.length).images[0].data, png)
  restored.reply('', [{ name: 'view_attachment', arguments: '{"number":2}' }])
  const invalid = await next()
  assert.match(invalid.messages.at(-1).content, /introuvable/)
  invalid.reply('Fin')
  await again
})

test('une écriture en streaming garde une seule étape de la préparation à la fin', async t => {
  const { send, messages, next } = await panel(t)
  const task = send('send', 'Écris un document')
  const first = await next()
  first.onToolCall({ index: 4, name: 'write_file', args: '{"path":"demo.md"' })
  first.onToolCall({ index: 4, name: 'write_file', args: ',"content":"## test"}' })
  const current = messages.at(-1).activities[0]
  assert.equal(current.status, 'preparing')
  assert.equal(current.toolIcon, 'write')
  assert.equal(current.toolInput, '')
  first.reply('', [{ name: 'write_file', arguments: JSON.stringify({ path: 'demo.md', content: '## test' }) }])
  const follow = await next()
  follow.reply('**Fini**')
  await task
  const steps = messages.flatMap(m => m.activities || []).filter(step => step.toolIcon === 'write')
  assert.deepEqual(steps.map(step => step.status), ['preparing', 'running', 'completed'])
  assert.ok(steps.every(step => step.id === current.id))
})

test('deux fils avancent indépendamment et la file reste attachée au premier fil', async t => {
  const { send, messages, next, history, dir } = await panel(t)
  const first = send('send', 'A')
  await send('newThread')
  const a = await next()
  assert.equal(a.signal.aborted, false)
  const [thread] = await history()
  assert.equal(thread.title, 'A')
  assert.ok(thread.busy && !thread.selected)
  await send('confirmDelete', thread.id)
  assert.equal((await history()).length, 1)
  const second = send('send', 'B')
  const b = await next()
  const threads = await history()
  assert.equal(threads.filter(item => item.busy).length, 2)
  const selected = threads.find(item => item.selected)
  assert.equal(selected.title, 'B')
  const count = messages.length
  a.onReasoning('Test A')
  assert.equal(messages.length, count)
  await send('selectThread', thread.id)
  assert.equal(messages.at(-1).activities[0].status, 'running')
  await send('selectThread', selected.id)
  const beforeStream = messages.length
  a.onText('A partiel')
  assert.equal(messages.length, beforeStream)
  await send('selectThread', thread.id)
  const restored = messages.at(-1)
  assert.deepEqual(restored.messages.map(row => row.text), ['A', 'A partiel'])
  assert.ok(restored.state.running)
  assert.equal(restored.activities[0].status, 'completed')
  await send('queue', 'A suite')
  await send('selectThread', selected.id)
  const start = messages.length
  a.reply('A terminé')
  const queued = await next()
  assert.ok(queued.messages.some(row => row.content === 'A suite'))
  assert.ok(!queued.messages.some(row => row.content === 'B'))
  queued.reply('A suite terminée')
  await first
  assert.ok(messages.slice(start).every(event => event.historyActivity?.id === thread.id))
  assert.equal(messages.at(-1).historyActivity.busy, false)
  assert.equal(b.signal.aborted, false)
  b.reply('B terminé')
  await second
  await send('selectThread', thread.id)
  const done = messages.at(-1)
  assert.equal(done.state.running, false)
  assert.equal(done.durations.length, 2)
  assert.equal(done.activities[0].status, 'completed')
  assert.deepEqual(done.messages.map(row => row.text), ['A', 'A terminé', 'A suite', 'A suite terminée'])
  const log = await readFile(join(dir, thread.id), 'utf8')
  assert.match(log, /A suite terminée/)
  assert.doesNotMatch(log, /B terminé/)
})

test('une approbation attend le retour au bon fil et la pause reste locale', async t => {
  const { send, messages, next, history } = await panel(t, 'approval-required')
  const first = send('send', 'A')
  const a = await next()
  await send('newThread')
  const second = send('send', 'B')
  const b = await next()
  const bId = messages.at(-1).state.runId
  a.reply('', [{ name: 'write_file', arguments: JSON.stringify({ path: 'note.txt', content: 'ok' }) }])
  await until(() => messages.at(-1).historyActivity?.pending)
  const thread = (await history()).find(item => item.pending)
  assert.ok(thread.busy && !thread.selected)
  await send('pause', undefined, { target: bId })
  await second
  assert.ok(b.signal.aborted && !a.signal.aborted)
  await send('selectThread', thread.id)
  const { approval, runId } = messages.at(-1).state
  assert.ok(approval)
  await send('newThread')
  await send('toolApproval', undefined, { id: approval.id, target: runId, allow: true })
  assert.ok((await history()).some(item => item.pending))
  await send('selectThread', thread.id)
  await send('toolApproval', undefined, { id: approval.id, target: runId, allow: true })
  const follow = await next()
  await send('newThread')
  follow.reply('Fini')
  await first
  await send('selectThread', thread.id)
  assert.equal(messages.at(-1).summaries[0].files[0].path, 'note.txt')
  assert.equal(messages.at(-1).summaries[0].files[0].virtual, true)
  assert.ok((await history()).every(item => !item.busy))
})

test('un échec en arrière-plan enlève son anneau et affiche son erreur uniquement au retour', async t => {
  const { send, messages, next, history } = await panel(t)
  const task = send('send', 'Échec simulé')
  const call = await next()
  await send('newThread')
  const count = messages.length
  call.reject(Object.assign(new Error(), { code: 'empty_response' }))
  await task
  const updates = messages.slice(count)
  assert.equal(updates.length, 1)
  assert.equal(updates[0].historyActivity.busy, false)
  const [thread] = await history()
  assert.equal(thread.busy, false)
  await send('selectThread', thread.id)
  assert.match(messages.at(-1).error, /ni texte ni appel d’outil/)
  await send('newThread')
  assert.equal(messages.at(-1).error, undefined)
})
