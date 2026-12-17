import { open, readFile, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { parse } from 'yaml'
import { piHomeDir } from './pi-history.ts'
import { userdataDir } from '../config/desktop-settings.ts'

export type Profile = 'pi' | 'dsh'
interface ModelIdentity { harness?: string; id?: string }
interface ContextFile { path: string; content: string }
interface SkillMetadata { name?: unknown; description?: unknown; 'disable-model-invocation'?: unknown; 'user-invocable'?: unknown }
export interface SkillEntry {
  name: string
  displayName: string
  detail: string
  path: string
  local: boolean
  manual: boolean
  userInvocable: boolean
}

function profileForModel(model?: ModelIdentity): Profile {
  if (model?.harness === 'pi') return 'pi'
  return model?.harness === 'deepseek' || model?.harness === 'dsh' || /^deepseek-v4\.1-flash(?:-fast)?(?:-\d{4})?$/i.test(model?.id || '') ? 'dsh' : 'pi'
}

function profileDir(profile: Profile): string {
  return profile === 'dsh' ? join(userdataDir(), 'deepai', 'dsh') : piHomeDir()
}

const contextNames = ['AGENTS.override.md', 'AGENTS.md', 'AGENTS.MD', 'CLAUDE.md', 'CLAUDE.MD']
const frontmatter = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/

function escapeXml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

function ancestors(cwd?: string): string[] {
  const dirs = []
  if (cwd) {
    for (let dir = resolve(cwd); ; dir = dirname(dir)) {
      dirs.push(dir)
      if (dir === dirname(dir)) break
    }
  }
  return dirs
}

async function projectDirs(cwd?: string): Promise<string[]> {
  const dirs = ancestors(cwd)
  for (const [index, dir] of dirs.entries()) {
    if (await stat(join(dir, '.git')).catch(() => false)) return dirs.slice(0, index + 1).reverse()
  }
  return dirs.slice(0, 1)
}

async function instructionsIn(dir: string, names: readonly string[] = contextNames): Promise<ContextFile | undefined> {
  for (const name of names) {
    const path = join(dir, name)
    try {
      const content = (await readFile(path, 'utf8')).replace(/^\uFEFF/, '').trim()
      return { path, content }
    } catch { /* Essayer le prochain nom reconnu par Pi. */ }
  }
}

async function loadAgentsContext(cwd: string | undefined, { profile = 'pi', agentDir = profileDir(profile), home = homedir() }: { profile?: Profile; agentDir?: string; home?: string } = {}): Promise<string> {
  const shared = await instructionsIn(join(home, '.agents'), ['AGENTS.md'])
  const global = await instructionsIn(agentDir, profile === 'dsh' ? ['AGENTS.md'] : contextNames)
  const dirs = profile === 'dsh' ? await projectDirs(cwd) : ancestors(cwd).reverse()
  const parents = await Promise.all(dirs.map(dir => profile === 'dsh'
    ? Promise.all([instructionsIn(dir, ['AGENTS.md', 'CLAUDE.md']), instructionsIn(dir, ['AGENTS.local.md', 'CLAUDE.local.md'])])
    : instructionsIn(dir)))
  const blocks: string[] = []
  const seen = new Set<string>()
  for (const file of [shared, global, ...parents.flat()]) {
    if (!file?.content || seen.has(file.content)) continue
    seen.add(file.content)
    blocks.push('<project_instructions path="' + escapeXml(file.path) + '">\n' + file.content + '\n</project_instructions>')
  }
  return blocks.length ? 'Project-specific instructions and guidelines:\n' + blocks.join('\n\n') : ''
}

async function entries(dir: string): Promise<import('node:fs').Dirent[]> {
  return readdir(dir, { withFileTypes: true }).catch(() => [])
}

async function skillMetadata(path: string): Promise<SkillMetadata | undefined> {
  const file = await open(path, 'r')
  try {
    const prefix = Buffer.alloc(16384)
    const { bytesRead } = await file.read(prefix)
    const header = frontmatter.exec(prefix.toString('utf8', 0, bytesRead))
    if (header) {
      const value: unknown = parse(header[1], { maxAliasCount: 0, logLevel: 'error' })
      return value && typeof value === 'object' ? value as SkillMetadata : undefined
    }
  } finally {
    await file.close()
  }
}

async function loadSkills(cwd: string | undefined, { profile = 'pi', agentDir = profileDir(profile), home = homedir() }: { profile?: Profile; agentDir?: string; home?: string } = {}): Promise<SkillEntry[]> {
  const found = new Map<string, SkillEntry>()
  const visited = new Set<string>()
  async function add(path: string, local: boolean): Promise<void> {
    try {
      const data = await skillMetadata(path)
      if (typeof data?.description !== 'string' || !data.description.trim()) return
      const name = (typeof data.name === 'string' && data.name.trim()) || basename(dirname(path))
      if (found.has(name) || /\s/.test(name)) return
      found.set(name, {
        name, displayName: name, detail: data.description.trim(), path, local,
        manual: data['disable-model-invocation'] === true,
        userInvocable: profile !== 'dsh' || data['user-invocable'] !== false
      })
    } catch { /* Une fiche illisible ne doit pas masquer les autres skills. */ }
  }

  async function scan(dir: string, local: boolean, mode: 'pi' | 'agents', top = true): Promise<void> {
    const canonical = await realpath(dir).catch(() => undefined)
    if (!canonical || visited.has(canonical)) return
    visited.add(canonical)
    const files = await entries(dir)
    if (files.some(entry => entry.name === 'SKILL.md')) {
      await add(join(dir, 'SKILL.md'), local)
      return
    }
    for (const entry of files) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
      const path = join(dir, entry.name)
      const info = entry.isSymbolicLink() ? await stat(path).catch(() => null) : entry
      if (info?.isDirectory()) await scan(path, local, mode, false)
      else if (info?.isFile() && entry.name.endsWith('.md') && (mode === 'pi' ? top : !top)) await add(path, local)
    }
  }

  if (profile === 'dsh') {
    const [project] = await projectDirs(cwd)
    if (project) {
      await scan(join(project, '.dsh', 'skills'), true, 'agents')
      await scan(join(project, '.agents', 'skills'), true, 'agents')
    }
    await scan(join(home, '.dsh', 'skills'), false, 'agents')
    await scan(join(agentDir, 'skills'), false, 'agents')
    await scan(join(home, '.agents', 'skills'), false, 'agents')
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
  }
  if (cwd) {
    await scan(join(cwd, '.pi', 'skills'), true, 'pi')
    for (const dir of ancestors(cwd)) {
      await scan(join(dir, '.agents', 'skills'), dir !== home, 'agents')
      if (await stat(join(dir, '.git')).catch(() => false)) break
    }
    await scan(join(cwd, '.claude', 'skills'), true, 'agents')
  }
  await scan(join(agentDir, 'skills'), false, 'pi')
  await scan(join(home, '.agents', 'skills'), false, 'agents')
  await scan(join(home, '.claude', 'skills'), false, 'agents')
  await scan(join(home, '.pi', 'agent', 'skills'), false, 'pi')
  for (const root of [join(home, '.agents', 'packages'), join(agentDir, 'packages')]) {
    for (const pkg of await entries(root)) {
      if (pkg.isDirectory()) await scan(join(root, pkg.name, 'skills'), false, 'pi')
    }
  }
  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
}

