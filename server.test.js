const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const http = require('node:http')

test('détecte un serveur local actif sans lancer Desktop', async t => {
  const home = await fs.mkdtemp(join(tmpdir(), 'plugin-deep-'))
  t.after(() => fs.rm(home, { recursive: true, force: true }))
  process.env.T3CODE_HOME = home
  const { connect, discover, runtimeOrigin, pair } = require('./server')
  assert.equal(await discover(), undefined)
  const server = http.createServer((_, response) => response.end('<link href="/deepai-mark.png">'))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const info = { version: 1, pid: process.pid, host: '127.0.0.1', port: server.address().port }
  const dir = join(home, 'userdata')
  await fs.mkdir(dir)
  const file = join(dir, 'server-runtime.json')
  await fs.writeFile(file, JSON.stringify(info))
  assert.equal(await connect(), 'http://127.0.0.1:' + info.port)
  await assert.rejects(pair('http://localhost:' + info.port), /Reconnectez le serveur/)
  for (const invalid of [{ host: 'example.org' }, { host: '0.0.0.0' }, { pid: -1 }, { port: 65536 }, { version: 2 }]) {
    assert.equal(runtimeOrigin({ ...info, ...invalid }), undefined)
  }
  await fs.writeFile(file, '{')
  await assert.rejects(discover)
})

test('préfère le dernier port et en choisit un autre uniquement s’il est occupé', async t => {
  const { availablePort } = require('./server')
  const other = http.createServer()
  t.after(() => { if (other.listening) other.close() })
  await new Promise(resolve => other.listen(0, '127.0.0.1', resolve))
  const port = other.address().port
  assert.notEqual(await availablePort(port), String(port))
  await new Promise(resolve => other.close(resolve))
  assert.equal(await availablePort(port), String(port))
})

test('le lien officiel est limité au serveur détecté et au format de jumelage', () => {
  const { pairingUrl } = require('./server')
  const origin = 'http://127.0.0.1:3773'
  const path = '/pair#token=test_123-abc'
  const output = url => 'QR\r\nPairing URL: ' + url + '\r\nExpires: ...'
  assert.equal(pairingUrl(output(origin + path), origin), origin + path)
  for (const url of [
    'http://127.0.0.1:37730' + path, 'http://localhost:3773' + path,
    origin + '@example.org' + path, origin + '/pair?token=test', origin + path + '&next=other',
    origin + '/pair#token=', origin + '/redirect' + path, origin + path + '"'
  ]) {
    assert.throws(() => pairingUrl(output(url), origin), /Lien de jumelage local invalide/)
  }
  assert.throws(() => pairingUrl(output('https://example.org' + path), 'https://example.org'))
  assert.throws(() => pairingUrl('Token: test', origin))
})
