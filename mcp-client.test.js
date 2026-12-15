const assert = require('node:assert/strict')
const test = require('node:test')
const { McpStdioClient, expandEnvVars, formatMcpResult, mcpFunctionName, parseMcpConfig } = require('./mcp-client')

test('parseMcpConfig garde les serveurs stdio avec commande', () => {
  const defs = parseMcpConfig({
    mcpServers: {
      local: { command: 'node', args: ['srv.js'], env: { KEY: 'valeur' } },
      distant: { type: 'http', url: 'https://example.com/mcp' },
      sansCommande: { args: [] }
    }
  })
  assert.deepEqual(defs, [{ name: 'local', command: 'node', args: ['srv.js'], env: { KEY: 'valeur' } }])
})

test('expandEnvVars remplace ${VAR} par l’environnement', () => {
  assert.equal(expandEnvVars('${HOME}/x/${INCONNU}', { HOME: '/home/me' }), '/home/me/x/${INCONNU}')
})

test('mcpFunctionName nettoie et tronque les noms', () => {
  assert.equal(mcpFunctionName('codegraph', 'codegraph_explore'), 'codegraph__codegraph_explore')
  assert.equal(mcpFunctionName('mon serveur', 'outil/xyz'), 'mon_serveur__outil_xyz')
  assert.equal(mcpFunctionName('s', 't'.repeat(100)).length, 64)
})

test('formatMcpResult joint les textes et signale les erreurs', () => {
  assert.equal(formatMcpResult({ content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }), 'a\nb')
  assert.equal(formatMcpResult({ content: [{ type: 'text', text: 'boom' }], isError: true }), 'Erreur MCP : boom')
  assert.equal(formatMcpResult({ structuredContent: { ok: true } }), '{"ok":true}')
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
    if (msg.method === 'initialize') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-03-26', capabilities: {}, serverInfo: { name: 'fake', version: '1' } } }) + '\\n')
    else if (msg.method === 'tools/list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'echo', description: 'Écho', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } }] } }) + '\\n')
    else if (msg.method === 'tools/call') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'echo:' + msg.params.arguments.text }] } }) + '\\n')
  }
})
`
  const client = new McpStdioClient(
    { name: 'fake', command: process.execPath, args: ['-e', script], env: {} },
    { timeoutMs: 10000, callTimeoutMs: 10000 }
  )
  try {
    const tools = await client.start()
    assert.equal(tools.length, 1)
    assert.equal(tools[0].name, 'echo')
    assert.equal(await client.callTool('echo', { text: 'salut' }), 'echo:salut')
  } finally {
    client.close()
  }
})
