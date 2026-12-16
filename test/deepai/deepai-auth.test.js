const { test } = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const { codeChallenge, exchangeCode, modelUrl, parseAccount, startDeepAISignIn } = require('../../src/deepai/deepai-auth.ts')

function get(url) {
  return new Promise((resolve, reject) => {
    http.get(url, response => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', part => { body += part })
      response.on('end', () => resolve({ status: response.statusCode, body }))
    }).on('error', reject)
  })
}

test('échange le code contre la clé DeepAI (flux du connecteur, sans PKCE)', async () => {
  let vu
  const fetchImpl = async (url, options) => {
    vu = { url, options }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ api_key: 'cle-test', username: 'alice', is_pro: true })
    }
  }
  const account = await exchangeCode('code123', { fetch: fetchImpl })
  assert.equal(account.apiKey, 'cle-test')
  assert.equal(account.username, 'alice')
  assert.equal(account.isPro, true)
  assert.ok(account.obtainedAt)
  assert.equal(vu.url, 'https://api.deepai.org/deepai_code/desktop_auth/exchange/')
  assert.equal(vu.options.method, 'POST')
  assert.deepEqual(JSON.parse(vu.options.body), { code: 'code123' })
  assert.equal(vu.options.headers['User-Agent'], 'node')
  assert.equal(codeChallenge('abc'), 'ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0')
})

test('échange avec PKCE : code_verifier envoyé seulement s’il est fourni', async () => {
  let body
  const fetchImpl = async (url, options) => {
    body = JSON.parse(options.body)
    return { ok: true, status: 200, text: async () => JSON.stringify({ api_key: 'k' }) }
  }
  await exchangeCode('c', { fetch: fetchImpl, codeVerifier: 'verifier-123' })
  assert.deepEqual(body, { code: 'c', code_verifier: 'verifier-123' })
  await exchangeCode('c', { fetch: fetchImpl })
  assert.deepEqual(body, { code: 'c' })
})

test('accepte aussi le champ key et refuse une réponse sans clé', async () => {
  const avecKey = async () => ({
    ok: true, status: 200,
    text: async () => JSON.stringify({ key: 'cle2', username: 'bob' })
  })
  assert.equal((await exchangeCode('c', { fetch: avecKey })).apiKey, 'cle2')

  const sansCle = async () => ({ ok: true, status: 200, text: async () => '{}' })
  await assert.rejects(exchangeCode('c', { fetch: sansCle }), /aucune clé/)

  const refusee = async () => ({ ok: false, status: 403, text: async () => 'social_login_required' })
  await assert.rejects(exchangeCode('c', { fetch: refusee }), /HTTP 403/)
})

test('le retour navigateur valide le state puis termine la session', async t => {
  const fetchImpl = async () => ({
    ok: true, status: 200,
    text: async () => JSON.stringify({ api_key: 'cle-retour', username: 'carol', is_pro: false })
  })
  const session = startDeepAISignIn({ fetch: fetchImpl, timeoutMs: 30000 })
  t.after(() => session.cancel())
  const signIn = new URL(await session.ready)
  assert.equal(signIn.origin + signIn.pathname, 'https://api.deepai.org/deepai_code/desktop_auth/')
  const state = signIn.searchParams.get('state')
  const port = signIn.searchParams.get('port')
  assert.match(state, /^[0-9a-f]{64}$/)
  assert.match(port, /^\d+$/)
  assert.match(signIn.searchParams.get('code_challenge') || '', /^[A-Za-z0-9_-]{43}$/)
  assert.equal(signIn.searchParams.get('code_challenge_method'), 'S256')

  const mauvais = await get(`http://127.0.0.1:${port}/auth-callback?code=x&state=${'0'.repeat(64)}`)
  assert.equal(mauvais.status, 400)

  const bon = await get(`http://127.0.0.1:${port}/auth-callback?code=code-ok&state=${state}`)
  assert.equal(bon.status, 200)
  const account = await session.wait()
  assert.equal(account.apiKey, 'cle-retour')
  assert.equal(account.username, 'carol')
})

test('la session se termine par annulation ou par délai', async t => {
  const annulee = startDeepAISignIn({ timeoutMs: 30000 })
  t.after(() => annulee.cancel())
  await annulee.ready
  annulee.cancel()
  await assert.rejects(annulee.wait(), error => error.code === 'DEEPAI_AUTH_CANCELLED')

  const expiree = startDeepAISignIn({ timeoutMs: 30 })
  t.after(() => expiree.cancel())
  await expiree.ready
  await assert.rejects(expiree.wait(), /Délai de connexion/)
})

test('parseAccount valide le compte stocké sans exposer de clé invalide', () => {
  assert.equal(parseAccount(''), undefined)
  assert.equal(parseAccount('{'), undefined)
  assert.equal(parseAccount(JSON.stringify({ apiKey: ' ' })), undefined)
  const account = parseAccount(JSON.stringify({ apiKey: 'k', username: 'd', isPro: true, obtainedAt: '2026-01-01' }))
  assert.deepEqual(account, { apiKey: 'k', username: 'd', isPro: true, obtainedAt: '2026-01-01' })
  assert.equal(modelUrl('/models', {}), 'https://api.deepai.org/deepai_code/models')
  assert.equal(modelUrl('/theos', {}), 'https://api.deepai.org/deepai_code/theos')
})
