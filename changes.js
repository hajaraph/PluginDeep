const { createHash } = require('node:crypto')
const { open } = require('node:fs/promises')
const { isUtf8 } = require('node:buffer')
const { applyPatch, parsePatch, reversePatch, structuredPatch, formatPatch, FILE_HEADERS_ONLY } = require('diff')
const { projectFiles, fileReference, resolveMention } = require('./composer')

const hash = text => createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0').update(text).digest('hex')

async function readText(cwd, path) {
  let handle
  try {
    const target = await resolveMention(cwd, path, true)
    if (!target) return
    handle = await open(target, 'r')
    const { size } = await handle.stat()
    if (size > 512 * 1024) return
    const buffer = Buffer.alloc(size + 1)
    const { bytesRead } = await handle.read(buffer)
    const data = buffer.subarray(0, bytesRead)
    if (bytesRead === size && !data.includes(0) && isUtf8(data)) return data.toString('utf8')
  } catch {
    // Un fichier absent ou illisible ne constitue pas une version vide.
  } finally {
    await handle?.close()
  }
}

async function captureFiles(cwd, uris) {
  const before = new Map()
  const files = [...projectFiles(cwd, uris)].filter(path =>
    !/(?:^|\/)(?:dist|build|coverage|vendor|out|target|\.[^/]+)\/|secret|credential|password|token|private[_-]?key|(?:^|\/)\.[^/]+rc$/i.test(path))
  let remaining = 12 * 1024 * 1024
  for (let i = 0; i < files.length && remaining > 0; i += 12) {
    await Promise.all(files.slice(i, i + 12).map(async path => {
      const text = await readText(cwd, path)
      if (text === undefined) return
      remaining -= Buffer.byteLength(text)
      if (remaining >= 0) before.set(path.toLowerCase(), text)
    }))
  }
  return before
}

async function localChange(cwd, path, before) {
  const after = await readText(cwd, path)
  if (after === undefined) return
  if (before === after) return { path, patch: '' }
  const diff = structuredPatch('a/' + path, 'b/' + path, before, after, '', '', { timeout: 50 })
  if (!diff) return
  const patch = 'index ' + hash(before) + '..' + hash(after) + ' 100644\n' + formatPatch(diff, FILE_HEADERS_ONLY)
  let additions = 0, deletions = 0
  for (const hunk of diff.hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) additions++
      if (line.startsWith('-')) deletions++
    }
  }
  return { path, additions, deletions, patch }
}

function recordChange(runs, item) {
  if (!item.runId || !['file_change', 'checkpoint'].includes(item.type)) return
  let run = runs.get(item.runId)
  if (!run) runs.set(item.runId, run = { items: new Map() })
  if (item.type === 'checkpoint') {
    if (item.status === 'ready') run.checkpoint = item
    else if (item.status === 'completed') run.files = item.files
  } else if (item.status === 'completed') {
    const { fileName, additions, deletions, changes, diffStr } = item
    run.items.set(item.id, { fileName, additions, deletions, changes, diffStr })
  } else run.items.delete(item.id)
  return run
}

function changeSummary(cwd, runId, run, local = []) {
  const files = new Map()
  let blocked = false
  function add(path, additions, deletions) {
    const name = fileReference(cwd, path)?.path
    if (!name) { blocked = true; return }
    const key = name.toLowerCase()
    const previous = files.get(key)
    const sum = (value, field) => Number.isInteger(value) && (!previous || previous[field] != null) ?
      value + (previous?.[field] || 0) : null
    files.set(key, { path: name, additions: sum(additions, 'additions'), deletions: sum(deletions, 'deletions') })
  }
  const snapshot = run.checkpoint?.files?.length ? run.checkpoint.files : run.files
  const patches = []
  const captured = new Set(local.map(file => file.path.toLowerCase()))
  if (snapshot?.length) {
    for (const file of snapshot) add(file.path, file.additions, file.deletions)
  }
  for (const item of run.items.values()) {
    const patch = item.diffStr
    const paths = item.changes?.length ? item.changes.map(c => c.path) : [item.fileName]
    if (patch && !paths.every(path => captured.has(fileReference(cwd, path)?.path.toLowerCase()))) patches.push(patch)
    if (snapshot?.length) continue
    if (paths.length > 1) {
      for (const path of paths) add(path)
      continue
    }
    const count = pattern => patch ? (patch.match(pattern) || []).length : null
    add(paths[0], item.additions ?? count(/^\+(?!\+\+ )/gm), item.deletions ?? count(/^-(?!-- )/gm))
  }
  const verified = []
  for (const { patch, path, additions, deletions } of local) {
    const key = path.toLowerCase()
    if (!files.has(key)) continue
    if (!patch) files.delete(key)
    else {
      files.set(key, { path, additions, deletions })
      verified.push(patch)
    }
  }
  run.verified = !blocked && verified.length > 0 && verified.length === files.size
  run.patch = blocked ? '' : [...verified, ...patches].join('\n')
  run.to = !blocked && run.checkpoint?.appRunOrdinal
  return { runId, files: [...files.values()], canView: Boolean(run.to || run.patch), canUndo: Boolean(run.to || run.verified) }
}

// Only reverse ordinary edits whose before and after contents match the recorded blob IDs.
function reverseEdits(diff, files) {
  const hashes = [...diff.matchAll(/^index ([a-f0-9]{7,40})\.\.([a-f0-9]{7,40}) 100(?:644|755)\r?$/gm)]
  const patches = parsePatch(diff)
  if (!files.length || patches.length !== files.length || hashes.length !== files.length) return
  const paths = new Set(files.map(file => file.path))
  const edits = []
  for (const [index, patch] of patches.entries()) {
    const path = patch.newFileName?.slice(2)
    if (!paths.delete(path) || patch.oldFileName !== 'a/' + path || patch.newFileName !== 'b/' + path || !patch.hunks.length) return
    const [, before, after] = hashes[index]
    edits.push({ path, restore(text) {
      if (!hash(text).startsWith(after)) return
      const original = applyPatch(text, reversePatch(patch))
      if (typeof original === 'string' && hash(original).startsWith(before)) return original
    } })
  }
  return edits
}

module.exports = { recordChange, changeSummary, reverseEdits, captureFiles, localChange }
