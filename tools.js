const { execFile } = require('node:child_process')
const { readFile, writeFile, mkdir, readdir, stat } = require('node:fs/promises')
const { isAbsolute, join, normalize, relative, sep } = require('node:path')
const { projectFiles } = require('./composer')

const MAX_READ_LINES = 200
const MAX_CHARS = 12000
const MAX_MATCHES = 30
const MAX_LIST = 200
const MAX_SCAN = 20000
const SKIP_DIRS = new Set(['.git', 'node_modules', '.ssh', '.codegraph'])

const TOOL_KIND = {
  read_file: 'read', list_files: 'read', search: 'read',
  write_file: 'write', edit_file: 'write', run_command: 'command'
}

const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file with line numbers. Absolute paths are allowed for agent files (SKILL.md, AGENTS.md, mcp.json under ~/.agents or ~/.pi/agent). Output is capped: when truncated, the last line says how to continue with offset. Never read files through shell commands.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'File path: workspace-relative or absolute' },
          offset: { type: 'integer', minimum: 1, description: 'First line to read (1-based)' },
          limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Max lines to return (default 200)' }
        },
        required: ['path'], additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Replace exactly one occurrence of old_text with new_text in a file. Cheapest way to patch a file; old_text must be unique in the file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          old_text: { type: 'string' },
          new_text: { type: 'string' }
        },
        required: ['path', 'old_text', 'new_text'], additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create a workspace file or replace its whole content. Prefer edit_file for small changes.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          content: { type: 'string' }
        },
        required: ['path', 'content'], additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List workspace files, optionally under a subfolder (path) or matching a glob pattern (pattern, e.g. "src/**/*.js").',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string' },
          pattern: { type: 'string' }
        },
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search',
      description: 'Search workspace file contents for text or a regular expression. Returns at most 30 matches as path:line:text.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          path: { type: 'string', description: 'Optional subfolder to search in' }
        },
        required: ['query'], additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'run_command',
      description: 'Run a shell command in the workspace root (PowerShell on Windows). Output is capped; default timeout 120s.',
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string' },
          timeout: { type: 'integer', minimum: 1, maximum: 600, description: 'Timeout in seconds' }
        },
        required: ['command'], additionalProperties: false
      }
    }
  }
]

// Lecture autorisée hors du projet : les fichiers des emplacements d'agents
// IA ( ~/.agents et ~/.pi/agent : skills, AGENTS.md, mcp.json, packages ).
function readableOutside(root, target) {
  const normalized = normalize(target).replaceAll('\\', '/').toLowerCase()
  const rel = relative(root, target).replaceAll('\\', '/')
  if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) {
    return /(?:^|\/)(?:\.agents|\.pi\/agent)\//.test(normalized)
  }
  return false
}

function resolveInside(root, value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Chemin manquant.')
  const target = isAbsolute(value) ? normalize(value) : join(root, value)
  const rel = relative(root, target).replaceAll('\\', '/')
  if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) {
    throw new Error('Chemin hors du projet : ' + value)
  }
  if (/(^|\/)(?:\.git|node_modules|\.ssh|\.codegraph)(\/|$)/i.test(rel)) {
    throw new Error('Chemin exclu : ' + value)
  }
  if (/(^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)|credentials\.json)$|\.(?:pem|key|pfx|p12)$/i.test(rel)) {
    throw new Error('Fichier protégé : ' + value)
  }
  return { target, rel }
}

function cap(text, max = MAX_CHARS) {
  if (text.length <= max) return text
  const head = Math.floor(max * 0.7)
  const tail = max - head
  return text.slice(0, head) + `\n…[tronqué, ${text.length} caractères au total]…\n` + text.slice(-tail)
}

async function workspaceFiles(root) {
  const found = []
  const stack = [root]
  while (stack.length && found.length < MAX_SCAN) {
    const dir = stack.pop()
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) stack.push(join(dir, entry.name))
      } else if (entry.isFile()) {
        found.push(join(dir, entry.name))
        if (found.length >= MAX_SCAN) break
      }
    }
  }
  const uris = found.map(fsPath => ({ scheme: 'file', fsPath }))
  return [...projectFiles(root, uris)].sort()
}

function globToRegExp(pattern) {
  const escaped = pattern.split(/(\*\*\/|\*\*|\*)/).map(token => {
    if (token === '**/' || token === '**') return '.*'
    if (token === '*') return '[^/]*'
    return token.split('').map(c => '.*+?^${}()|[]\\'.includes(c) ? '\\' + c : c).join('')
  }).join('')
  return new RegExp('^' + escaped + '$')
}

async function readFileTool(args, root) {
  let target, rel
  if (typeof args.path === 'string' && isAbsolute(args.path)) {
    const normalized = normalize(args.path)
    try {
      const inside = resolveInside(root, normalized)
      target = inside.target
      rel = inside.rel
    } catch {
      if (!readableOutside(root, normalized)) throw new Error('Chemin hors du projet : ' + args.path)
      target = normalized
      rel = args.path
    }
  } else {
    const inside = resolveInside(root, args.path)
    target = inside.target
    rel = inside.rel
  }
  const info = await stat(target).catch(() => undefined)
  if (!info?.isFile()) throw new Error('Fichier introuvable : ' + rel)
  if (info.size > 2 * 1024 * 1024) throw new Error('Fichier trop volumineux : ' + rel)
  const text = await readFile(target, 'utf8')
  if (text.includes('\0')) throw new Error('Fichier binaire : ' + rel)
  const lines = text.split(/\r?\n/)
  const offset = Math.max(1, Math.floor(args.offset) || 1)
  const limit = Math.min(500, Math.max(1, Math.floor(args.limit) || MAX_READ_LINES))
  const slice = lines.slice(offset - 1, offset - 1 + limit)
  let out = ''
  for (let i = 0; i < slice.length; i++) {
    const rendered = `${offset + i}| ${slice[i]}\n`
    if (out.length + rendered.length > MAX_CHARS) break
    out += rendered
  }
  const shown = out.split('\n').filter(Boolean).length
  const note = offset - 1 + shown < lines.length ?
    `\n…[${rel} : lignes ${offset}-${offset + shown - 1} sur ${lines.length}, relire avec offset=${offset + shown}]` : ''
  return `[${rel}]\n` + out.trimEnd() + note
}

