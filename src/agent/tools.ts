import { readFile, writeFile, mkdir, readdir, stat, realpath } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize, relative, resolve } from 'node:path'
import { runCommandTool } from './native-shell.ts'
import { isProjectPath } from '../shared/composer.ts'

type ToolArgs = Record<string, unknown>
interface SkillReference { path: string }

const MAX_READ_LINES = 200
const MAX_CHARS = 12000
const MAX_MATCHES = 30
const MAX_LIST = 200
const MAX_SCAN = 20000

const TOOL_KIND = {
  read_file: 'read', list_files: 'read', search: 'read', skill: 'read', tool_search: 'read',
  write_file: 'write', edit_file: 'write', run_host_command: 'command'
} as const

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
  web_search: { q: 'query' },
  run_command: { cmd: 'command' },
  run_host_command: { cmd: 'command' }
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

async function executeTool(name: string, args: unknown, root: string, signal?: AbortSignal, skills: SkillReference[] = []): Promise<string> {
  const normalizedArgs = normalizeArgs(name, args)
  try {
    switch (name) {
      case 'read_file': return await readFileTool(normalizedArgs, root, skills)
      case 'write_file': return await writeFileTool(normalizedArgs, root)
      case 'edit_file': return await editFileTool(normalizedArgs, root)
      case 'list_files': return await listFilesTool(normalizedArgs, root)
      case 'search': return await searchTool(normalizedArgs, root)
      case 'run_host_command': return await runCommandTool(normalizedArgs, root, signal)
      default: return `Outil inconnu : ${name}. Outils disponibles : ${Object.keys(TOOL_KIND).join(', ')}.`
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return `Erreur (${name}) : ${message}`
  }
}

export { TOOL_KIND, executeTool, resolveInside, readableOutside, workspaceFiles, normalizeArgs }