function skillCatalog(skills: SkillEntry[], profile: Profile = 'pi'): string {
  const items = skills.filter(skill => !skill.manual).map(({ name, detail, path }) =>
    '<skill><name>' + escapeXml(name) + '</name><description>' + escapeXml(detail) +
    '</description>' + (profile === 'dsh' ? '' : '<location>' + escapeXml(path) + '</location>') + '</skill>')
  if (!items.length) return ''
  const hint = profile === 'dsh'
    ? 'Use the skill tool with the exact name for a matching task, unless its skill_content is already provided.'
    : 'Use read_file to load a matching skill before applying it. Resolve relative references from its directory.'
  return hint + '\n' +
    '<available_skills>\n' + items.join('\n') + '\n</available_skills>'
}

const skillTool: import('../types.ts').ToolDefinition = {
  type: 'function',
  function: {
    name: 'skill', description: 'Load the instructions and reference directory for a skill from the catalog.',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false }
  }
}

async function loadSkillBlock(skill: SkillEntry | undefined, profile: Profile): Promise<string | undefined> {
  if (!skill) return
  const raw = await readFile(skill.path, 'utf8').catch(() => undefined)
  if (!raw) return
  const name = escapeXml(skill.name)
  const dir = dirname(skill.path)
  const body = raw.replace(frontmatter, '').trim()
  if (profile === 'dsh') {
    return `<skill_content name="${name}">\n<skill_resources>${escapeXml(dir)}</skill_resources>\n\n<skill_instructions>\n${body}\n</skill_instructions>\n</skill_content>`
  }
  return `<skill name="${name}" location="${escapeXml(skill.path)}">\nReferences are relative to ${dir}.\n\n${body}\n</skill>`
}

async function expandSkillMentions(skills: SkillEntry[], text: string, profile: Profile = 'pi'): Promise<string> {
  const byName = new Map(skills.filter(skill => skill.userInvocable !== false).map(skill => [skill.name.toLowerCase(), skill]))
  const seen = new Set()
  let leading = ''
  let body = text
  const blocks = []
  for (const match of text.matchAll(/(?:^|\s)(\/skill:|[/$])([\p{L}\p{N}][\p{L}\p{N}_.:-]*)(?=\s|$|[,!?;])/gu)) {
    const name = match[2].replace(/[.:]+$/, '').toLowerCase()
    const skill = byName.get(name)
    if (!skill || seen.has(skill.path)) continue
    const block = await loadSkillBlock(skill, profile)
    if (!block) continue
    seen.add(skill.path)
    if (match.index === 0 && match[1].startsWith('/')) {
      leading = block
      body = text.slice(match[0].length).trimStart()
    } else blocks.push(block)
  }
  return [leading, body, ...blocks].filter(Boolean).join('\n\n')
}

export { profileForModel, profileDir, loadAgentsContext, loadSkills, skillCatalog, skillTool, loadSkillBlock, expandSkillMentions }
