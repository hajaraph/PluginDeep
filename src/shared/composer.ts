import { basename, relative, isAbsolute, join, sep } from 'node:path'
import { realpath, stat } from 'node:fs/promises'
import type { Uri } from 'vscode'

export interface FileReference {
  path: string
  line?: number
  folder?: true
}

type FileUri = Pick<Uri, 'scheme' | 'fsPath'>

export function isProjectPath(path: string): boolean {
  if (!path || isAbsolute(path) || path.length > 2048 || /(^|\/)(?:\.\.|\.git|\.codegraph|node_modules|\.ssh)(\/|$)/i.test(path)) return false
  return !/(^|\/)(?:\.env(?:\..*)?|\.npmrc|\.netrc|id_(rsa|dsa|ecdsa|ed25519)|credentials\.json)$|\.(?:pem|key|pfx|p12)$/i.test(path)
}

function projectFiles(root: string, uris: readonly FileUri[]): Set<string> {
  const files = new Set<string>()
  for (const uri of uris) {
    if (uri.scheme !== 'file') continue
    const path = relative(root, uri.fsPath).replaceAll('\\', '/')
    if (isProjectPath(path)) files.add(path)
  }
  return files
}

function fileReference(root: string | undefined, value: unknown): FileReference | undefined {
  if (!root || typeof value !== 'string' || value.length > 2048) return
  const suffix = value.match(/(?:#L|:)([1-9]\d{0,6})(?:-L?\d+|:\d+)?$/i)
  let path = value.slice(0, suffix?.index).replaceAll('\\', '/')
  if (/^\/\/|(?:^|\/)\.\.(?:\/|$)|[\x00-\x1f?*<>|"]|(?:^|\/)(?:con|prn|aux|nul|com\d|lpt\d)(?:[./]|$)/i.test(path)) return
  if (isAbsolute(path)) path = relative(root, path).replaceAll('\\', '/')
  else if (path.split('/')[0].toLowerCase() === basename(root).toLowerCase()) path = path.slice(basename(root).length + 1)
  path = path.replace(/^\.\//, '')
  if (!path || path.includes(':') || !projectFiles(root, [{ scheme: 'file', fsPath: join(root, path) }]).has(path)) return
  return { path, ...(suffix ? { line: Number(suffix[1]) } : {}) }
}

function folderReference(root: string | undefined, value: unknown): FileReference | undefined {
  const ref = fileReference(root, typeof value === 'string' ? value.replace(/[\\/]$/, '') : value)
  return ref && !ref.line ? { ...ref, folder: true } : undefined
}

async function resolveFolderMention(root: string, path: string): Promise<string | undefined> {
  const ref = folderReference(root, path)
  if (!ref) return
  const [base, target] = await Promise.all([realpath(root), realpath(join(root, ref.path))])
  const resolvedPath = relative(base, target)
  if (resolvedPath === '..' || resolvedPath.startsWith('..' + sep) || isAbsolute(resolvedPath)) return
  if (projectFiles(base, [{ scheme: 'file', fsPath: target }]).size && (await stat(target)).isDirectory()) return target
}

async function resolveMention(root: string, path: string, direct = false): Promise<string | undefined> {
  if (typeof path !== 'string' || /[:\\\x00-\x1f]/.test(path)) return
  const file = { scheme: 'file', fsPath: join(root, path) }
  if (!projectFiles(root, [file]).has(path)) return
  const [base, target] = await Promise.all([realpath(root), realpath(file.fsPath)])
  if (direct && relative(join(base, path), target)) return
  if (projectFiles(base, [{ scheme: 'file', fsPath: target }]).size && (await stat(target)).isFile()) return target
}

export { projectFiles, fileReference, folderReference, resolveFolderMention, resolveMention }
