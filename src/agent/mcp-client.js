const { createHash } = require('node:crypto')
const { readFile } = require('node:fs/promises')
const { homedir } = require('node:os')
const { join, resolve } = require('node:path')
const { profileDir } = require('./agent-context.js')

const MAX_RESULT_CHARS = 50000

function expandEnvVars(value, env = process.env) {
  return String(value).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (all, name) => env[name] ?? all)
}

function expandStrings(values) {
  const entries = Object.entries(values || {}).filter(([, value]) => typeof value === 'string')
  return Object.fromEntries(entries.map(([name, value]) => [name, expandEnvVars(value)]))
}

function parseMcpConfig(raw) {
  const defs = []
  for (const [name, entry] of Object.entries(raw?.mcpServers || {})) {
    if (!entry || typeof entry !== 'object' || entry.enabled === false || entry.disabled === true) continue
    const def = { name }
    if (typeof entry.command === 'string' && entry.command.trim() && (!entry.type || entry.type === 'stdio')) {
      def.command = expandEnvVars(entry.command)
      def.args = Array.isArray(entry.args) ? entry.args.filter(arg => typeof arg === 'string').map(arg => expandEnvVars(arg)) : []
      def.env = expandStrings(entry.env)
      if (typeof entry.cwd === 'string' && entry.cwd) def.cwd = expandEnvVars(entry.cwd)
    } else if (typeof entry.url === 'string' && (!entry.type || ['http', 'streamable-http'].includes(entry.type))) {
      try { def.url = new URL(expandEnvVars(entry.url)) } catch { continue }
      if (!['https:', 'http:'].includes(def.url.protocol) || def.url.username || def.url.password) continue
      def.headers = expandStrings(entry.headers)
    } else continue
    if (typeof entry.description === 'string') def.description = entry.description
    if (typeof entry.exposure === 'string') def.exposure = entry.exposure
    if (entry.toolExposure && typeof entry.toolExposure === 'object') def.toolExposure = entry.toolExposure
    if (Number.isFinite(entry.timeout) && entry.timeout > 0) def.timeout = entry.timeout * 1000
    defs.push(def)
  }
  return defs
}

async function loadMcpServers({ cwd, profile = 'pi', trusted = false, home = homedir(), agentDir = profileDir(profile) } = {}) {
  const files = [join(home, '.agents', 'mcp.json'), join(agentDir, 'mcp.json')]
  if (profile === 'pi' && trusted && cwd) files.push(join(cwd, '.pi', 'mcp.json'))
  const merged = new Map()
  for (const file of files) {
    let raw
    try { raw = JSON.parse(await readFile(file, 'utf8')) } catch { continue }
    for (const [name, entry] of Object.entries(raw?.mcpServers || {})) {
      if (!entry || typeof entry !== 'object') continue
      if (merged.has(name) && !('command' in entry || 'url' in entry || 'type' in entry)) {
        const base = merged.get(name)
        for (const key of ['enabled', 'exposure', 'toolExposure']) {
          if (Object.hasOwn(entry, key)) base[key] = entry[key]
        }
      } else merged.set(name, entry)
    }
  }
  return parseMcpConfig({ mcpServers: Object.fromEntries(merged) })
}

function mcpFunctionName(server, tool) {
  const original = 'mcp__' + server + '__' + tool
  const name = original.replace(/[^\w]/g, '_')
  if (name.length <= 64) return name
  return name.slice(0, 55) + '_' + createHash('sha256').update(original).digest('hex').slice(0, 8)
}