async function writeFileTool(args, root) {
  const { target, rel } = resolveInside(root, args.path)
  if (typeof args.content !== 'string') throw new Error('Contenu manquant.')
  await mkdir(join(target, '..'), { recursive: true })
  await writeFile(target, args.content, 'utf8')
  return `Écrit ${rel} (${Buffer.byteLength(args.content, 'utf8')} octets).`
}

async function editFileTool(args, root) {
  const { target, rel } = resolveInside(root, args.path)
  if (typeof args.old_text !== 'string' || !args.old_text) throw new Error('old_text manquant.')
  if (typeof args.new_text !== 'string') throw new Error('new_text manquant.')
  const text = await readFile(target, 'utf8').catch(() => { throw new Error('Fichier introuvable : ' + rel) })
  const count = text.split(args.old_text).length - 1
  if (count === 0) throw new Error(`old_text introuvable dans ${rel}. Relisez le fichier pour copier le texte exact.`)
  if (count > 1) throw new Error(`old_text apparaît ${count} fois dans ${rel} : précisez davantage de contexte.`)
  await writeFile(target, text.replace(args.old_text, args.new_text), 'utf8')
  return `Modifié ${rel} (1 remplacement).`
}

async function listFilesTool(args, root) {
  let files = await workspaceFiles(root)
  if (args.path) {
    const { rel } = resolveInside(root, args.path)
    files = files.filter(file => file === rel || file.startsWith(rel + '/'))
  }
  if (typeof args.pattern === 'string' && args.pattern.trim()) {
    const pattern = args.pattern.trim()
    const regex = pattern.includes('*') ? globToRegExp(pattern) : null
    files = files.filter(file => regex ? regex.test(file) : file.includes(pattern))
  }
  const total = files.length
  return files.slice(0, MAX_LIST).join('\n') +
    (total > MAX_LIST ? `\n…[${total} fichiers au total, ${MAX_LIST} affichés]` : '') +
    (total ? '' : 'Aucun fichier.')
}

async function searchTool(args, root) {
  if (typeof args.query !== 'string' || !args.query) throw new Error('Requête manquante.')
  let regex
  try { regex = new RegExp(args.query) } catch { regex = null }
  let files = await workspaceFiles(root)
  if (args.path) {
    const { rel } = resolveInside(root, args.path)
    files = files.filter(file => file.startsWith(rel + '/'))
  }
  const matches = []
  for (const rel of files) {
    if (matches.length >= MAX_MATCHES) break
    let text
    try {
      const info = await stat(join(root, rel))
      if (!info.isFile() || info.size > 512 * 1024) continue
      text = await readFile(join(root, rel), 'utf8')
    } catch { continue }
    if (text.slice(0, 4096).includes('\0')) continue
    const lines = text.split(/\r?\n/)
    for (let i = 0; i < lines.length && matches.length < MAX_MATCHES; i++) {
      if (regex ? regex.test(lines[i]) : lines[i].includes(args.query)) {
        matches.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 200)}`)
      }
    }
  }
  return matches.length ? matches.join('\n') : 'Aucun résultat.'
}

function runCommandTool(args, root, signal) {
  if (typeof args.command !== 'string' || !args.command.trim()) return Promise.resolve('Erreur (run_command) : commande manquante.')
  const timeout = Math.min(600, Math.max(1, Math.floor(args.timeout) || 120)) * 1000
  const win = process.platform === 'win32'
  const options = { cwd: root, timeout, windowsHide: true, maxBuffer: 1024 * 1024 }
  return new Promise(resolve => {
    const child = win ?
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', args.command], options, done) :
      execFile('/bin/sh', ['-c', args.command], options, done)
    const onAbort = () => child.kill()
    signal?.addEventListener?.('abort', onAbort, { once: true })
    function done(error, stdout, stderr) {
      signal?.removeEventListener?.('abort', onAbort)
      const output = [stdout, stderr].filter(Boolean).join('\n').trim()
      const code = error ? (error.code ?? error.signal ?? 'erreur') : 0
      resolve(cap(`[code ${code}]${error?.killed ? ' (délai dépassé)' : ''}\n${output || '(aucune sortie)'}`))
    }
  })
}

async function executeTool(name, args, root, signal) {
  try {
    switch (name) {
      case 'read_file': return await readFileTool(args || {}, root)
      case 'write_file': return await writeFileTool(args || {}, root)
      case 'edit_file': return await editFileTool(args || {}, root)
      case 'list_files': return await listFilesTool(args || {}, root)
      case 'search': return await searchTool(args || {}, root)
      case 'run_command': return await runCommandTool(args || {}, root, signal)
      default: return `Outil inconnu : ${name}`
    }
  } catch (error) {
    return `Erreur (${name}) : ${error?.message || error}`
  }
}

module.exports = { TOOL_DEFS, TOOL_KIND, executeTool, resolveInside, readableOutside }
