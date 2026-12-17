import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { structuredPatch, type StructuredPatchHunk } from 'diff'
import { decodeText } from './file-content.ts'
import { resolveInside, workspaceFiles } from './tools.ts'
import { projectFile } from '../validation/project.ts'
import { isProjectPath } from '../shared/composer.ts'

export interface TextChange {
  path: string
  before: string | null
  after: string | null
}

export interface FileReview {
  path: string
  virtual: boolean
  status: 'added' | 'removed' | 'modified'
  additions?: number
  deletions?: number
  hunks?: StructuredPatchHunk[]
}

export function reviewFile({ path, before, after }: TextChange, virtual = false): FileReview | undefined {
  if (before === after || !isProjectPath(path)) return
  const file: FileReview = { path, virtual, status: before === null ? 'added' : after === null ? 'removed' : 'modified' }
  const patch = structuredPatch(path, path, before ?? '', after ?? '', '', '', { context: 3, timeout: 150 })
  if (!patch) return file
  let additions = 0
  let deletions = 0
  for (const hunk of patch.hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) additions++
      if (line.startsWith('-')) deletions++
    }
  }
  return { ...file, additions, deletions, hunks: patch.hunks }
}

// null désigne un fichier absent. Une lecture refusée ou non textuelle ne vaut pas une suppression.
async function snapshot(root: string, path: string): Promise<string | null | undefined> {
  try {
    const info = await lstat(join(root, path))
    if (!info.isFile() || info.size > 2 * 1024 * 1024) return
    const file = await projectFile(root, path)
    if (file) return decodeText(await readFile(file))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
  }
}

const excluded = /(^|\/)(\.|dist\/|build\/|coverage\/|vendor\/|target\/|secrets?\.|credentials\.)/i

export class TaskReview {
  private readonly before = new Map<string, string | null>()
  private initialPaths?: Set<string>

  constructor(private readonly root: string) {}

  async watchFile(value: unknown): Promise<void> {
    let path
    try { path = resolveInside(this.root, value).rel } catch { return }
    if (this.before.has(path)) return
    const original = await snapshot(this.root, path)
    if (original !== undefined) this.before.set(path, original)
  }

  // Les commandes hôtes n'annoncent pas leurs fichiers cibles. Limiter la copie à un
  // instantané texte en mémoire, pris une seule fois par tâche après approbation.
  async watchCommand(signal: AbortSignal): Promise<void> {
    if (this.initialPaths) return
    const paths = await workspaceFiles(this.root, '.')
    this.initialPaths = new Set(paths)
    let remaining = 12 * 1024 * 1024
    for (const path of paths) {
      signal.throwIfAborted()
      if (remaining <= 0 || this.before.size >= 2500) break
      if (excluded.test(path) || this.before.has(path)) continue
      await this.watchFile(path)
      remaining -= Buffer.byteLength(this.before.get(path) ?? '')
    }
  }

  async finish(): Promise<FileReview[]> {
    const files: FileReview[] = []
    if (this.initialPaths) {
      for (const path of await workspaceFiles(this.root, '.')) {
        if (this.before.size >= 2500) break
        if (!excluded.test(path) && !this.initialPaths.has(path) && !this.before.has(path)) this.before.set(path, null)
      }
    }
    for (const [path, before] of this.before) {
      const after = await snapshot(this.root, path)
      if (after === undefined) continue
      const file = reviewFile({ path, before, after })
      if (file) files.push(file)
    }
    return files
  }
}

export function reviewSummary(runId: string, files: FileReview[]) {
  return { runId, canView: true, canUndo: false,
    files: files.map(({ path, virtual, status, additions, deletions }) => ({ path, virtual, status, additions, deletions })) }
}
