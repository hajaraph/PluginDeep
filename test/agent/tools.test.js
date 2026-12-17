const assert = require('node:assert/strict')
const { mkdtemp, mkdir, readFile, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { commandArgs, detectTools, getShellContext } = require('../../src/agent/native-shell.ts')
const { FILE_TOOLS } = require('../../src/agent/tool-schema.ts')
const { executeTool, resolveInside, readableOutside } = require('../../src/agent/tools.ts')
const { parseImage, readContent } = require('../../src/agent/file-content.ts')

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'plugindeep-tools-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  return root
}

test('une pièce jointe doit correspondre au type annoncé et à la limite de taille', () => {
  for (const [mime, hex] of [['png', '89504e470d0a1a0a'], ['jpeg', 'ffd8ffe0'], ['gif', '474946383961'], ['webp', '524946460000000057454250']]) {
    const data = Buffer.from(hex, 'hex').toString('base64')
    assert.deepEqual(parseImage('data:image/' + mime + ';base64,' + data), { mimeType: 'image/' + mime, data })
  }
  assert.equal(parseImage('data:image/jpeg;base64,iVBORw0KGgo='), undefined)
  assert.equal(parseImage('data:image/png;base64,AAAA'), undefined)
  assert.equal(parseImage('data:image/png;base64,' + 'a'.repeat(14000000)), undefined)
})

test('read_file reprend une longue ligne sans répétition ni coupure Unicode', () => {
  const line = 'a'.repeat(11991) + '📝' + 'b'.repeat(20000)
  const data = Buffer.from(line + '\nsuite')
  let content = ''
  let column = 1
  for (let i = 0; i < 4; i++) {
    const { output } = readContent('a', data, { column })
    const part = output.split('\n')[1].slice(3)
    assert.doesNotMatch(part, /[\uD800-\uDBFF]$/)
    content += part
    const next = output.match(/offset=1, column=(\d+)/)
    if (!next) {
      assert.match(output, /2\| suite/)
      break
    }
    assert.ok(Number(next[1]) > column)
    column = Number(next[1])
  }
  assert.equal(content, line)
})

test('lecture, recherche et édition préservent les BOM et les remplacements littéraux', async t => {
  const root = await fixture(t)
  const path = 'test.txt'
  for (const encode of [s => Buffer.from('\ufeff' + s), s => Buffer.from('\ufeff' + s, 'utf16le'), s => Buffer.from('\ufeff' + s, 'utf16le').swap16()]) {
    await writeFile(join(root, path), encode('été\r\nabc'))
    assert.match(await executeTool('read_file', { path }, root), /1\| été\n2\| abc/)
    assert.match(await executeTool('search', { query: 'été' }, root), /test.txt:1: été/)
    await executeTool('edit_file', { path, old_text: 'abc', new_text: '$&' }, root)
    assert.deepEqual(await readFile(join(root, path)), encode('été\r\n$&'))
  }
})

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
  assert.throws(() => resolveInside(root, join(root, '..', 'outside.txt')), /hors du projet/)
})

