const { execFile } = require('node:child_process')
const { access, constants, readFile, writeFile, mkdir, readdir, stat } = require('node:fs/promises')
const { isAbsolute, join, normalize, relative, posix, win32 } = require('node:path')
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

const FILE_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a text file from the workspace with line numbers. Use this whenever you already know the file path; NEVER read files with run_command (cat, Get-Content, type, head, tail, sed). For large files use offset/limit; when output is truncated, the final note gives the next offset. Absolute paths are allowed only for agent files (SKILL.md, AGENTS.md, mcp.json under ~/.agents or ~/.pi/agent). Do not call list_files or search if you already know the exact path.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative file path (preferred) or allowed absolute path to an agent file' },
          offset: { type: 'integer', minimum: 1, description: 'First line to read, 1-based (default 1)' },
          limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Maximum lines to return (default 200, max 500)' }
        },
        required: ['path'], additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Modify an existing file by replacing exactly one occurrence of old_text with new_text. This is the default tool for any change to an existing file: read the relevant lines with read_file first, then pass an exact unique snippet as old_text. Do NOT rewrite a whole existing file with write_file or shell commands (sed, redirection) for a targeted change. old_text must match exactly once including whitespace; include more surrounding lines if it is not unique.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative path of the existing file to modify' },
          old_text: { type: 'string', description: 'Exact text to replace; must occur exactly once in the file' },
          new_text: { type: 'string', description: 'Replacement text' }
        },
        required: ['path', 'old_text', 'new_text'], additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create a new workspace file, or intentionally replace an entire file when a full rewrite is truly needed. Use edit_file instead for targeted changes to an existing file. Parent directories are created automatically. Do not use run_command to create or overwrite files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Workspace-relative path of the file to create or overwrite' },
          content: { type: 'string', description: 'Complete file content to write' }
        },
        required: ['path', 'content'], additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'List workspace file paths to discover what exists. Use this when you do not know the path or file name; filter with path (subfolder) and/or pattern (glob such as "src/**/*.js"). Do NOT use it to read file contents (use read_file) or to find text inside files (use search).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Optional subfolder to list' },
          pattern: { type: 'string', description: 'Optional glob pattern to filter paths, e.g. "src/**/*.js"' }
        },
        additionalProperties: false
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search',
      description: 'Search text inside workspace files with a literal string or JavaScript regular expression. Use this when you need to locate code, a symbol, or text and do not know which file contains it; NEVER use run_command with grep, rg, Select-String, or findstr. Returns at most 30 matches as relativePath:line:text. Use list_files to find files by name, and read_file to inspect full surrounding context.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Literal text to find, or a JavaScript regular expression' },
          path: { type: 'string', description: 'Optional subfolder or file path to search in' }
        },
        required: ['query'], additionalProperties: false
      }
    }
  }
]

function commandDefinition(host, shell, available) {
  return {
    type: 'function',
    function: {
      name: 'run_command',
      description: `Run a command in the workspace root on ${host} (default shell: ${shell}). Use ONLY to execute code: tests, builds, package managers, git, scripts, or other CLI commands. NEVER use it to read, list, search, create, or edit files — use read_file, list_files, search, write_file, or edit_file instead. Output is capped; default timeout 120s, max 600s.`,
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: `Use ${shell} syntax unless selecting another shell explicitly.` },
          shell: {
            type: 'string',
            enum: ['auto', ...available],
            description: `Omit or use auto for ${shell}. Only override for syntax specific to another listed shell.`
          },
          timeout: { type: 'integer', minimum: 1, maximum: 600, description: 'Timeout in seconds (default 120, max 600)' }
        },
        required: ['command'], additionalProperties: false
      }
    }
  }
}

