import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { Worker } from 'node:worker_threads'
import { workspaceFiles, normalizeArgs } from '../agent/tools.ts'
import { decodeText, imageType, MAX_IMAGE_BYTES, readContent } from '../agent/file-content.ts'
import { projectFile, type Report } from './project.ts'

export class Sandbox {
  private worker?: Worker
  private busy = false
  private disposed = false
  private omitted = 0
  readonly root: string

  constructor(root: string) { this.root = root }

  private async create(signal: AbortSignal) {
    const files: Record<string, string | Uint8Array> = {}
    let bytes = 0
    let count = 0
    const paths = await workspaceFiles(this.root, '.')
    const imagePath = /\.(?:png|jpe?g|webp|gif)$/i
    // Garder le budget de la copie en priorité pour le code.
    paths.sort((a, b) => Number(imagePath.test(a)) - Number(imagePath.test(b)))
    for (const path of paths) {
      signal.throwIfAborted()
      if (this.disposed) throw new Error('Sandbox closed')
      if (/(^|\/)(\.|dist\/|build\/|coverage\/|vendor\/|target\/|secrets?\.|credentials\.)/i.test(path)) continue
      if (count >= 2500 || bytes >= 12 * 1024 * 1024) { this.omitted++; continue }
      const file = await projectFile(this.root, path)
      if (!file) continue
      const info = await stat(file).catch(() => undefined)
      const limit = imagePath.test(path) ? MAX_IMAGE_BYTES : 1024 * 1024
      if (!info || info.size > limit || bytes + info.size > 12 * 1024 * 1024) { this.omitted++; continue }
      const data = await readFile(file).catch(() => undefined)
      if (!data) continue
      const content = imageType(data) ? data : decodeText(data)
      if (content === undefined) continue
      files['/project/' + path] = content
      bytes += data.length
      count++
    }
    signal.throwIfAborted()
    if (this.disposed) throw new Error('Sandbox closed')
    const worker = new Worker(join(__dirname, 'shell-worker.mjs'), {
      env: {}, execArgv: [], workerData: { files },
      resourceLimits: { maxOldGenerationSizeMb: 160, maxYoungGenerationSizeMb: 16 }
    })
    worker.on('error', () => { this.disposed = true })
    worker.on('exit', () => { this.disposed = true })
    return worker
  }

  dispose() {
    this.disposed = true
    if (this.worker) void this.worker.terminate()
  }

  async execute(name: string, args: unknown, signal: AbortSignal): Promise<Report> {
    if (this.busy || this.disposed) throw new Error('Sandbox busy or closed. Reset it before continuing.')
    this.busy = true
    try {
      const worker = this.worker ??= await this.create(signal)
      signal.throwIfAborted()
      return await new Promise<Report>((resolve, reject) => {
        const abort = () => this.dispose()
        const timer = setTimeout(abort, 10000)
        const cleanup = () => {
          clearTimeout(timer)
          signal.removeEventListener('abort', abort)
          worker.off('message', done)
          worker.off('exit', exit)
        }
        const exit = () => { cleanup(); reject(new Error('Sandbox stopped. Reset it to continue.')) }
        const normalized = { ...normalizeArgs(name, args) }
        // Une mention de fichier peut fournir le chemin du projet ouvert dans VS Code.
        if (typeof normalized.path === 'string') {
          const path = normalized.path.replaceAll('\\', '/')
          if (path === '/project' || path.startsWith('/project/')) normalized.path = path.slice(9) || '.'
          else if (isAbsolute(path)) normalized.path = relative(this.root, path).replaceAll('\\', '/') || '.'
          else normalized.path = path
        }
        const done = (result: Report & { bytes?: Uint8Array }) => {
          cleanup()
          if (result.bytes) {
            try { result = readContent(String(normalized.path), Buffer.from(result.bytes), normalized) }
            catch (error) { reject(error); return }
          }
          if (this.omitted) result.output += '\nSkipped files due to snapshot limits: ' + this.omitted
          resolve(result)
        }
        signal.addEventListener('abort', abort, { once: true })
        worker.once('message', done)
        worker.once('exit', exit)
        worker.postMessage({ name, args: normalized })
      })
    } finally { this.busy = false }
  }
}
