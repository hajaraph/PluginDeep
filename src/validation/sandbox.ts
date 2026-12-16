import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'
import { workspaceFiles, normalizeArgs } from '../agent/tools.ts'
import { projectFile, type Report } from './project.ts'

export class Sandbox {
  private worker?: Worker
  private busy = false
  private disposed = false
  private omitted = 0
  readonly root: string

  constructor(root: string) { this.root = root }

  private async create(signal: AbortSignal) {
    const files: Record<string, string> = {}
    let bytes = 0
    let count = 0
    for (const path of await workspaceFiles(this.root, '.')) {
      signal.throwIfAborted()
      if (this.disposed) throw new Error('Sandbox closed')
      if (/(^|\/)(\.|dist\/|build\/|coverage\/|vendor\/|target\/|secrets?\.|credentials\.)/i.test(path)) continue
      if (count >= 2500 || bytes >= 12 * 1024 * 1024) { this.omitted++; continue }
      const file = await projectFile(this.root, path)
      if (!file) continue
      const info = await stat(file).catch(() => undefined)
      if (!info || info.size > 1024 * 1024 || bytes + info.size > 12 * 1024 * 1024) { this.omitted++; continue }
      const data = await readFile(file).catch(() => undefined)
      if (!data || data.includes(0)) continue
      files['/project/' + path] = data.toString('utf8').replace(/^\uFEFF/, '')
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
        const done = (result: Report) => {
          cleanup()
          if (this.omitted) result.output += '\nSkipped files due to snapshot limits: ' + this.omitted
          resolve(result)
        }
        signal.addEventListener('abort', abort, { once: true })
        worker.once('message', done)
        worker.once('exit', exit)
        worker.postMessage({ name, args: normalizeArgs(name, args) })
      })
    } finally { this.busy = false }
  }
}
