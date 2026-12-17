const { test } = require('node:test')
const assert = require('node:assert/strict')
const { mkdtemp, readFile, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { renderMarkdown, streamingRenderer } = require('../../src/shared/markdown.ts')
const { formatDraft } = require('../../src/webview/draft.ts')
const { executeTool } = require('../../src/agent/tools.ts')

test('le brouillon masque les délimiteurs Markdown reconnus', () => {
  const source = '# **Test** _italique_ ~~barré~~ `x` [doc](https://example.org)'
  const { atomic, visible } = formatDraft(source)
  const styles = []
  visible.between(0, source.length, (_, __, value) => { if (value.spec.class) styles.push(value.spec.class) })
  for (const name of ['h1', 'bold', 'italic', 'strike', 'code', 'link']) assert.ok(styles.includes('md-' + name), name)
  let plain = source
  const ranges = []
  atomic.between(0, source.length, (start, end) => { ranges.push([start, end]) })
  for (const [a, b] of ranges.sort((x, y) => y[0] - x[0])) plain = plain.slice(0, a) + plain.slice(b)
  assert.equal(plain, 'Test italique barré x doc')
  assert.equal(formatDraft('**ouvert').atomic.size, 0)
})

test('les messages rendent tableaux, liens et images sans activer le HTML ou charger une image externe', () => {
  const text = [
    '| Titre |', '| --- |', '| un<br/>deux |', '', '- [x] fait', '',
    '![aperçu](https://example.org/img.png) [fichier](D:/src/test.ts#L4)',
    '<img onerror="alert(1)" src=x> [test](javascript:alert(1))'
  ].join('\n')
  const html = renderMarkdown(text, new Map(), 'a', false)
  assert.match(html, /<table>/)
  assert.match(html, /un<br>\s*deux/)
  assert.match(html, /data-task="done"/)
  assert.match(html, /<a href="https:\/\/example\.org\/img\.png">aperçu<\/a>/)
  assert.match(html, /href="D:\/src\/test\.ts#L4"/)
  assert.doesNotMatch(html, /<img|href="javascript:/i)
})

test('le rendu partiel complète les délimiteurs et la copie garde le code source', async () => {
  const blocks = new Map()
  const preview = await streamingRenderer(blocks)
  assert.match(preview('Du **gras', 'a'), /<strong>gras<\/strong>/)
  assert.match(preview('Un `exemple', 'a'), /<code>exemple<\/code>/)
  assert.doesNotMatch(preview('[site](https://exa', 'a'), /href=|https:/)
  const source = '**texte** <br> `code`'
  renderMarkdown('```text\n' + source + '\n```', blocks, 'a', false)
  assert.deepEqual(blocks.get('a'), [source])
  assert.match(renderMarkdown('Du **gras', blocks, 'a', false), /\*\*gras/)
  assert.equal(blocks.has('a'), false)
})

test('write_file et edit_file conservent le Markdown littéral du fichier', async t => {
  const root = await mkdtemp(join(tmpdir(), 'plugin-markdown-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const content = '# **Titre**\n\n- [ ] `code`\n\n![logo](logo.png)\n'
  const path = 'test.md'
  const signal = new AbortController().signal
  await executeTool('write_file', { path, content }, root, signal)
  assert.equal(await readFile(join(root, path), 'utf8'), content)
  await executeTool('edit_file', { path, old_text: '[ ]', new_text: '[x]' }, root, signal)
  assert.equal(await readFile(join(root, path), 'utf8'), content.replace('[ ]', '[x]'))
})
