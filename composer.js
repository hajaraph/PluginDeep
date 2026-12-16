const { basename, relative, isAbsolute, join, sep } = require('node:path')
const { realpath, stat } = require('node:fs/promises')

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

module.exports = { projectFiles, fileReference, folderReference, resolveFolderMention, resolveMention }