const TOOL_RULES = [
  'Tool selection rules (follow strictly, like Codex):',
  '- Known file to inspect -> read_file. Never use run_command (cat, Get-Content, type, head, tail, sed) to read files.',
  '- Unknown file name or path -> list_files (with path/pattern). Never use search or run_command to discover paths.',
  '- Unknown text, symbol, or code location -> search. Never grep/rg/findstr via run_command, never read files in a loop.',
  '- Targeted change to an existing file -> read_file first, then edit_file with an exact unique old_text. Never use write_file or shell redirection for a small patch.',
  '- New file or intentional full rewrite -> write_file.',
  '- Batch independent read/search/list calls in one reply, never repeat an identical call, and answer as soon as you have enough information.',
  '- When a tool result mentions a next offset or remaining lines, continue reading that file instead of re-calling the same request.'
].join('\n')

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

const ARG_ALIASES = {
  read_file: {
    file_path: 'path', filePath: 'path', filename: 'path', file: 'path',
    start_line: 'offset', start: 'offset', max_lines: 'limit', lines: 'limit'
  },
  edit_file: {
    file_path: 'path', filePath: 'path', filename: 'path', file: 'path',
    old_string: 'old_text', old_str: 'old_text', oldText: 'old_text',
    new_string: 'new_text', new_str: 'new_text', newText: 'new_text', replacement: 'new_text'
  },
  write_file: {
    file_path: 'path', filePath: 'path', filename: 'path', file: 'path',
    text: 'content', contents: 'content', body: 'content'
  },
  list_files: {
    dir: 'path', folder: 'path', directory: 'path', glob: 'pattern', include: 'pattern'
  },
  search: {
    text: 'query', pattern: 'query', regex: 'query', q: 'query',
    folder: 'path', dir: 'path', directory: 'path'
  },
  run_command: { cmd: 'command' }
}

// Les modèles confondent parfois les noms de paramètres entre outils
// (file_path vs path, old_string vs old_text). On normalise avant validation.
function normalizeArgs(name, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {}
  const aliases = ARG_ALIASES[name]
  if (!aliases) return args
  const out = { ...args }
  for (const [alias, canonical] of Object.entries(aliases)) {
    if (out[canonical] === undefined && out[alias] !== undefined) out[canonical] = out[alias]
    delete out[alias]
  }
  return out
}

