const { randomUUID } = require('node:crypto')
const { basename, normalize, relative, isAbsolute, join, sep } = require('node:path')
const { open, readdir, realpath, stat } = require('node:fs/promises')
const { homedir } = require('node:os')

const skillName = /^[\p{L}\p{N}._:-]{1,255}$/u
const fileLabel = path => /\s/.test(path) ? '@"' + path + '"' : '@' + path

function projectFiles(root, uris) {
  const files = new Set()
  for (const uri of uris) {
    if (uri.scheme !== 'file') continue
    const path = relative(root, uri.fsPath).replaceAll('\\', '/')
    if (!path || isAbsolute(path) || path.length > 2048 || /(^|\/)(?:\.\.|\.git|\.codegraph|node_modules|\.ssh)(\/|$)/i.test(path)) continue
    if (/(^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)|credentials\.json)$|\.(?:pem|key|pfx|p12)$/i.test(path)) continue
    files.add(path)
  }
  return files
}

function fileReference(root, value) {
  if (!root || typeof value !== 'string' || value.length > 2048) return
  const suffix = value.match(/(?:#L|:)([1-9]\d{0,6})(?:-L?\d+|:\d+)?$/i)
  let path = value.slice(0, suffix?.index).replaceAll('\\', '/')
  if (/^\/\/|(?:^|\/)\.\.(?:\/|$)|[\x00-\x1f?*<>|"]|(?:^|\/)(?:con|prn|aux|nul|com\d|lpt\d)(?:[./]|$)/i.test(path)) return
  if (isAbsolute(path)) path = relative(root, path).replaceAll('\\', '/')
  else if (path.split('/')[0].toLowerCase() === basename(root).toLowerCase()) path = path.slice(basename(root).length + 1)
  path = path.replace(/^\.\//, '')
  if (!path || path.includes(':') || !projectFiles(root, [{ scheme: 'file', fsPath: join(root, path) }]).has(path)) return
  return { path, line: suffix ? Number(suffix[1]) : undefined }
}

function folderReference(root, value) {
  const ref = fileReference(root, typeof value === 'string' ? value.replace(/[\\/]$/, '') : value)
  return ref && !ref.line && { ...ref, folder: true }
}

async function resolveFolderMention(root, path) {
  const ref = folderReference(root, path)
  if (!ref) return
  const [base, target] = await Promise.all([realpath(root), realpath(join(root, ref.path))])
  const resolvedPath = relative(base, target)
  if (resolvedPath === '..' || resolvedPath.startsWith('..' + sep) || isAbsolute(resolvedPath)) return
  if (projectFiles(base, [{ scheme: 'file', fsPath: target }]).size && (await stat(target)).isDirectory()) return target
}

async function resolveMention(root, path, direct = false) {
  if (typeof path !== 'string' || /[:\\\x00-\x1f]/.test(path)) return
  const file = { scheme: 'file', fsPath: join(root, path) }
  if (!projectFiles(root, [file]).has(path)) return
  const [base, target] = await Promise.all([realpath(root), realpath(file.fsPath)])
  if (direct && relative(join(base, path), target)) return
  if (projectFiles(base, [{ scheme: 'file', fsPath: target }]).size && (await stat(target)).isFile()) return target
}

async function readSkill(dir, folder) {
  let file
  try {
    const path = await resolveMention(dir, folder + '/SKILL.md')
    if (!path) return
    file = await open(path, 'r')
    const buffer = Buffer.alloc(12288)
    const { bytesRead } = await file.read(buffer)
    const source = buffer.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, '')
    const header = source.match(/^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/)
    const field = pattern => header?.[1].match(pattern)?.[1]?.trim().replace(/^(['"])(.*)\1$/, '$2')
    const declared = field(/^name:[ \t]*(.+)$/m)
    const name = declared && skillName.test(declared) ? declared : folder
    const heading = source.slice(header?.[0].length || 0).match(/^#\s+(.+)$/m)?.[1]?.trim()
    const displayName = field(/^display[_-]?name:[ \t]*(.+)$/im) || (declared !== folder && declared) || heading || name
    return { name, displayName: displayName.slice(0, 160), path, local: true, enabled: true,
      userInvocable: !/^user-invocable:[ \t]*false[ \t]*$/im.test(header?.[1] || '') }
  } catch {
    return
  } finally {
    await file?.close()
  }
}

// Pi peut charger ces dossiers sans déclarer ses Skills à DeepAI.
async function piSkills(cwd) {
  const folders = [join(cwd, '.agents'), join(cwd, '.pi'), join(homedir(), '.agents'), join(homedir(), '.pi', 'agent')]
  const skills = new Map()
  for (const folder of folders) {
    const dir = join(folder, 'skills')
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    const dirs = entries.filter(e => e.isDirectory() && !e.name.startsWith('.'))
    for (let i = 0; i < dirs.length; i += 16) {
      const batch = await Promise.all(dirs.slice(i, i + 16).map(e => readSkill(dir, e.name)))
      for (const skill of batch) if (skill && !skills.has(skill.name)) skills.set(skill.name, skill)
    }
  }
  return [...skills.values()].sort((a, b) => a.displayName.localeCompare(b.displayName))
}

function catalog(provider, cwd, local = []) {
  const snapshot = cwd && provider?.workspaceSnapshots?.find(s => normalize(s.cwd).toLowerCase() === normalize(cwd).toLowerCase())
  const source = snapshot || provider
  const skills = new Map()
  const commands = new Map()
  for (const command of source?.slashCommands || []) {
    const name = command.name.replace(/^\//, '')
    if (skillName.test(name)) commands.set(name, { name, detail: command.description?.slice(0, 180) })
  }
  const listed = source?.skills || []
  const available = provider?.driver === 'pi' && !listed.length ? local : listed
  for (const item of available) {
    if (!item.enabled || item.userInvocable === false || !skillName.test(item.name)) continue
    const name = item.name
    const detail = (item.shortDescription || item.description)?.slice(0, 180)
    const displayName = item.displayName || local.find(skill => skill.name === name)?.displayName || name
    if (item.userInvocationOnly) commands.set(name, { name, displayName, detail, skill: true })
    else skills.set(name, { name, displayName, detail, local: item.local })
  }
  return { skills, commands, available }
}

function mcpTool(item) {
  if (item.type !== 'dynamic_tool' || typeof item.toolName !== 'string') return
  const name = item.toolName
  if (/^mcp__[\w.-]+__[\w.-]+$/i.test(name) || /^(?:deepai|t3)[-_]code\.[\w.-]+$/i.test(name)) return name
  const app = item.output?.t3McpApp
  if ((app || item.toolSource?.key?.startsWith('mcp:')) && /^[\w.-]+$/.test(name)) return name
}

// Ignorer les mentions dans le code à l’envoi comme à l’affichage.
const tokens = /^\x60{3}[\s\S]*?(?:^\x60{3,}.*$|(?![\s\S]))|\x60[^\x60\n]*\x60|(?<!\S)(?:@(?:"([^"\n]+)"|(\S+))|[/$]([\p{L}\p{N}_.:-]+))(?=\s|$)/gmu
const unpunctuated = path => path.replace(/[.,;:!?]+$/, '')

function compose(text, files, skills, cwd, folders = new Set()) {
  const records = []
  const paths = []
  const body = text.replace(tokens, (token, quoted, path, name) => {
    const file = quoted || (path && !files.has(path) ? unpunctuated(path) : path)
    if (paths.length + records.length > 200) return token
    const folder = folders.has(file)
    if (file && (folder || files.has(file))) {
      const absolute = join(cwd, file)
      if (!fileReference(cwd, absolute)) return token
      paths.push(file + (folder ? '/' : ''))
      const label = basename(file).replace(/[[\]\\]/g, '\\$&')
      const href = encodeURI(absolute.replaceAll('\\', '/') + (folder ? '/' : '')).replace(/[()#?]/g, char => '%' + char.charCodeAt(0).toString(16).toUpperCase())
      return '[' + label + '](' + href + ')' + (path ? path.slice(file.length) : '')
    }

    if (!name || !skills.has(name)) return token
    const label = ('$' + (skills.get(name).displayName || name)).replace(/[[\]\\\r\n]/g, ' ').slice(0, 200)
    const contextId = randomUUID()
    records.push({ version: 1, contextId, label, kind: 'skill', name })
    return '[' + label + '](t3-context://v1/skill/' + contextId + ')'
  })
  if (paths.length + records.length > 200 || body.length > 100000) return
  if (records.length) return { text: body, context: { version: 1, records } }
  if (paths.length && !body.startsWith('/')) return { text: body, paths: [...new Set(paths)] }
  return { text: body }
}

function displayText(text, context, mentions, cwd) {
  const refs = context?.records || []
  if (!refs.length && !cwd) return text
  // Les versions 0.7.26 à 0.7.28 ajoutaient les fichiers au message.
  if (refs.length && text.endsWith('\n</plugin-deep-files>')) {
    const start = text.indexOf('\n\n<plugin-deep-files id="' + refs[0].contextId + '">\n')
    if (start > 0) text = text.slice(0, start)
  }
  if (mentions && refs.length) {
    const files = refs.filter(ref => ref.kind === 'mention')
    let index = 0
    text = text.replace(tokens, (token, quoted, path) => {
      const ref = files[index]
      if (!ref || !(quoted || path)) return token
      if (ref.path !== (quoted || path) && (!path || ref.path !== unpunctuated(path))) return token
      index++
      return '[ref](t3-context://v1/mention/' + ref.contextId + ')' + (path ? path.slice(ref.path.length) : '')
    })
  }
  const records = new Map(refs.map(r => [r.contextId, r]))
  return text.replace(/^\x60{3}[\s\S]*?(?:^\x60{3,}.*$|(?![\s\S]))|\x60[^\x60\n]*\x60|\[((?:\\.|[^\]\\\n]){0,512})\]\((?:t3-context:\/\/v1\/(mention|skill)\/([\w-]+)|([^\s)]+))\)/gm, (link, label, kind, id, href) => {
    if (href && cwd) {
      let absolute
      try { absolute = decodeURIComponent(href) } catch { return link }
      if (!isAbsolute(absolute) || basename(absolute) !== label.replace(/\\(.)/g, '$1')) return link
      const ref = fileReference(cwd, absolute)
      if (!ref) return link
      if (!mentions) return fileLabel(ref.path)
      const key = randomUUID()
      mentions.push({ id: key, path: ref.path, absolute: normalize(absolute), folder: /[\\/]$/.test(absolute) })
      return '[ref](t3-context://v1/mention/' + key + ')'
    }
    const ref = records.get(id)
    if (!kind || ref?.kind !== kind) return link
    if (mentions && (kind === 'mention' ? typeof ref.path === 'string' : skillName.test(ref.name))) {
      mentions.push(kind === 'mention' ? { id, path: ref.path } :
        { id, name: ref.name, displayName: ref.label?.replace(/^[$/]/, '') || ref.name })
      return '[ref](t3-context://v1/' + kind + '/' + id + ')'
    }
    return kind === 'mention' ? fileLabel(ref.path) : '/' + ref.name
  })
}

module.exports = { projectFiles, fileReference, folderReference, resolveFolderMention, resolveMention, readSkill, piSkills, catalog, mcpTool, compose, displayText }
