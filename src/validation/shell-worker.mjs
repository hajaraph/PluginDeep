import { parentPort, workerData } from 'node:worker_threads'
import { Bash } from 'just-bash/browser'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
import variant from '@jitl/quickjs-singlefile-browser-release-sync'
import { createTwoFilesPatch } from 'diff'

const base = '/project/'
const original = workerData.files
let previous = original
const bash = new Bash({
  files: { ...original }, cwd: '/project',
  executionLimits: {
    maxCommandCount: 1000, maxLoopIterations: 5000, maxOutputSize: 65536,
    maxFileSystemBytes: 33554432, maxLiveBytes: 67108864
  }
})
const fs = bash.fs
await fs.mkdir('/project', { recursive: true })
let engine

function pathOf(name) {
  if (typeof name !== 'string' || !name || name.startsWith('/') || name.includes('\\') || name.split('/').includes('..')) throw Error('Use a relative path under /project')
  return base + name.replace(/^\.\//, '')
}

async function files() {
  const paths = []
  for (const path of fs.getAllPaths()) {
    if (path.startsWith(base) && (await fs.lstat(path)).isFile) paths.push(path.slice(base.length))
  }
  return paths.sort()
}

async function javascript(args) {
  if (typeof args.code !== 'string' || args.code.length > 64000) throw Error('Invalid JavaScript')
  engine ??= await newQuickJSWASMModuleFromVariant(variant)
  const sources = []
  if (!Array.isArray(args.files ?? []) || args.files?.length > 16) throw Error('Expected up to 16 files')
  for (const name of args.files || []) sources.push(await fs.readFile(pathOf(name)))
  const prefix = 'const logs=[]; const console={log:(...xs)=>logs.push(xs.join(" "))}; function assert(ok,msg="Assertion failed"){if(!ok)throw Error(msg)};\n'
  const deadline = Date.now() + 3000
  const output = engine.evalCode([prefix, ...sources, args.code, 'logs.join("\\n")'].join('\n;\n'), {
    memoryLimitBytes: 32 * 1024 * 1024, shouldInterrupt: () => Date.now() > deadline
  })
  return { output: output || 'OK' }
}

async function run(name, args) {
  if (name === '__review__') {
    const next = Object.create(null)
    const changes = []
    for (const rel of await files()) {
      const path = base + rel
      if (original[path] instanceof Uint8Array) continue
      const bytes = await fs.readFileBuffer(path)
      if (bytes.length > 2 * 1024 * 1024 || bytes.includes(0)) {
        next[path] = undefined
        continue
      }
      const after = Buffer.from(bytes).toString('utf8')
      next[path] = after
      const before = previous[path] ?? null
      if (before !== after) changes.push({ path: rel, before, after })
    }
    for (const [path, before] of Object.entries(previous)) {
      if (typeof before === 'string' && !(path in next)) changes.push({ path: path.slice(base.length), before, after: null })
    }
    previous = next
    return { output: '', changes }
  }
  if (name === 'run_command') {
    const command = args.command
    if (typeof command !== 'string' || !command.trim() || command.length > 16000) throw Error('Invalid command')
    if (args.shell && !['auto', 'bash', 'sh'].includes(args.shell)) throw Error('Sandbox supports virtual Bash only')
    const result = await bash.exec(command, { cwd: '/project' })
    return { failed: result.exitCode !== 0, output: '[code ' + result.exitCode + '] [sandbox]\n' + result.stdout + result.stderr }
  }
  if (name === 'sandbox_js') return javascript(args)
  if (name === 'sandbox_diff') {
    const paths = new Set([...Object.keys(original).map(p => p.slice(base.length)), ...await files()])
    let patch = ''
    for (const path of paths) {
      const before = original[base + path]
      if (before instanceof Uint8Array) {
        const after = await fs.readFileBuffer(base + path).catch(() => undefined)
        if (!after || !Buffer.from(before).equals(after)) patch += 'Binary change: ' + path + '\n'
        continue
      }
      const after = await fs.readFile(base + path).catch(() => undefined)
      if (before === after) continue
      patch += createTwoFilesPatch(before == null ? '/dev/null' : 'a/' + path, after == null ? '/dev/null' : 'b/' + path,
        before ?? '', after ?? '', '', '', { timeout: 100 }) ?? 'Large change: ' + path + '\n'
      if (patch.length > 12000) break
    }
    return { output: patch || 'No changes' }
  }
  if (name === 'list_files' || name === 'search') {
    const dir = args.path && args.path !== '.' ? pathOf(args.path).slice(base.length).replace(/\/$/, '') : ''
    const paths = (await files()).filter(p => !dir || p === dir || p.startsWith(dir + '/'))
    if (name === 'list_files') {
      const parts = String(args.pattern || '').split('*')
      const matcher = new RegExp(parts.map(s => s.replace(/[^\w/ -]/g, '\\$&')).join('.*'))
      return { output: paths.filter(p => matcher.test(p)).slice(0, 200).join('\n') || 'No files' }
    }
    if (!args.query) throw Error('Missing query')
    const hits = []
    let re
    try { re = new RegExp(args.query) } catch { /* recherche littérale */ }
    for (const path of paths) {
      if (original[base + path] instanceof Uint8Array) continue
      const lines = (await fs.readFile(base + path)).split(/\r?\n/)
      for (const [index, line] of lines.entries()) {
        if (re ? re.test(line) : line.includes(args.query)) hits.push(path + ':' + (index + 1) + ': ' + line.slice(0, 250))
        if (hits.length >= 30) return { output: hits.join('\n') }
      }
    }
    return { output: hits.join('\n') || 'No matches' }
  }
  const path = pathOf(args.path)
  if (name === 'read_file') {
    if ((await fs.stat(path)).size > 10 * 1024 * 1024) throw Error('File too large')
    return { output: '', bytes: await fs.readFileBuffer(path) }
  }
  let content = args.content
  if (name === 'edit_file') {
    if (original[path] instanceof Uint8Array) throw Error('Cannot edit a binary image as text')
    const current = await fs.readFile(path)
    if (!args.old_text || typeof args.new_text !== 'string' || current.split(args.old_text).length !== 2) throw Error('Expected one exact match')
    content = current.replace(args.old_text, () => args.new_text)
  } else if (name !== 'write_file') throw Error('Unavailable in sandbox')
  if (typeof content !== 'string') throw Error('Missing content')
  await fs.mkdir(path.slice(0, path.lastIndexOf('/')), { recursive: true })
  await fs.writeFile(path, content)
  return { output: 'Updated in sandbox: ' + args.path }
}

parentPort.on('message', async ({ name, args }) => {
  try {
    const result = await run(name, args)
    const output = String(result.output)
    parentPort.postMessage({ ...result, output: output.length > 12000 ? output.slice(0, 12000) + '\n[…]' : output })
  } catch (error) {
    parentPort.postMessage({ failed: true, output: String(error?.message || error).slice(0, 2000) })
  }
})
