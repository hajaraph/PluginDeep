const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtemp, mkdir, readFile, writeFile, rm, readdir } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { Sandbox } = require('../../src/validation/sandbox.ts')
const { inspectProject, ValidationCycle } = require('../../src/validation/project.ts')
const { validate, isolatedTools, toolPolicy, usesSandbox, validationTools } = require('../../src/validation/tools.ts')
const { checkModel } = require('../../src/validation/model-check.ts')
const { executeTool } = require('../../src/agent/tools.ts')

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pd-validation-'))
  const box = new Sandbox(root)
  t.after(async () => {
    box.dispose()
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  })
  const signal = new AbortController().signal
  const run = (name, args = {}) => validate(name, args, root, signal, box)
  return { root, box, run, signal }
}

test('la sandbox et le projet lisent les mêmes images et textes, sans modifier les octets', async t => {
  const { root, run, signal } = await fixture(t)
  const bytes = await readFile(join(__dirname, '../../media/logo.png'))
  await writeFile(join(root, 'test.png'), bytes)
  await writeFile(join(root, 'test.txt'), Buffer.from('\ufeffété\nsuite', 'utf16le'))
  for (const path of ['test.png', 'test.txt']) {
    const args = { file_path: path }
    let image
    const out = await executeTool('read_file', args, root, signal, [], value => { image = value })
    const virtual = await run('read_file', args)
    assert.equal(virtual.output, out)
    assert.deepEqual(virtual.image, image)
    if (path === 'test.png') {
      assert.equal(image.mimeType, 'image/png')
      assert.deepEqual(Buffer.from(image.data, 'base64'), bytes)
      assert.ok(out.length < 100)
    } else assert.match(out, /1\| été\n2\| suite/)
  }
  for (const path of ['/project/test.png', join(root, 'test.png'), '.\\test.png']) {
    const read = await run('read_file', { path })
    assert.deepEqual(Buffer.from(read.image.data, 'base64'), bytes)
  }
  assert.equal((await run('read_file', { path: join(root, '..', 'test.png') })).failed, true)
  assert.equal((await run('sandbox_diff')).output, 'No changes')
  const args = { path: 'test.png', old_text: 'PNG', new_text: 'xxx' }
  assert.equal((await run('edit_file', args)).failed, true)
  assert.match(await executeTool('edit_file', args, root), /binaire/)
  assert.deepEqual(await readFile(join(root, args.path)), bytes)
})

test('les trois niveaux partagent le terminal virtuel et contrôlent les outils réels', () => {
  for (const mode of ['approval-required', 'auto', 'full-access']) {
    for (const name of ['read_file', 'search', 'sandbox_diff', 'project_inspect']) {
      assert.equal(toolPolicy(name, mode), 'allow')
    }
    for (const name of ['run_command', 'sandbox_js', 'write_file', 'edit_file']) {
      assert.equal(toolPolicy(name, mode), mode === 'approval-required' ? 'ask' : 'allow')
    }
    for (const name of ['run_host_command', 'project_check', 'browser_test', 'web_search', 'mcp__demo__run']) {
      assert.equal(toolPolicy(name, mode), mode === 'full-access' ? 'allow' : 'ask')
      assert.equal(toolPolicy(name, mode, true), 'deny')
      assert.equal(usesSandbox(name, false), false)
    }
  }
  assert.equal(usesSandbox('run_command', false), true)
  assert.equal(usesSandbox('write_file', true), true)
  assert.equal(usesSandbox('write_file', false), false)
  assert.ok(validationTools.some(tool => tool.function.name === 'run_command'))
})

