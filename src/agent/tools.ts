import { execFile, type ExecFileException } from 'node:child_process'
import { access, constants, readFile, writeFile, mkdir, readdir, stat, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize, relative, resolve, posix, win32 } from 'node:path'
import { isProjectPath } from '../shared/composer.ts'
import type { ToolDefinition } from '../types.ts'

type ShellName = 'powershell' | 'pwsh' | 'cmd' | 'bash' | 'sh' | 'zsh' | 'fish'
type ToolArgs = Record<string, unknown>
interface SkillReference { path: string }
export interface ToolContext { defs: ToolDefinition[]; guidance: string; files: Map<ShellName, string>; shell?: ShellName }

const MAX_READ_LINES = 200
const MAX_CHARS = 12000
const MAX_MATCHES = 30
const MAX_LIST = 200
const MAX_SCAN = 20000

const TOOL_KIND = {
  read_file: 'read', list_files: 'read', search: 'read', skill: 'read', tool_search: 'read',
  write_file: 'write', edit_file: 'write', run_command: 'command'
} as const

const FILE_TOOLS: ToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read a known text file with line numbers. Accepts workspace paths and absolute paths to discovered skills and their references. For large files use offset/limit and continue from the next offset in the result.',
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
      description: 'Replace one exact match in an existing file. Use read_file to identify a unique old_text, including whitespace and enough surrounding lines.',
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
      description: 'Create or replace an entire workspace file, creating parent directories if needed. Use edit_file for targeted changes.',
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
      description: 'Start here for project structure. Call with {} to list workspace files recursively, or filter by name or glob within a subfolder. Returns up to 200 paths.',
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
      description: 'Search workspace file contents for text or a JavaScript regular expression. Returns up to 30 matches as path:line:text.',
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

function commandDefinition(host: string, shell: ShellName, available: ShellName[]): ToolDefinition {
  return {
    type: 'function',
    function: {
      name: 'run_command',
      description: `Run tests, builds, scripts or other CLI commands in the workspace root on ${host} (default shell: ${shell}). For project exploration use list_files, search and read_file. Output is returned directly. Do not redirect it to scratch files.`,
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: `Use ${shell} syntax unless selecting another shell explicitly.` },
          shell: {
            type: 'string',
            enum: ['auto', ...available],
            description: 'Omit or use auto for automatic shell selection. Only override for syntax specific to another listed shell.'
          },
          timeout: { type: 'integer', minimum: 1, maximum: 600, description: 'Timeout in seconds (default 120, max 600)' }
        },
        required: ['command'], additionalProperties: false
      }
    }
  }
}

function readableOutside(root: string, target: string): boolean {
  const normalized = normalize(target).replaceAll('\\', '/').toLowerCase()
  const rel = relative(root, target).replaceAll('\\', '/')
  if (!rel || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) {
    return /(?:^|\/)(?:\.agents|\.pi\/agent)\//.test(normalized)
  }
  return false
}

