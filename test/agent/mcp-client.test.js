const assert = require('node:assert/strict')
const test = require('node:test')
const { mkdtemp, mkdir, rm, writeFile } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const { createServer } = require('node:http')
const { join } = require('node:path')
const { McpClient, expandEnvVars, formatMcpResult, mcpFunctionName, parseMcpConfig, loadMcpServers, connectMcp, mcpTurn, mentionsMcp } = require('../../src/agent/mcp-client.ts')

test('parseMcpConfig accepte stdio et HTTP et ignore les serveurs désactivés', () => {
  const defs = parseMcpConfig({
    mcpServers: {
      local: { command: 'node', args: ['srv.js'], env: { KEY: 'valeur' } },
      distant: { type: 'http', url: 'https://example.com/mcp' },
      inactif: { enabled: false, command: 'node' },
      sansCommande: { args: [] }
    }
  })
  assert.deepEqual(defs, [
    { name: 'local', command: 'node', args: ['srv.js'], env: { KEY: 'valeur' } },
    { name: 'distant', url: new URL('https://example.com/mcp'), headers: {} }
  ])
})

test('expandEnvVars remplace ${VAR} par l’environnement', () => {
  assert.equal(expandEnvVars('${HOME}/x/${INCONNU}', { HOME: '/home/me' }), '/home/me/x/${INCONNU}')
})

test('le profil MCP et le projet approuvé déterminent les outils visibles', async t => {
  const home = await mkdtemp(join(tmpdir(), 'plugin-mcp-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const options = { cwd: join(home, 'root'), home, agentDir: join(home, 'pi'), profile: 'pi' }
  const put = async (dir, mcpServers) => {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'mcp.json'), JSON.stringify({ mcpServers }))
  }
  await put(join(home, '.agents'), { shared: { command: 'fake' } })
  await put(options.agentDir, { pi: { command: 'fake', toolExposure: { 'write*': 'hidden', write_ok: 'direct' } } })
  await put(join(options.cwd, '.pi'), { shared: { enabled: false }, local: { command: 'local' } })
  assert.deepEqual((await loadMcpServers(options)).map(d => d.name), ['shared', 'pi'])
  options.trusted = true
  assert.deepEqual((await loadMcpServers(options)).map(d => d.name), ['pi', 'local'])
  assert.deepEqual((await loadMcpServers({ ...options, profile: 'dsh', agentDir: join(home, 'dsh') })).map(d => d.name), ['shared'])
  let closed = 0
  const catalog = await connectMcp(options, () => ({
    start: () => ['write_ok', 'write_hidden', 'echo'].map(name => ({ name, inputSchema: { type: 'object' } })),
    close: () => closed++,
    callTool: (name, args) => name + ':' + args.value
  }))
  assert.equal(catalog.entries.has('mcp__pi__write_hidden'), false)
  const turn = mcpTurn(catalog, '')
  assert.deepEqual(turn.defs.map(d => d.function.name), ['mcp__pi__write_ok', 'tool_search'])
  assert.equal(turn.search('mcp__pi__echo'), 'mcp__pi__echo')
  assert.equal(turn.defs.at(-1).function.name, 'mcp__pi__echo')
  assert.equal(await catalog.entries.get('mcp__pi__echo').run({ value: 1 }), 'echo:1')
  await catalog.close()
  assert.equal(closed, 2)
})