test('read_file lit un SKILL.md ou AGENTS.md hors projet (skills, packages, mcp.json)', async t => {
  const root = await fixture(t)
  const home = await mkdtemp(join(tmpdir(), 'plugindeep-home-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await mkdir(join(home, '.agents/skills/humanizer'), { recursive: true })
  await writeFile(join(home, '.agents/skills/humanizer/SKILL.md'), '# Humanizer')
  await mkdir(join(home, '.agents/packages/ponytail/skills/ponytail'), { recursive: true })
  await writeFile(join(home, '.agents/packages/ponytail/skills/ponytail/SKILL.md'), '# Ponytail')
  await writeFile(join(home, '.agents/AGENTS.md'), 'règles')
  await writeFile(join(home, '.agents/mcp.json'), '{}')
  await writeFile(join(home, 'secrets.txt'), 'non')
  const slash = p => p.replaceAll('\\', '/')
  assert.match(await executeTool('read_file', { path: slash(join(home, '.agents/skills/humanizer/SKILL.md')) }, root), /Humanizer/)
  assert.match(await executeTool('read_file', { path: slash(join(home, '.agents/packages/ponytail/skills/ponytail/SKILL.md')) }, root), /Ponytail/)
  assert.match(await executeTool('read_file', { path: slash(join(home, '.agents/AGENTS.md')) }, root), /règles/)
  assert.match(await executeTool('read_file', { path: slash(join(home, '.agents/mcp.json')) }, root), /\{\}/)
  assert.match(await executeTool('read_file', { path: slash(join(home, 'secrets.txt')) }, root), /hors du projet/)
  assert.equal(readableOutside(root, slash(join(home, 'notes.md'))), false)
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

test('list_files et search acceptent la racine et respectent les sous-dossiers', async t => {
  const root = await fixture(t)
  for (const dir of ['src', 'src-old', 'node_modules']) {
    await mkdir(join(root, dir))
    await writeFile(join(root, dir, 'index.js'), 'export const answer = 42')
  }
  for (const path of ['.', root]) {
    assert.equal(await executeTool('list_files', { path }, root), 'src-old/index.js\nsrc/index.js')
  }
  assert.equal(await executeTool('list_files', { path: 'src' }, root), 'src/index.js')
  assert.equal(await executeTool('search', { path: 'src', query: 'answer' }, root), 'src/index.js:1: export const answer = 42')
})

test('run_host_command exécute et rapporte le code de sortie', async t => {
  const root = await fixture(t)
  const out = await executeTool('run_host_command', { command: 'node --version' }, root)
  assert.match(out, /\[code 0\]/)
  assert.match(out, /v\d+\.\d+/)
})

test('les descriptions orientent vers le bon outil pour chaque tâche', async () => {
  const { command, guidance } = await getShellContext()
  const defs = [...FILE_TOOLS, command]
  const byName = Object.fromEntries(defs.map(def => [def.function.name, def.function.description]))
  assert.match(byName.read_file, /discovered skills/)
  assert.match(byName.edit_file, /one exact match/)
  assert.match(byName.write_file, /edit_file for targeted changes/)
  assert.match(byName.list_files, /name or glob/)
  assert.match(byName.search, /file contents/)
  assert.match(byName.run_host_command, /default shell/)
  assert.doesNotMatch(guidance, /Tool selection rules|read_file|write_file|edit_file/)
  assert.match(guidance, /Available shells/)
})

test('les alias de paramètres courants sont normalisés', async t => {
  const root = await fixture(t)
  await writeFile(join(root, 'a.txt'), 'un\ndeux\ntrois\n')
  assert.match(await executeTool('read_file', { file_path: 'a.txt', start_line: 2, max_lines: 1 }, root), /2\| deux/)
  assert.match(
    await executeTool('edit_file', { filePath: 'a.txt', old_string: 'deux', new_string: 'DEUX' }, root),
    /Modifié a\.txt/)
  assert.equal(await readFile(join(root, 'a.txt'), 'utf8'), 'un\nDEUX\ntrois\n')
})

test('read_file sur un dossier renvoie vers list_files', async t => {
  const root = await fixture(t)
  await mkdir(join(root, 'src'), { recursive: true })
  assert.match(await executeTool('read_file', { path: 'src' }, root), /est un dossier.*list_files/)
  assert.match(await executeTool('read_file', { path: 'absent.js' }, root), /introuvable.*list_files/)
})

test('edit_file gère les fins de ligne CRLF et search accepte un fichier', async t => {
  const root = await fixture(t)
  await writeFile(join(root, 'crlf.txt'), 'un\r\ndeux\r\ntrois\r\n')
  assert.match(
    await executeTool('edit_file', { path: 'crlf.txt', old_text: 'un\ndeux', new_text: 'un\nDEUX' }, root),
    /Modifié crlf\.txt/)
  assert.equal(await readFile(join(root, 'crlf.txt'), 'utf8'), 'un\r\nDEUX\r\ntrois\r\n')
  await mkdir(join(root, 'src'), { recursive: true })
  await writeFile(join(root, 'src/a.js'), 'cible ici\n')
  await writeFile(join(root, 'src/b.js'), 'cible ailleurs\n')
  const found = await executeTool('search', { query: 'cible', path: 'src/a.js' }, root)
  assert.match(found, /src\/a\.js:1: cible ici/)
  assert.doesNotMatch(found, /src\/b\.js/)
})

test('un outil inconnu liste les outils disponibles', async t => {
  const root = await fixture(t)
  const out = await executeTool('read', { path: 'a.txt' }, root)
  assert.match(out, /Outil inconnu : read\. Outils disponibles : read_file/)
})

test('run_host_command accepte plusieurs shells et signale un shell inconnu', async t => {
  const root = await fixture(t)
  if (process.platform === 'win32') {
    assert.match(await executeTool('run_host_command', { command: 'Write-Output "Présentation — française"', shell: 'powershell' }, root), /Présentation — française/)
    assert.match(await executeTool('run_host_command', { command: 'echo cmd-ok', shell: 'cmd' }, root), /cmd-ok/)
    assert.match(await executeTool('run_host_command', { command: 'echo alias-ok', shell: 'cmd.exe' }, root), /alias-ok/)
  } else {
    assert.match(await executeTool('run_host_command', { command: 'echo sh-ok', shell: 'sh' }, root), /sh-ok/)
  }
  const context = await getShellContext()
  assert.equal(await getShellContext(), context)
  const out = await executeTool('run_host_command', { command: 'node --version', shell: 'auto' }, root)
  assert.ok(out.startsWith(`[code 0] [${context.shell}]`))
  for (const shell of ['nope', 'constructor', '__proto__', 2]) {
    assert.match(await executeTool('run_host_command', { shell, command: 'echo x' }, root), /shell inconnu.*auto/)
  }
  if (process.platform !== 'win32') {
    assert.match(await executeTool('run_host_command', { command: 'echo x', shell: 'cmd' }, root), /indisponible/)
  }
})

test('auto choisit un shell Unix disponible avant une recherche Windows sans modifier la commande', async () => {
  const command = 'grep -rn "shared/" src --include="*.ts" | grep "import"'
  const windows = (...shells) => detectTools('win32', { PATH: 'D:\\bin' },
    file => shells.some(name => file === 'D:\\bin\\' + name + '.exe'))
  const context = await windows('powershell', 'pwsh', 'bash', 'sh')
  assert.deepEqual(commandArgs({ command }, context), { command, shell: 'bash' })
  assert.equal(commandArgs({ command, shell: 'auto' }, await windows('pwsh', 'sh')).shell, 'sh')
  assert.equal(commandArgs({ command }, await windows('powershell')).shell, 'powershell')
  for (const shell of ['powershell', 'pwsh', 'sh', 'invalid']) {
    assert.equal(commandArgs({ command, shell }, context).shell, shell)
  }
  for (const line of ['ls -la', 'find . -name "*.ts" | head -10', 'grep -n text README.md']) {
    assert.equal(commandArgs({ command: line, shell: 'auto' }, context).shell, 'bash')
  }
  for (const line of ['Get-ChildItem', 'grep text src | Select-Object Name', 'grep x $env:FILE',
    'grep x C:\\src\\a.ts', 'grep x file; echo ok', 'grep x file > output.txt', 'node --version']) {
    assert.equal(commandArgs({ command: line }, context).shell, 'powershell')
  }
  const mac = await detectTools('darwin', {}, file => ['/bin/zsh', '/bin/bash'].includes(file))
  assert.equal(commandArgs({ command }, mac).shell, 'zsh')
})

test('run_host_command expose uniquement les shells installés et la syntaxe de l’hôte', async () => {
  const systems = [
    ['win32', 'Windows', ['powershell', 'pwsh', 'cmd'], 'powershell', /\$env:CI.*npm\.cmd test/],
    ['win32', 'Windows', ['pwsh', 'cmd'], 'pwsh', /PowerShell/],
    ['win32', 'Windows', ['cmd'], 'cmd', /set "CI=true"/],
    ['darwin', 'macOS', ['bash', 'sh', 'zsh'], 'zsh', /BSD/],
    ['linux', 'Linux', ['bash', 'sh'], 'bash', /CI=true npm test/],
    ['linux', 'Linux', ['sh'], 'sh', /POSIX sh only/],
    ['freebsd', 'freebsd', ['sh'], 'sh', /POSIX sh only/]
  ]
  for (const [platform, host, installed, expected, syntax] of systems) {
    const bin = platform === 'win32' ? 'D:\\bin\\' : '/bin/'
    const paths = installed.map(name => bin + name + (platform === 'win32' ? '.exe' : ''))
    const context = await detectTools(platform, { PATH: bin }, file => paths.includes(file))
    assert.equal(context.shell, expected)
    assert.equal(context.files.get(expected), paths[installed.indexOf(expected)])
    const def = context.command.function
    assert.deepEqual(def.parameters.properties.shell.enum, ['auto', ...installed])
    assert.ok(def.description.includes(host))
    assert.ok(def.parameters.properties.command.description.includes(expected))
    assert.ok(context.guidance.includes(`on ${host}.`))
    assert.match(context.guidance, syntax)
    if (platform !== 'win32') assert.doesNotMatch(context.guidance, /Windows|PowerShell|npm\.cmd/)
  }
})

test('la détection ignore les chemins relatifs et le lanceur WSL et masque run_host_command sans shell', async () => {
  const tools = await detectTools('win32', { PATH: '.;bin;C:\\Windows\\System32' }, file => {
    assert.match(file, /^[A-Z]:\\/)
    return file.toLowerCase().endsWith('\\bash.exe')
  })
  assert.equal(tools.shell, undefined)
  assert.equal(tools.command, undefined)
  assert.match(tools.guidance, /Command execution is unavailable/)
})

test('les shells locaux conservent les guillemets et les variables de la commande', async t => {
  const root = await fixture(t)
  const { files } = await getShellContext()
  for (const shell of files.keys()) {
    const prefix = {
      cmd: 'set "PLUGIN_TEST=ok" && ',
      powershell: '$env:PLUGIN_TEST = "ok"; ',
      pwsh: '$env:PLUGIN_TEST = "ok"; ',
      fish: 'env PLUGIN_TEST=ok '
    }[shell] || 'PLUGIN_TEST=ok '
    const command = prefix + 'node -p "process.env.PLUGIN_TEST"'
    const out = await executeTool('run_host_command', { shell, command }, root)
    assert.equal(out, `[code 0] [${shell}]\nok`)
  }
})

test('run_host_command distingue une annulation d’un délai dépassé', async t => {
  const root = await fixture(t)
  const controller = new AbortController()
  controller.abort()
  const out = await executeTool('run_host_command', { command: 'echo unexpected' }, root, controller.signal)
  assert.match(out, /ABORTED/)
  assert.doesNotMatch(out, /délai dépassé|unexpected/)
  const active = new AbortController()
  const command = process.platform === 'win32' ? 'Start-Sleep -Seconds 2' : 'exec sleep 2'
  const running = executeTool('run_host_command', { command }, root, active.signal)
  setTimeout(() => active.abort(), 30)
  assert.match(await running, /ABORTED/)
})
