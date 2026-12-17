const { test } = require('node:test')
const assert = require('node:assert/strict')
const { searchWeb, webSearchTool } = require('../../src/agent/web-search.ts')

const signal = new AbortController().signal
const result = (title, url, text = 'Source') =>
  'Title: ' + title + '\nURL: ' + url + '\nPublished: N/A\nAuthor: N/A\nHighlights:\n' + text

test('web_search conserve les titres multilignes, dédoublonne les sources et filtre les liens', async () => {
  assert.equal(webSearchTool.function.name, 'web_search')
  const rows = [
    result('Webview\nAPI', 'https://code.visualstudio.com/api/extension-guides/webview', 'Document\n  public'),
    result('Doublon', 'https://code.visualstudio.com/api/extension-guides/webview'),
    result('Local', 'file:///example'),
    result('Script', 'javascript:void(0)'),
    result('Identifiant', 'https://user@example.org/'),
    result('Autre', 'https://example.org/guide')
  ]
  const data = await searchWeb('  test public  ', signal, async (query, abort) => {
    assert.equal(query, 'test public')
    assert.equal(abort, signal)
    return rows.join('\n\n---\n\n').replaceAll('\n', '\r\n')
  })
  assert.deepEqual(data.sources, [
    { title: 'Webview API', url: 'https://code.visualstudio.com/api/extension-guides/webview', excerpt: 'Document public' },
    { title: 'Autre', url: 'https://example.org/guide', excerpt: 'Source' }
  ])
})

test('web_search borne les extraits et le nombre de sources', async () => {
  const rows = Array.from({ length: 8 }, (_, i) => result('Test', 'https://example.org/' + i, 'x'.repeat(5000)))
  const data = await searchWeb('test', signal, async () => rows.join('\n---\n'))
  assert.equal(data.sources.length, 5)
  assert.equal(data.sources[0].excerpt.length, 1000)
})

test('web_search refuse les requêtes invalides et respecte les annulations avant tout envoi', async () => {
  let calls = 0
  const lookup = async () => { calls++; return '' }
  for (const q of [undefined, 1, '', '   ', 'a'.repeat(401)]) {
    assert.ok((await searchWeb(q, signal, lookup)).error)
  }
  assert.match((await searchWeb('test', AbortSignal.abort(), lookup)).error, /interrompue/)
  assert.equal(calls, 0)
})

test('web_search distingue absence de résultat, quota et erreurs sans transmettre les erreurs brutes', async () => {
  const empty = await searchWeb('test', signal, async () => 'No results found.')
  assert.deepEqual(empty, { sources: [] })
  const limit = await searchWeb('test', signal, async () => { throw new Error('HTTP 429') })
  assert.match(limit.error, /Limite/)
  const failure = await searchWeb('test', signal, async () => 'Erreur MCP : réponse interne')
  assert.match(failure.error, /indisponible/)
  assert.doesNotMatch(failure.error, /interne/)
})

test('web_search retrouve la documentation publique de VS Code via Exa', {
  skip: process.env.PLUGINDEEP_WEB_TEST !== '1'
}, async () => {
  const data = await searchWeb('site:code.visualstudio.com VS Code Webview API postMessage', signal)
  assert.equal(data.error, undefined)
  assert.ok(data.sources.some(source => new URL(source.url).hostname === 'code.visualstudio.com' && source.excerpt))
})