test('une configuration avec BOM distingue une panne de démarrage d’un serveur masqué', async t => {
  const home = await mkdtemp(join(tmpdir(), 'plugin-mcp-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const mcpServers = { atlas: { command: 'fake' }, private: { command: 'fake', exposure: 'hidden' } }
  await writeFile(join(home, 'mcp.json'), '\uFEFF' + JSON.stringify({ mcpServers }))
  const catalog = await connectMcp({ home, agentDir: home }, () => ({
    start() { throw new Error('offline') },
    close() {}
  }))
  assert.deepEqual(catalog.failed, ['atlas'])
  const turn = mcpTurn(catalog, '')
  assert.deepEqual(turn.defs.map(d => d.function.name), ['tool_search'])
  assert.match(turn.search('atlas'), /indisponible.*atlas/)
  assert.equal(turn.search('private'), 'Aucun outil MCP correspondant.')
})

test('les mentions de serveurs et de fonctions dépendent du catalogue du profil actif', () => {
  const tool = { server: 'Atlas-Docs', toolName: 'inspect_repo', exposure: 'direct' }
  const entries = new Map([['mcp__atlas_docs__inspect_repo', tool], ['secret', { server: 'private', exposure: 'hidden' }]])
  for (const text of ['avec ATLAS-DOCS.', 'inspect_repo', 'mcp__atlas_docs__inspect_repo']) {
    assert.ok(mentionsMcp({ entries }, text))
  }
  assert.equal(mentionsMcp({ entries }, 'private'), false)
  assert.equal(mentionsMcp({ entries }, 'inspect_repository'), false)
  assert.equal(mentionsMcp({ entries: new Map() }, 'avec Atlas-Docs'), false)
})

test('tool_search retrouve aussi les serveurs directs et les outils déjà exposés, sans doublons', () => {
  const name = 'mcp__atlas__explore'
  for (const exposure of ['direct', 'deferred']) {
    const tool = { exposure, server: 'atlas', def: { function: { name } } }
    const entries = new Map([[name, tool], ['hidden', { ...tool, exposure: 'hidden' }]])
    const turn = mcpTurn({ entries, failed: ['other'] }, exposure === 'direct' ? '' : name)
    assert.ok(turn.defs.some(def => def.function.name === 'tool_search'))
    assert.equal(turn.search('AtLas'), name)
    assert.equal(turn.search('atlas explore'), name)
    assert.equal(turn.defs.filter(def => def.function.name === name).length, 1)
    assert.match(turn.search('other'), /indisponible/)
    assert.equal(turn.search('hidden'), 'Aucun outil MCP correspondant.')
  }
})

test('mcpFunctionName nettoie et tronque les noms', () => {
  assert.equal(mcpFunctionName('atlas', 'atlas_explore'), 'mcp__atlas__atlas_explore')
  assert.equal(mcpFunctionName('mon serveur', 'outil/xyz'), 'mcp__mon_serveur__outil_xyz')
  assert.equal(mcpFunctionName('s', 't'.repeat(100)).length, 64)
})

test('formatMcpResult joint les textes et signale les erreurs', () => {
  assert.equal(formatMcpResult({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), 'a\nb')
  assert.equal(formatMcpResult({ content: [{ type: 'text', text: 'boom' }], isError: true }), 'Erreur MCP : boom')
  assert.equal(formatMcpResult({ structuredContent: { ok: true } }), '{"ok":true}')
})

test('HTTP local découvre les ressources et lit leur contenu', async t => {
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST') return res.writeHead(405).end()
    let body = ''
    for await (const chunk of req) body += chunk
    const { id, method, params } = JSON.parse(body)
    if (id === undefined) return res.writeHead(202).end()
    const resource = { uri: 'example://local', name: 'sample' }
    const result = method === 'initialize'
      ? { protocolVersion: params.protocolVersion, capabilities: { resources: {} }, serverInfo: { name: 'test', version: '1' } }
      : method === 'resources/list' ? { resources: [resource] } : { contents: [{ uri: resource.uri, text: 'local test' }] }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jsonrpc: '2.0', id, result }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const client = new McpClient({ name: 'sample', url: new URL('http://127.0.0.1:' + server.address().port + '/mcp') })
  t.after(async () => {
    await client.close()
    server.close()
    server.closeAllConnections()
  })
  assert.deepEqual(await client.start(), [])
  assert.ok(client.resources)
  assert.match(await client.resource('listResources', {}), /example:\/\/local/)
  assert.match(await client.resource('readResource', { uri: 'example:\/\/local' }), /local test/)
})

test('client stdio : initialize, tools/list et tools/call sur un faux serveur', async () => {
  const script = `
let buf = ''
process.stdin.on('data', chunk => {
  buf += chunk
  let i
  while ((i = buf.indexOf('\\n')) >= 0) {
    const line = buf.slice(0, i); buf = buf.slice(i + 1)
    if (!line.trim()) continue
    const msg = JSON.parse(line)
    if (msg.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } } }) + '\\n')
    else if (msg.method === 'tools/list' && !msg.params.cursor) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [], nextCursor: 'page2' } }) + '\\n')
    else if (msg.method === 'tools/list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'Écho', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } }) + '\\n')
    else if (msg.method === 'tools/call') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echo:' + msg.params.arguments.text }] } }) + '\\n')
  }
})
`
  const client = new McpClient(
    { name: 'fake', command: process.execPath, args: ['-e', script], env: {} },
    { timeoutMs: 10000, callTimeoutMs: 10000 }
  )
  try {
    const tools = await client.start()
    assert.equal(tools.length, 1)
    assert.equal(tools[0].name, 'echo')
    assert.equal(await client.callTool('echo', { text: 'salut' }), 'echo:salut')
  } finally {
    await client.close()
  }
})
