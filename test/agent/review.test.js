const assert = require('node:assert/strict')
const { test } = require('node:test')
const { mkdtemp, writeFile, unlink, rm, mkdir } = require('node:fs/promises')
const { join } = require('node:path')
const { tmpdir } = require('node:os')
const { TaskReview, reviewFile, reviewSummary } = require('../../src/agent/review.ts')
const { reviewHtml } = require('../../src/shared/review.ts')
const { executeTool } = require('../../src/agent/tools.ts')
const { Sandbox } = require('../../src/validation/sandbox.ts')

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'pd-review-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  return root
}

test('la revue cumule les éditions du même fichier et ignore les changements annulés', async t => {
  const root = await fixture(t)
  const review = new TaskReview(root)
  await writeFile(join(root, 'demo.ts'), 'un\ndeux\n')
  for (const [old_text, new_text] of [['deux', 'autre'], ['autre', 'trois\nquatre']]) {
    await review.watchFile('demo.ts')
    await executeTool('edit_file', { path: 'demo.ts', old_text, new_text }, root)
  }
  await review.watchFile('new.ts')
  await executeTool('write_file', { path: 'new.ts', content: 'created\n' }, root)
  const files = await review.finish()
  assert.deepEqual(files.map(f => [f.path, f.additions, f.deletions]), [['demo.ts', 2, 1], ['new.ts', 1, 0]])
  assert.equal(files[1].status, 'added')
  assert.equal(files[0].virtual, false)
  assert.doesNotMatch(JSON.stringify(reviewSummary('task', files)), /trois|autre|created/)
  await writeFile(join(root, 'demo.ts'), 'un\ndeux\n')
  await unlink(join(root, 'new.ts'))
  assert.deepEqual(await review.finish(), [])
})

test('la revue de commande détecte les créations et suppressions sans inclure les fichiers protégés', async t => {
  const root = await fixture(t)
  const review = new TaskReview(root)
  await writeFile(join(root, 'remove.ts'), 'r\n')
  await writeFile(join(root, '.env'), 'dummy')
  await review.watchCommand(new AbortController().signal)
  await unlink(join(root, 'remove.ts'))
  await writeFile(join(root, '.env'), 'ignored')
  await mkdir(join(root, 'src'))
  await writeFile(join(root, 'src', 'new.ts'), 'n\n')
  const files = await review.finish()
  assert.deepEqual(files.map(f => [f.path, f.status]), [['remove.ts', 'removed'], ['src/new.ts', 'added']])
})

test('la revue sandbox est distincte pour chaque tâche et conserve le diff cumulatif de la sandbox', async t => {
  const root = await fixture(t)
  const sandbox = new Sandbox(root)
  t.after(() => sandbox.dispose())
  const run = (name, args = {}) => sandbox.execute(name, args, new AbortController().signal)
  await writeFile(join(root, 'a.txt'), 'old\n')
  await run('run_command', { command: 'echo first >a.txt' })
  const first = (await run('__review__')).changes
  assert.deepEqual(first, [{ path: 'a.txt', before: 'old\n', after: 'first\n' }])
  assert.ok(reviewFile(first[0], true).virtual)
  assert.deepEqual((await run('__review__')).changes, [])
  await run('edit_file', { path: 'a.txt', old_text: 'first', new_text: 'second' })
  const next = (await run('__review__')).changes
  assert.deepEqual(next, [{ path: 'a.txt', before: 'first\n', after: 'second\n' }])
  assert.match((await run('sandbox_diff')).output, /-old[\s\S]*\+second/)
})

test('la comparaison échappe tous les chemins et extraits de code et fournit les compteurs', () => {
  const file = reviewFile({ path: 'demo<script>.ts', before: 'test\n', after: '<script>alert(1)</script>\n' })
  const html = reviewHtml([file], { locale: 'fr', t: s => s, style: 'style', script: 'script', nonce: 'nonce', csp: 'none' })
  assert.match(html, /demo&lt;script&gt;\.ts/)
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/)
  assert.doesNotMatch(html, /<script>alert/)
  assert.match(html, /\+1<\/b><b>−1/)
  assert.equal((html.match(/<script /g) || []).length, 1)
  assert.match(html, /class="del"/)
  assert.match(html, /class="add"/)
})

test('les fichiers protégés de la sandbox sont écartés et les grands écarts restent en texte', () => {
  assert.equal(reviewFile({ path: '.env', before: null, after: 'ignored' }, true), undefined)
  const file = reviewFile({ path: 'large.txt', before: null, after: '<a>\n'.repeat(3501) }, true)
  const html = reviewHtml([file], { locale: 'fr', t: s => s, style: 'style', script: 'script', nonce: 'nonce', csp: 'none' })
  assert.match(html, /<pre class="hunk">@@/)
  assert.match(html, /\+&lt;a&gt;/)
  assert.doesNotMatch(html, /class="add"/)
})
