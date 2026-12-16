const { createHash } = require('node:crypto')
const { normalizeModel } = require('./deepai-client.js')

const TTL = 6 * 60 * 60 * 1000

function validModels(list) {
  if (!Array.isArray(list)) return []
  const models = list.map(normalizeModel).filter(Boolean)
  return [...new Map(models.map(model => [model.id, model])).values()]
}

class ModelCatalog {
  constructor(client, storage, account = {}) {
    this.client = client
    const identity = account.username || account.obtainedAt
    if (storage && identity) {
      this.storage = storage
      this.key = 'deepai.catalog.v1.' + createHash('sha256').update(identity).digest('hex')
      // Au démarrage, le cache persistant sert uniquement si le service est indisponible.
      const cached = validModels(storage.get(this.key))
      if (cached.length) this.models = cached
    }
  }

  async get(force = false) {
    if (this.pending) return this.pending
    if (!force && this.models && Date.now() < this.expires) return { models: this.models, source: 'cache' }
    this.pending = this.refresh().finally(() => { this.pending = undefined })
    return this.pending
  }

  async refresh() {
    let models
    try {
      models = validModels(await this.client.listModels(AbortSignal.timeout(15000)))
    } catch (error) {
      if (error.name === 'AbortError' || (error.status && error.status < 500)) {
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
      try { await this.storage.update(this.key, models) } catch { /* Le catalogue en mémoire reste utilisable. */ }
    }
    return { models, source: 'live' }
  }
}

module.exports = { ModelCatalog }
