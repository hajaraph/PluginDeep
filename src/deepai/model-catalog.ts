const { createHash } = require('node:crypto')
const { normalizeModel } = require('./deepai-client.ts')
import type { Memento } from 'vscode'
import type { UpstreamModel } from '../types.ts'

const TTL = 6 * 60 * 60 * 1000

interface DirectAccount {
  username?: string
  obtainedAt?: string
}

interface ModelClient {
  listModels(signal?: AbortSignal): Promise<unknown[]>
}

type CatalogResult = { models: UpstreamModel[]; source: 'live' | 'cache' | 'stale' }

function validModels(list: unknown[]): UpstreamModel[] {
  if (!Array.isArray(list)) return []
  const models: UpstreamModel[] = []
  for (const raw of list) {
    const model = normalizeModel(raw)
    if (model) models.push(model)
  }
  return [...new Map(models.map(model => [model.id, model])).values()]
}

class ModelCatalog {
  private readonly client: ModelClient
  private readonly storage?: Memento
  private readonly key?: string
  private models?: UpstreamModel[]
  expires = 0
  private pending?: Promise<CatalogResult>

  constructor(client: ModelClient, storage?: Memento, account: DirectAccount = {}) {
    this.client = client
    const identity = account.username || account.obtainedAt
    if (storage && identity) {
      this.storage = storage
      this.key = 'deepai.catalog.v1.' + createHash('sha256').update(identity).digest('hex')
      // Au démarrage, le cache persistant sert uniquement si le service est indisponible.
      const cached = validModels(storage.get<unknown[]>(this.key) || [])
      if (cached.length) this.models = cached
    }
  }

  async get(force = false): Promise<CatalogResult> {
    if (this.pending) return this.pending
    if (!force && this.models && Date.now() < this.expires) return { models: this.models, source: 'cache' }
    this.pending = this.refresh().finally(() => { this.pending = undefined })
    return this.pending
  }

  private async refresh(): Promise<CatalogResult> {
    let models: UpstreamModel[] | undefined
    try {
      models = validModels(await this.client.listModels(AbortSignal.timeout(15000)))
    } catch (error) {
      const detail = error && typeof error === 'object' ? error as { name?: unknown; status?: unknown } : {}
      if (detail.name === 'AbortError' || (typeof detail.status === 'number' && detail.status < 500)) {
        this.expires = 0
        throw error
      }
    }
    if (!models?.length) {
      this.expires = Date.now() + 60000
      if (this.models) return { models: this.models, source: 'stale' }
      throw Object.assign(new Error('Catalogue DeepAI indisponible.'), { code: 'catalog_unavailable' })
    }
    this.models = models
    this.expires = Date.now() + TTL
    if (this.storage) {
      try { await this.storage.update(this.key!, models) } catch { /* Le catalogue en mémoire reste utilisable. */ }
    }
    return { models, source: 'live' }
  }
}

export { ModelCatalog }