function resolveInside(root, value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('Chemin manquant.')
  const target = isAbsolute(value) ? normalize(value) : join(root, value)
  const rel = relative(root, target).replaceAll('\\', '/')
  if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) {
    throw new Error(`Chemin hors du projet : ${value}. Utilisez un chemin relatif au dossier du workspace (${root}).`)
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
  if (info?.isDirectory()) {
    throw new Error(`${rel} est un dossier. Utilisez list_files avec path="${rel}" pour lister son contenu.`)
  }
  if (!info?.isFile()) {
    throw new Error(`Fichier introuvable : ${rel}. Utilisez list_files pour trouver le bon chemin.`)
  }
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
  const next = offset + shown
  const note = offset - 1 + shown < lines.length ?
    `\n…[${rel} : lignes ${offset}-${offset + shown - 1} sur ${lines.length}, la suite est à partir de la ligne ${next} — rappelez read_file avec path="${rel}", offset=${next}]` : ''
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
  const text = await readFile(target, 'utf8').catch(() => {
    throw new Error(`Fichier introuvable : ${rel}. Utilisez read_file pour vérifier le chemin ou write_file pour créer le fichier.`)
  })
  let count = text.split(args.old_text).length - 1
  let updated
  if (count === 0 && (text.includes('\r\n') || args.old_text.includes('\r\n'))) {
    const eol = text.includes('\r\n') ? '\r\n' : '\n'
    const normalizedText = text.replaceAll('\r\n', '\n')
    const normalizedOld = args.old_text.replaceAll('\r\n', '\n')
    const normalizedNew = args.new_text.replaceAll('\r\n', '\n')
    const normalizedCount = normalizedText.split(normalizedOld).length - 1
    if (normalizedCount > 0) {
      count = normalizedCount
      if (count === 1) updated = normalizedText.replace(normalizedOld, normalizedNew).replaceAll('\n', eol)
    }
  }
  if (count === 0) throw new Error(`old_text introuvable dans ${rel}. Utilisez read_file pour relire le fichier et copier le texte exact.`)
  if (count > 1) throw new Error(`old_text apparaît ${count} fois dans ${rel} : précisez davantage de contexte.`)
  if (updated === undefined) updated = text.replace(args.old_text, args.new_text)
  await writeFile(target, updated, 'utf8')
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
    const { rel, target } = resolveInside(root, args.path)
    const info = await stat(target).catch(() => undefined)
    files = info?.isFile() ? [rel] : files.filter(file => file === rel || file.startsWith(rel + '/'))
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

const SHELL_ARGS = {
  powershell: command => ['-NoProfile', '-NonInteractive', '-Command', command],
  pwsh: command => ['-NoProfile', '-NonInteractive', '-Command', command],
  // Avec /s /c, cmd retire les guillemets externes et préserve ceux de la commande.
  cmd: command => ['/d', '/s', '/c', `"${command}"`],
  bash: command => ['-c', command],
  sh: command => ['-c', command],
  zsh: command => ['-c', command],
  fish: command => ['-c', command]
}
const SHELLS = Object.keys(SHELL_ARGS)

async function isExecutable(file) {
  try {
    await access(file, constants.X_OK)
    return (await stat(file)).isFile()
  } catch { return false }
}

async function detectTools(platform, env, executable = isExecutable) {
  const win = platform === 'win32'
  const path = win ? win32 : posix
  const dirs = (env.PATH || '').split(path.delimiter)
  const system = path.join(env.SystemRoot || 'C:\\Windows', 'System32')
  const programs = [env.ProgramFiles, env['ProgramFiles(x86)']].filter(Boolean)
  const gitBins = programs.flatMap(base => [path.join(base, 'Git', 'bin'), path.join(base, 'Git', 'usr', 'bin')])
  const preferred = win ? {
    powershell: [path.join(system, 'WindowsPowerShell', 'v1.0')],
    pwsh: programs.map(base => path.join(base, 'PowerShell', '7')),
    cmd: [system],
    bash: gitBins,
    sh: gitBins
  } : {}

  const files = new Map()
  await Promise.all(SHELLS.map(async shell => {
    if (!win && shell === 'cmd') return
    const locations = win ? (preferred[shell] || []) : ['/bin', '/usr/bin']
    for (const dir of new Set([...locations, ...dirs])) {
      if (!path.isAbsolute(dir)) continue
      // Le lanceur WSL de System32 ne garantit pas un Bash local dans le projet.
      if (win && shell === 'bash' && path.resolve(dir).toLowerCase() === system.toLowerCase()) continue
      const file = path.join(dir, win ? shell + '.exe' : shell)
      if (await executable(file)) {
        files.set(shell, file)
        return
      }
    }
  }))

  const available = SHELLS.filter(name => files.has(name))
  const priority = win ? ['powershell', 'pwsh', 'cmd'] :
    platform === 'darwin' ? ['zsh', 'sh', 'bash'] : ['bash', 'sh', 'zsh']
  const shell = priority.find(name => files.has(name)) || available[0]
  const host = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }[platform] || platform
  const defs = [...FILE_TOOLS]
  let guidance = TOOL_RULES + '\n'
  if (shell) {
    defs.push(commandDefinition(host, shell, available))
    guidance += `- run_command executes tests, builds and CLI tools on ${host}. Never use it for file operations. ` +
      `Use shell="auto" (${shell}). Available shells: ${available.join(', ')}. ` +
      `Use the selected shell's syntax directly, without wrapping it in another shell. ` +
      commandSyntax(shell, platform)
  } else {
    guidance += `- No supported shell detected on ${host}. Command execution is unavailable.`
  }
  return { defs, guidance, files, shell }
}