function toolExposure(def, name, profile) {
  const overrides = def.toolExposure || {}
  if (Object.hasOwn(overrides, name)) return overrides[name]
  for (const [pattern, value] of Object.entries(overrides)) {
    if (!pattern.includes('*')) continue
    const regex = pattern.split('*').map(part => part.replace(/[.*+?^${()|[\]\\]/g, '\\$&')).join('.*')
    if (new RegExp('^' + regex + '$').test(name)) return value
  }
  return def.exposure || (profile === 'dsh' ? 'direct' : 'deferred')
}

function formatMcpResult(result) {
  const parts = []
  for (const block of result?.content || []) {
    if (block?.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block?.type === 'resource' && typeof block.resource?.text === 'string') parts.push(block.resource.text)
    else if (block?.type === 'image') parts.push('[image ' + (block.mimeType || '') + ']')
    else if (block) parts.push('[' + String(block.type || 'resource') + ']')
  }
  if (!parts.length && result?.structuredContent !== undefined) {
    parts.push(JSON.stringify(result.structuredContent))
  }
  let text = parts.join('\n')
  if (result?.isError) text = 'Erreur MCP : ' + (text || 'échec de l’outil')
  if (text.length > MAX_RESULT_CHARS) text = text.slice(0, MAX_RESULT_CHARS) + '\n…[tronqué]'
  return text
}

class McpClient {
  constructor(def, { cwd, timeoutMs = 15000, callTimeoutMs = 60000 } = {}) {
    this.def = def
    this.cwd = cwd || homedir()
    this.timeout = def.timeout || timeoutMs
    this.callTimeout = def.timeout || callTimeoutMs
  }

  async start() {
    const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
    const { command, args, env, cwd, url, headers } = this.def
    if (url) {
      const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js')
      this.transport = new StreamableHTTPClientTransport(url, { requestInit: { headers, redirect: 'error' } })
    } else {
      const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')
      this.transport = new StdioClientTransport({
        command, args, env, cwd: resolve(this.cwd, cwd || '.'), stderr: 'ignore'
      })
    }
    this.client = new Client({ name: 'plugin-deep', version: require('../../package.json').version })
    await this.client.connect(this.transport, { timeout: this.timeout })
    const capabilities = this.client.getServerCapabilities()
    this.resources = Boolean(capabilities?.resources)
    if (!capabilities?.tools) return []
    const tools = []
    const seen = new Set()
    let cursor
    do {
      const page = await this.client.listTools(cursor ? { cursor } : {}, { timeout: this.timeout })
      tools.push(...page.tools)
      cursor = page.nextCursor
      if (cursor && seen.has(cursor)) throw new Error('Curseur MCP répété')
      seen.add(cursor)
    } while (cursor)
    return tools
  }

  async callTool(name, args = {}, signal) {
    const result = await this.client.callTool({ name, arguments: args }, undefined,
      { signal, timeout: this.callTimeout, resetTimeoutOnProgress: true })
    return formatMcpResult(result)
  }

  async resource(method, params, signal) {
    const result = await this.client[method](params, { signal, timeout: this.callTimeout })
    return formatMcpResult({ structuredContent: result })
  }

  async close() {
    await this.client?.close().catch(() => {})
  }
}

const resourceMethods = {
  list_mcp_resources: 'listResources',
  list_mcp_resource_templates: 'listResourceTemplates',
  read_mcp_resource: 'readResource'
}

function definition(name, description, parameters) {
  return { type: 'function', function: { name, description, parameters } }
}

async function connectMcp(options, createClient = def => new McpClient(def, options)) {
  const defs = await loadMcpServers(options)
  const entries = new Map()
  const resources = new Map()
  const clients = new Set()
  const failed = []
  const results = await Promise.allSettled(defs.map(async def => {
    const client = createClient(def)
    clients.add(client)
    try {
      const tools = await client.start()
      return { def, client, tools }
    } catch (error) {
      clients.delete(client)
      await client.close()
      throw error
    }
  }))
  for (const [i, result] of results.entries()) {
    if (result.status === 'rejected') {
      failed.push(defs[i].name)
      continue
    }
    const { def, client, tools } = result.value
    if (client.resources && def.exposure !== 'hidden') resources.set(def.name, client)
    for (const tool of tools) {
      const exposure = toolExposure(def, tool.name, options.profile)
      if (exposure === 'hidden') continue
      let name = mcpFunctionName(def.name, tool.name)
      if (entries.has(name)) {
        const hash = createHash('sha256').update(JSON.stringify([def.name, tool.name])).digest('hex').slice(0, 8)
        name = name.slice(0, 55) + '_' + hash
      }
      entries.set(name, {
        def: definition(name, (tool.description || tool.name) + ' (MCP ' + def.name + ')', tool.inputSchema),
        exposure, server: def.name, description: def.description,
        run: (args, signal) => client.callTool(tool.name, args, signal)
      })
    }
  }
  if (resources.size) {
    for (const [name, method] of Object.entries(resourceMethods)) {
      const read = method === 'readResource'
      const parameters = {
        type: 'object', required: read ? ['server', 'uri'] : ['server'], additionalProperties: false,
        properties: { server: { type: 'string', enum: [...resources.keys()] }, [read ? 'uri' : 'cursor']: { type: 'string' } }
      }
      entries.set(name, {
        exposure: 'direct', def: definition(name, name.replaceAll('_', ' ') + ' on a connected server.', parameters),
        run: ({ server, ...params }, signal) => {
          const client = resources.get(server)
          if (!client) throw new Error('Serveur MCP inconnu.')
          return client.resource(method, params, signal)
        }
      })
    }
  }
  return { entries, failed, close: () => Promise.allSettled([...clients].map(client => client.close())) }
}

function mcpTurn({ entries }, text) {
  const defs = []
  const deferred = new Map()
  const servers = new Set()
  for (const [name, tool] of entries) {
    if (tool.exposure === 'direct' || text.includes(name)) defs.push(tool.def)
    else {
      deferred.set(name, tool)
      servers.add(tool.server + (tool.description ? ' (' + tool.description + ')' : ''))
    }
  }
  if (deferred.size) {
    defs.push(definition('tool_search',
      'Find MCP tools by name or keyword and enable matching tools for the next call. Servers: ' + [...servers].join(', '),
      { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false }))
  }
  function search(query) {
    const terms = typeof query === 'string' ? query.toLowerCase().trim().split(/\s+/).filter(Boolean) : []
    if (!terms.length) return 'Indiquez un nom ou un mot-clé.'
    const matches = []
    for (const [name, tool] of deferred) {
      const description = [name, tool.def.function.description, tool.description].join(' ').toLowerCase()
      if (!terms.every(word => description.includes(word))) continue
      if (!defs.includes(tool.def)) defs.push(tool.def)
      matches.push(name)
      if (matches.length >= 8) break
    }
    return matches.join('\n') || 'Aucun outil MCP correspondant.'
  }
  return { defs, search }
}

module.exports = {
  expandEnvVars, parseMcpConfig, loadMcpServers, mcpFunctionName, formatMcpResult, McpClient, connectMcp, mcpTurn
}