const ARG_ALIASES: Record<string, Record<string, string>> = {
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
function normalizeArgs(name: string, args: unknown): ToolArgs {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {}
  const aliases = ARG_ALIASES[name]
  if (!aliases) return args as ToolArgs
  const out: ToolArgs = { ...args }
  for (const [alias, canonical] of Object.entries(aliases)) {
    if (out[canonical] === undefined && out[alias] !== undefined) out[canonical] = out[alias]
    delete out[alias]
  }
  return out
}

function resolveInside(root: string, value: unknown): { target: string; rel: string } {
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

function cap(text: string, max = MAX_CHARS): string {
  if (text.length <= max) return text
  const head = Math.floor(max * 0.7)
  const tail = max - head
  return text.slice(0, head) + `\n…[tronqué, ${text.length} caractères au total]…\n` + text.slice(-tail)
}

async function workspaceFiles(root: string, path: unknown): Promise<string[]> {
  const atRoot = !path || (typeof path === 'string' && resolve(root, path) === resolve(root))
  const scope = atRoot ? '' : resolveInside(root, path).rel
  const found: string[] = []
  const stack: string[] = ['']
  while (stack.length && found.length < MAX_SCAN) {
    const dir = stack.pop()!
    let entries
    try { entries = await readdir(join(root, dir), { withFileTypes: true }) } catch { continue }
    for (const entry of entries) {
      const rel = dir ? dir + '/' + entry.name : entry.name
      if (!isProjectPath(rel)) continue
      const inScope = !scope || rel === scope || rel.startsWith(scope + '/')
      if (entry.isDirectory()) {
        if (inScope || scope.startsWith(rel + '/')) stack.push(rel)
      } else if (inScope && entry.isFile()) {
        found.push(rel)
        if (found.length >= MAX_SCAN) break
      }
    }
  }
  return found.sort()
}

function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.split(/(\*\*\/|\*\*|\*)/).map((token: string) => {
    if (token === '**/' || token === '**') return '.*'
    if (token === '*') return '[^/]*'
    return token.split('').map((c: string) => '.*+?^${}()|[]\\'.includes(c) ? '\\' + c : c).join('')
  }).join('')
  return new RegExp('^' + escaped + '$')
}

async function skillResource(target: string, skills: SkillReference[]): Promise<string | undefined> {
  for (const skill of skills) {
    const dir = dirname(skill.path)
    const rel = relative(dir, target)
    if (!rel || isAbsolute(rel) || rel === '..' || rel.startsWith('..\\') || rel.startsWith('../')) continue
    const [base, file] = await Promise.all([realpath(dir), realpath(target)])
    return resolveInside(base, file).target
  }
}

async function readFileTool(args: ToolArgs, root: string, skills: SkillReference[]): Promise<string> {
  let target, rel
  if (typeof args.path === 'string' && isAbsolute(args.path)) {
    const normalized = normalize(args.path)
    try {
      const inside = resolveInside(root, normalized)
      target = inside.target
      rel = inside.rel
    } catch {
      target = readableOutside(root, normalized) ? normalized : await skillResource(normalized, skills)
      if (!target) throw new Error('Chemin hors du projet : ' + args.path)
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
  const offset = Math.max(1, Math.floor(Number(args.offset)) || 1)
  const limit = Math.min(500, Math.max(1, Math.floor(Number(args.limit)) || MAX_READ_LINES))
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

async function writeFileTool(args: ToolArgs, root: string): Promise<string> {
  const { target, rel } = resolveInside(root, args.path)
  if (typeof args.content !== 'string') throw new Error('Contenu manquant.')
  await mkdir(join(target, '..'), { recursive: true })
  await writeFile(target, args.content, 'utf8')
  return `Écrit ${rel} (${Buffer.byteLength(args.content, 'utf8')} octets).`
}

async function editFileTool(args: ToolArgs, root: string): Promise<string> {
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

async function listFilesTool(args: ToolArgs, root: string): Promise<string> {
  let files = await workspaceFiles(root, args.path)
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

async function searchTool(args: ToolArgs, root: string): Promise<string> {
  if (typeof args.query !== 'string' || !args.query) throw new Error('Requête manquante.')
  let regex
  try { regex = new RegExp(args.query) } catch { regex = null }
  const files = await workspaceFiles(root, args.path)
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

// execFile décode les flux en UTF-8, y compris avec Windows PowerShell 5.1.
const powerShellArgs = (command: string) => ['-NoProfile', '-NonInteractive', '-Command',
  '$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n' + command]

const SHELL_ARGS: Record<ShellName, (command: string) => string[]> = {
  powershell: powerShellArgs,
  pwsh: powerShellArgs,
  // Avec /s /c, cmd retire les guillemets externes et préserve ceux de la commande.
  cmd: command => ['/d', '/s', '/c', `"${command}"`],
  bash: command => ['-c', command],
  sh: command => ['-c', command],
  zsh: command => ['-c', command],
  fish: command => ['-c', command]
}
const SHELLS: ShellName[] = Object.keys(SHELL_ARGS) as ShellName[]

async function isExecutable(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK)
    return (await stat(file)).isFile()
  } catch { return false }
}

async function detectTools(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, executable: (file: string) => Promise<boolean> = isExecutable): Promise<ToolContext> {
  const win = platform === 'win32'
  const path = win ? win32 : posix
  const dirs = (env.PATH || '').split(path.delimiter)
  const system = path.join(env.SystemRoot || 'C:\\Windows', 'System32')
  const programs = [env.ProgramFiles, env['ProgramFiles(x86)']].filter((dir): dir is string => Boolean(dir))
  const gitBins = programs.flatMap(base => [path.join(base, 'Git', 'bin'), path.join(base, 'Git', 'usr', 'bin')])
  const preferred: Partial<Record<ShellName, string[]>> = win ? {
    powershell: [path.join(system, 'WindowsPowerShell', 'v1.0')],
    pwsh: programs.map(base => path.join(base, 'PowerShell', '7')),
    cmd: [system],
    bash: gitBins,
    sh: gitBins
  } : {}

  const files = new Map<ShellName, string>()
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

  const available: ShellName[] = SHELLS.filter(name => files.has(name))
  const priority: ShellName[] = win ? ['powershell', 'pwsh', 'cmd'] :
    platform === 'darwin' ? ['zsh', 'sh', 'bash'] : ['bash', 'sh', 'zsh']
  const shell = priority.find(name => files.has(name)) || available[0]
  const host = ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' } as Record<string, string>)[platform] || platform
  const defs: ToolDefinition[] = [...FILE_TOOLS]
  let guidance
  if (shell) {
    defs.push(commandDefinition(host, shell, available))
    guidance = `run_command executes on ${host}. ` +
      `Use shell="auto" (default: ${shell}). Available shells: ${available.join(', ')}. ` +
      `Use the selected shell's syntax directly, without wrapping it in another shell. ` +
      commandSyntax(shell, platform)
    if (win) guidance += files.has('bash') || files.has('sh')
      ? ' Leave shell on auto for Unix searches such as grep. Do not mix Unix and PowerShell pipeline commands.'
      : ' Use the search tool instead of Unix grep.'
  } else {
    guidance = `No supported shell detected on ${host}. Command execution is unavailable.`
  }
  return { defs, guidance, files, shell }
}

function commandSyntax(shell: ShellName, platform: string): string {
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

let toolsPromise: Promise<ToolContext> | undefined
function getToolContext() {
  return toolsPromise ??= detectTools(process.platform, process.env)
}

// Résoudre avant l'approbation. Ne jamais rejouer une commande qui a échoué.
export function commandArgs(args: ToolArgs, context: ToolContext): ToolArgs {
  const value = args.shell
  if (value != null && (typeof value !== 'string' || !/^(auto)?$/i.test(value.trim()))) return args
  const command = args.command ?? args.cmd
  const { shell, files } = context
  if (!shell || typeof command !== 'string') return args
  const unix = files.has('bash') ? 'bash' : files.has('sh') ? 'sh' : undefined
  if (unix && (shell === 'powershell' || shell === 'pwsh' || shell === 'cmd')) {
    // Se limiter aux commandes et pipelines Unix simples, sans syntaxe Windows.
    const stages = command.split('|').map(part => part.trim())
    const unixFilter = /^(?:grep|egrep|fgrep|awk|sed|head|tail|cut|wc|uniq|tr)(?:\s|$)/
    const unixList = /^(?:ls\s+-[a-zA-Z]+|find\s+\S+\s+-(?:name|iname|type|path|maxdepth))(?:\s|$)/
    if (!/[;&<>$\r\n]|[a-z]:[\\/]|\\[\\\w]/i.test(command)
      && (unixFilter.test(stages[0]) || unixList.test(stages[0]))
      && stages.slice(1).every(part => unixFilter.test(part) || /^sort(?:\s|$)/.test(part))) {
      return { ...args, shell: unix }
    }
  }
  return { ...args, shell }
}

function normalizeShell(value: unknown, { shell, files }: ToolContext): ShellName {
  if (!shell) throw new Error('Aucun shell disponible.')
  const key = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (value == null || (typeof value === 'string' && (!key || key === 'auto'))) return shell
  const name = key === 'ps' ? 'powershell' : key.replace(/\.exe$/, '')
  if (!SHELLS.includes(name as ShellName)) throw new Error(`shell inconnu. Shells disponibles : auto, ${[...files.keys()].join(', ')}.`)
  if (!files.has(name as ShellName)) throw new Error(`shell "${name}" indisponible. Utilisez auto (${shell}) avec la syntaxe adaptée.`)
  return name as ShellName
}

async function runCommandTool(args: ToolArgs, root: string, signal?: AbortSignal): Promise<string> {
  const command = args.command
  if (typeof command !== 'string' || !command.trim()) return 'Erreur (run_command) : commande manquante.'
  const context = await getToolContext()
  if (!context.shell) return 'Erreur (run_command) : aucun shell disponible.'
  const shell = normalizeShell(commandArgs(args, context).shell, context)
  if (signal?.aborted) return '[code ABORTED] (annulé)'
  const timeout = Math.min(600, Math.max(1, Math.floor(Number(args.timeout)) || 120)) * 1000
  const options = { cwd: root, timeout, signal, windowsHide: true, windowsVerbatimArguments: shell === 'cmd', maxBuffer: 1024 * 1024, encoding: 'utf8' as const }
  const file = context.files.get(shell)
  if (!file) return `Erreur (run_command) : shell "${shell}" indisponible.`
  const { error, stdout, stderr } = await new Promise<{ error: ExecFileException | null; stdout: string; stderr: string }>(resolve => {
    execFile(file, SHELL_ARGS[shell](command), options, (error, stdout, stderr) => resolve({ error, stdout, stderr }))
  })
  if (error?.code === 'ENOENT') {
    return `Erreur (run_command) : shell "${shell}" ou dossier de travail introuvable. Rechargez la fenêtre si les shells ont changé.`
  }
  if (signal?.aborted) return '[code ABORTED] (annulé)'
  const output = [stdout, stderr].filter(Boolean).join('\n').trim()
  const code = error ? (error.code ?? error.signal ?? 'erreur') : 0
  return cap(`[code ${code}] [${shell}]${error?.killed ? ' (délai dépassé)' : ''}\n${output || '(aucune sortie)'}`)
}

async function executeTool(name: string, args: unknown, root: string, signal?: AbortSignal, skills: SkillReference[] = []): Promise<string> {
  let parsed = args
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed) } catch { parsed = {} }
  }
  const normalizedArgs = normalizeArgs(name, parsed || {})
  try {
    switch (name) {
      case 'read_file': return await readFileTool(normalizedArgs, root, skills)
      case 'write_file': return await writeFileTool(normalizedArgs, root)
      case 'edit_file': return await editFileTool(normalizedArgs, root)
      case 'list_files': return await listFilesTool(normalizedArgs, root)
      case 'search': return await searchTool(normalizedArgs, root)
      case 'run_command': return await runCommandTool(normalizedArgs, root, signal)
      default: return `Outil inconnu : ${name}. Outils disponibles : ${Object.keys(TOOL_KIND).join(', ')}.`
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return `Erreur (${name}) : ${message}`
  }
}

export { getToolContext, detectTools, TOOL_KIND, executeTool, resolveInside, readableOutside }
