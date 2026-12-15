const assert = require('node:assert/strict')
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { executeTool, resolveInside } = require('./tools')

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'plugindeep-tools-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('read_file pagine et numérote les lignes', async t => {
  const root = await fixture(t)
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src/a.js'), 'l1\nl2\nl3\nl4\n')
  const out = await executeTool('read_file', { path: 'src/a.js', offset: 3, limit: 1 }, root)
  assert.match(out, /3\| l3/)
  assert.match(out, /lignes 3-3 sur 5/)
})

test('edit_file remplace une occurrence unique et refuse l’ambigu', async t => {
  const root = await fixture(t)
  await writeFile(join(root, 'a.txt'), 'x = 1\nx = 1\n')
  assert.match(
    await executeTool('edit_file', { path: 'a.txt', old_text: 'x = 1', new_text: 'y = 2' }, root),
    /apparaît 2 fois/)
  assert.match(
    await executeTool('edit_file', { path: 'a.txt', old_text: 'x = 1\nx = 1', new_text: 'y = 2' }, root),
    /Modifié a\.txt/)
  assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'y = 2\n')
})

test('write_file crée les dossiers parents', async t => {
  const root = await fixture(t)
  assert.match(
    await executeTool('write_file', { path: 'a/b/c.txt', content: 'salut' }, root),
    /Écrit a\/b\/c\.txt/)
  assert.equal(await readFile(join(root, 'a/b/c.txt'), 'utf8'), 'salut')
})

test('chemins hors projet et fichiers protégés sont refusés', async t => {
  const root = await fixture(t)
  assert.match(await executeTool('read_file', { path: '../secret' }, root), /hors du projet/)
  assert.match(await executeTool('read_file', { path: '.env' }, root), /Fichier protégé/)
  assert.throws(() => resolveInside(root, 'C:/Windows/system.ini'), /hors du projet/)
})

test('search trouve les occurrences, list_files filtre par glob', async t => {
  const root = await fixture(t)
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src/a.js'), 'bonjour monde\n')
  await writeFile(join(root, 'src/b.js'), 'rien\n')
  assert.match(await executeTool('search', { query: 'monde' }, root), /src\/a\.js:1: bonjour monde/)
  const list = await executeTool('list_files', { pattern: 'src/*.js' }, root)
  assert.match(list, /src\/a\.js/)
  assert.match(list, /src\/b\.js/)
})

test('run_command exécute et rapporte le code de sortie', async t => {
  const root = await fixture(t)
  const out = await executeTool('run_command', { command: 'node --version' }, root)
  assert.match(out, /\[code 0\]/)
  assert.match(out, /v\d+\.\d+/)
})