test('sandbox : les outils partagent la copie virtuelle sans modifier le projet', async t => {
  const { root, run } = await fixture(t)
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'src/demo.ts'), 'import { a } from "./shared/a"\n')
  await writeFile(join(root, '.env'), 'ignore')
  assert.equal((await run('sandbox_diff')).output, 'No changes')
  const grep = await run('run_command', { command: 'grep -rn "shared/" src --include="*.ts" | grep "import"' })
  assert.match(grep.output, /code 0.*sandbox/)
  assert.match(grep.output, /src\/demo.ts/)
  for (const command of ['ls -la', 'find . -type f | head -50']) {
    assert.match((await run('run_command', { command })).output, /code 0.*sandbox/)
  }
  const native = await run('run_command', { shell: 'powershell', command: 'Get-ChildItem' })
  assert.ok(native.failed)
  assert.match(native.output, /virtual Bash/)
  assert.doesNotMatch(isolatedTools.find(t => t.function.name === 'read_file').function.description, /skills/)
  assert.ok((await run('read_file', { path: '.env' })).failed)
  await run('edit_file', { path: 'src/demo.ts', old_text: 'shared/a', new_text: 'shared/b' })
  assert.match((await run('search', { query: 'shared/b' })).output, /demo.ts/)
  await run('run_command', { command: 'echo virtual > virtual.txt' })
  assert.match((await run('read_file', { path: 'virtual.txt' })).output, /virtual/)
  assert.match((await run('sandbox_diff')).output, /virtual.txt/)
  assert.deepEqual((await readdir(root)).sort(), ['.env', 'src'])
  assert.match(await readFile(join(root, 'src/demo.ts'), 'utf8'), /shared\/a/)
  assert.ok((await run('run_command', { command: 'npm test' })).failed)
  assert.ok((await run('project_check')).failed)
  assert.ok(!isolatedTools.some(tool => ['project_check', 'browser_test', 'tool_search'].includes(tool.function.name)))
})

test('sandbox : tests JavaScript isolés, erreurs et annulation', async t => {
  const { run, root, box } = await fixture(t)
  await run('write_file', { path: 'sum.js', content: 'function sum(a,b){return a+b}' })
  const js = code => run('sandbox_js', { files: ['sum.js'], code })
  assert.equal((await js('assert(sum(2,3) === 5);console.log(typeof process,typeof fetch)')).output, 'undefined undefined')
  assert.ok((await js('assert(sum(2,3) === 7)')).failed)
  const abort = new AbortController()
  const pending = validate('run_command', { command: 'sleep 30' }, root, abort.signal, box)
  abort.abort()
  assert.ok((await pending).failed)
})

test('validation : identification, échec, correction et réussite sur projet temporaire', async t => {
  const { root, signal } = await fixture(t)
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { test: 'node check.js' }, devDependencies: { typescript: '5' } }))
  await writeFile(join(root, 'check.js'), 'process.exitCode = 1')
  const { report } = await inspectProject(root)
  assert.deepEqual(report.automatic, ['test'])
  assert.ok(report.technologies.includes('TypeScript'))
  assert.ok((await validate('project_check', {}, root, signal)).failed)
  await writeFile(join(root, 'check.js'), 'console.log("OK")')
  assert.match((await validate('project_check', {}, root, signal)).output, /PASS/)
  assert.ok((await validate('project_check', { check: 'other' }, root, signal)).failed)
  const cycle = new ValidationCycle()
  for (let i = 0; i < 3; i++) {
    cycle.changed()
    assert.equal(cycle.due, true)
    cycle.start()
  }
  cycle.changed()
  assert.equal(cycle.due, false)
})

test('diagnostic modèle : lecture simulée, arguments, restitution et outil inattendu', async () => {
  const call = { name: 'read_file', arguments: '{"path":"probe.txt"}' }
  const chat = (messages, tools) => tools.length ? { toolCalls: [call] } : { toolCalls: [], text: messages.at(-1).content }
  assert.equal(await checkModel(chat), 'pass')
  assert.equal(await checkModel((messages, tools) => tools.length ? chat(messages, tools) : { toolCalls: [], text: 'wrong' }), 'answer')
  call.arguments = '{}'
  assert.equal(await checkModel(chat), 'arguments')
  call.name = 'run_command'
  assert.equal(await checkModel(chat), 'tool')
})

test('Playwright : clic, assertion, capture, erreurs et fermeture du serveur', { skip: !process.env.PLUGINDEEP_BROWSER_TEST }, async t => {
  const { root, signal } = await fixture(t)
  await writeFile(join(root, 'index.html'), '<button onclick="this.textContent=\'OK\'">Test</button><script>console.log("ready")</script>')
  const result = await validate('browser_test', { actions: [{ op: 'click', selector: 'button' }, { op: 'text', selector: 'button', value: 'OK' }] }, root, signal)
  assert.ok(!result.failed, result.output)
  assert.match(result.output, /ready/)
  assert.match(result.screenshot, /^\/9j/)
  await writeFile(join(root, 'index.html'), '<p>Test</p><script>console.error("sample-error")</script>')
  const failure = await validate('browser_test', {}, root, signal)
  assert.ok(failure.failed)
  assert.match(failure.output, /sample-error/)
})