function commandSyntax(shell, platform) {
  if (shell === 'powershell' || shell === 'pwsh') {
    const npm = platform === 'win32' ? 'npm.cmd' : 'npm'
    return `Use PowerShell syntax, e.g. $env:CI = "true"; ${npm} test. Avoid &&, ||, export and /dev/null. Run dependent commands separately and check exit codes.`
  }
  if (shell === 'cmd') return 'Use cmd.exe syntax, e.g. set "CI=true" && npm.cmd test. Use %VAR% for variables.'
  if (shell === 'fish') return 'Use fish syntax, e.g. env CI=true npm test. Chain with and.'
  return 'Use Unix paths and shell syntax, e.g. CI=true npm test && npm run build. ' +
    (shell === 'sh' ? 'Use POSIX sh only, no [[ ]], source or Bash arrays. ' : '') +
    (platform === 'darwin' ? 'Use macOS BSD options. Do not assume GNU tools.' : '')
}

let toolsPromise
function getToolContext() {
  return toolsPromise ??= detectTools(process.platform, process.env)
}

function normalizeShell(value, { shell, files }) {
  const key = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (value == null || (typeof value === 'string' && (!key || key === 'auto'))) return shell
  const name = key === 'ps' ? 'powershell' : key.replace(/\.exe$/, '')
  if (!SHELLS.includes(name)) throw new Error(`shell inconnu. Shells disponibles : auto, ${[...files.keys()].join(', ')}.`)
  if (!files.has(name)) throw new Error(`shell "${name}" indisponible. Utilisez auto (${shell}) avec la syntaxe adaptée.`)
  return name
}

async function runCommandTool(args, root, signal) {
  if (typeof args.command !== 'string' || !args.command.trim()) return 'Erreur (run_command) : commande manquante.'
  const context = await getToolContext()
  if (!context.shell) return 'Erreur (run_command) : aucun shell disponible.'
  const shell = normalizeShell(args.shell, context)
  if (signal?.aborted) return '[code ABORTED] (annulé)'
  const timeout = Math.min(600, Math.max(1, Math.floor(args.timeout) || 120)) * 1000
  const options = { cwd: root, timeout, signal, windowsHide: true, windowsVerbatimArguments: shell === 'cmd', maxBuffer: 1024 * 1024 }
  const file = context.files.get(shell)
  const { error, stdout, stderr } = await new Promise(resolve => {
    execFile(file, SHELL_ARGS[shell](args.command), options, (error, stdout, stderr) => resolve({ error, stdout, stderr }))
  })
  if (error?.code === 'ENOENT') {
    return `Erreur (run_command) : shell "${shell}" ou dossier de travail introuvable. Rechargez la fenêtre si les shells ont changé.`
  }
  if (signal?.aborted) return '[code ABORTED] (annulé)'
  const output = [stdout, stderr].filter(Boolean).join('\n').trim()
  const code = error ? (error.code ?? error.signal ?? 'erreur') : 0
  return cap(`[code ${code}] [${shell}]${error?.killed ? ' (délai dépassé)' : ''}\n${output || '(aucune sortie)'}`)
}

async function executeTool(name, args, root, signal) {
  let parsed = args
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed) } catch { parsed = {} }
  }
  parsed = normalizeArgs(name, parsed || {})
  try {
    switch (name) {
      case 'read_file': return await readFileTool(parsed, root)
      case 'write_file': return await writeFileTool(parsed, root)
      case 'edit_file': return await editFileTool(parsed, root)
      case 'list_files': return await listFilesTool(parsed, root)
      case 'search': return await searchTool(parsed, root)
      case 'run_command': return await runCommandTool(parsed, root, signal)
      default: return `Outil inconnu : ${name}. Outils disponibles : ${Object.keys(TOOL_KIND).join(', ')}.`
    }
  } catch (error) {
    return `Erreur (${name}) : ${error?.message || error}`
  }
}

module.exports = { getToolContext, detectTools, TOOL_KIND, executeTool, resolveInside, readableOutside }
