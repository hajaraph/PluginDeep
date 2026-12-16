const { test } = require('node:test')
const assert = require('node:assert/strict')
const { ModelCatalog } = require('../../src/deepai/model-catalog.ts')

test('catalogue partagé entre lectures simultanées, expiration et actualisation manuelle', async () => {
  let requests = 0
  const catalog = new ModelCatalog({ listModels: async () => [{ id: String(++requests) }] })
  const [a, b] = await Promise.all([catalog.get(), catalog.get(true)])
  assert.equal(a, b)
  assert.equal((await catalog.get()).source, 'cache')
  assert.equal(requests, 1)
  assert.equal((await catalog.get(true)).models[0].id, '2')
  catalog.expires = 0
  assert.equal((await catalog.get()).models[0].id, '3')
})

function memoryStorage() {
  const records = new Map()
  return {
    records, get: key => records.get(key),
    update: async (key, value) => records.set(key, JSON.parse(JSON.stringify(value)))
  }
}

test('le dernier catalogue remplace les anciens modèles et survit au redémarrage', async () => {
  const storage = memoryStorage()
  const account = { username: 'test-user' }
  const client = { listModels: async () => [{ id: 'qwen-3.8-flash', name: 'Qwen 3.8 Flash' }] }
  const catalog = new ModelCatalog(client, storage, account)
  assert.equal((await catalog.get()).models[0].id, 'qwen-3.8-flash')
  client.listModels = async () => [
    { id: 'qwen-4-35b-a3b', name: 'Qwen4 35B A3B', reasoning: true, input: ['text', 'image'], extra: 'excluded' }
  ]
  assert.equal((await catalog.get(true)).source, 'live')
  assert.doesNotMatch(JSON.stringify([...storage.records]), /test-user|excluded|3\.8-flash/)
  client.listModels = async () => { throw new TypeError('network') }
  const stale = await new ModelCatalog(client, storage, account).get()
  assert.equal(stale.source, 'stale')
  assert.deepEqual(stale.models.map(m => m.name), ['Qwen4 35B A3B'])
  assert.equal(stale.models[0].reasoning, true)
  assert.deepEqual(stale.models[0].input, ['text', 'image'])
  await assert.rejects(new ModelCatalog(client, storage, { username: 'other' }).get(), { code: 'catalog_unavailable' })
  client.listModels = async () => [{ id: 'latest' }]
  const online = await new ModelCatalog(client, storage, account).get()
  assert.equal(online.source, 'live')
  assert.equal(online.models[0].id, 'latest')
})

test('catalogue vide, doublons et erreurs d’authentification', async () => {
  const client = { listModels: async () => [] }
  const catalog = new ModelCatalog(client)
  await assert.rejects(catalog.get(), { code: 'catalog_unavailable' })
  client.listModels = async () => [null, {}, { id: 'live' }, { id: 'live', name: 'nouveau nom' }]
  assert.deepEqual((await catalog.get()).models.map(m => m.name), ['nouveau nom'])
  client.listModels = async () => []
  const stale = await catalog.get(true)
  assert.equal(stale.source, 'stale')
  assert.deepEqual(stale.models.map(m => m.id), ['live'])
  client.listModels = async () => { throw Object.assign(new Error(), { status: 401 }) }
  await assert.rejects(catalog.get(true), { status: 401 })
  await assert.rejects(catalog.get(), { status: 401 })
})
