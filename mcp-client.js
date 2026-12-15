const { spawn } = require('node:child_process')
const { createHash } = require('node:crypto')
const { readFile } = require('node:fs/promises')
const { homedir } = require('node:os')
const { join } = require('node:path')
const { piHomeDir } = require('./pi-history')

// Client MCP (stdio, JSON-RPC ligne par ligne) pour les serveurs déclarés
// dans ~/.agents/mcp.json (emplacement par défaut de tous les agents IA)
// et dans le mcp.json de pi du Desktop, fusionnés par nom de serveur.

const PROTOCOL_VERSION = '2025-03-26'
const MAX_RESULT_CHARS = 50000

function expandEnvVars(value, env = process.env) {
  return String(value).replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (all, name) => env[name] ?? all)
}

function parseMcpConfig(raw) {
  const servers = raw?.mcpServers
  if (!servers || typeof servers !== 'object') return []
  const defs = []
  for (const [name, entry] of Object.entries(servers)) {
    if (!entry || typeof entry !== 'object') continue
    if (entry.type && entry.type !== 'stdio') continue
    if (typeof entry.command !== 'string' || !entry.command) continue
    const env = {}
    if (entry.env && typeof entry.env === 'object') {
      for (const [key, value] of Object.entries(entry.env)) {
        if (typeof value === 'string') env[key] = expandEnvVars(value)
      }
    }
    defs.push({
      name,
      command: expandEnvVars(entry.command),
      args: Array.isArray(entry.args) ? entry.args.filter(arg => typeof arg === 'string').map(arg => expandEnvVars(arg)) : [],
      env
    })
  }
  return defs
}

async function loadMcpServers(paths) {
  const files = paths || [
    join(homedir(), '.agents', 'mcp.json'),
    join(piHomeDir(), 'mcp.json')
  ]
  const byName = new Map()
  for (const file of files) {
    let raw
    try { raw = JSON.parse(await readFile(file, 'utf8')) } catch { continue }
    for (const def of parseMcpConfig(raw)) {
      if (!byName.has(def.name)) byName.set(def.name, def)
    }
  }
  return [...byName.values()]
}

function mcpFunctionName(server, tool) {
  let name = (server + '__' + tool).replace(/[^\w-]/g, '_')
  if (name.length > 64) {
    const hash = createHash('sha256').update(name).digest('hex').slice(0, 8)
    name = name.slice(0, 55) + '-' + hash
  }
  return name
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

class McpStdioClient {
  constructor(def, options = {}) {
    this.def = def
    this.spawnImpl = options.spawn || spawn
    this.cwd = options.cwd
    this.timeoutMs = options.timeoutMs || 15000
    this.callTimeoutMs = options.callTimeoutMs || 120000
    this.nextId = 0
    this.pending = new Map()
    this.buffer = ''
    this.stderr = ''
    this.child = undefined
    this.closed = false
  }

  start() {
    if (this.child) return Promise.resolve(this.tools)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.close()
        reject(new Error('délai dépassé au démarrage'))
      }, this.timeoutMs)
      const done = error => {
        clearTimeout(timer)
        if (error) reject(error)
        else resolve(this.tools)
      }
      let child
      try {
        child = this.spawnImpl(this.def.command, this.def.args, {
          cwd: this.cwd, windowsHide: true,
          env: { ...process.env, ...this.def.env }
        })
      } catch (error) { return done(error) }
      this.child = child
      child.stderr?.on('data', chunk => { this.stderr = (this.stderr + chunk).slice(-2000) })
      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', chunk => this.#onData(chunk))
      child.on('error', error => { this.#failAll(error); done(error) })
      child.on('exit', () => {
        if (!this.closed) this.#failAll(new Error('serveur MCP arrêté'))
      })
      this.#request('initialize', {
        protocolVersion: PROTOCOL_VERSION, capabilities: {},
        clientInfo: { name: 'plugin-deep', version: '0.7.49' }
      }).then(async result => {
        this.serverInfo = result?.serverInfo
        this.#notify('notifications/initialized', {})
        const listed = await this.#request('tools/list', {})
        this.tools = Array.isArray(listed?.tools) ? listed.tools : []
        done()
      }).catch(done)
    })
  }

  async callTool(name, args = {}, signal) {
    const result = await this.#request('tools/call', { name, arguments: args || {} }, signal, this.callTimeoutMs)
    return formatMcpResult(result)
  }

  close() {
    this.closed = true
    this.#failAll(new Error('serveur MCP fermé'))
    try { this.child?.stdin?.end() } catch { /* déjà fermé */ }
    try { this.child?.kill() } catch { /* déjà fermé */ }
    this.child = undefined
  }

  #failAll(error) {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer)
      pending.onAbort?.()
      pending.reject(error)
    }
    this.pending.clear()
  }

  #onData(chunk) {
    this.buffer += chunk
    let index
    while ((index = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, index).trim()
      this.buffer = this.buffer.slice(index + 1)
      if (!line) continue
      let message
      try { message = JSON.parse(line) } catch { continue }
      if (message.method && message.id !== undefined) {
        this.#send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } })
        continue
      }
      const pending = this.pending.get(message.id)
      if (!pending) continue
      this.pending.delete(message.id)
      clearTimeout(pending.timer)
      pending.onAbort?.()
      if (message.error) pending.reject(new Error(message.error.message || 'erreur MCP'))
      else pending.resolve(message.result)
    }
  }

  #send(message) {
    this.child?.stdin?.write(JSON.stringify(message) + '\n')
  }

  #notify(method, params) {
    this.#send({ jsonrpc: '2.0', method, params })
  }

  #request(method, params, signal, timeoutMs = this.timeoutMs) {
    return new Promise((resolve, reject) => {
      if (!this.child) return reject(new Error('serveur MCP non démarré'))
      if (signal?.aborted) return reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      const id = ++this.nextId
      const pending = { resolve, reject, onAbort: undefined, timer: undefined }
      const cleanup = () => {
        this.pending.delete(id)
        clearTimeout(pending.timer)
        signal?.removeEventListener?.('abort', onAbort)
      }
      const onAbort = () => {
        cleanup()
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))
      }
      pending.onAbort = cleanup
      pending.timer = setTimeout(() => {
        cleanup()
        reject(new Error('délai dépassé (' + method + ')'))
      }, timeoutMs)
      signal?.addEventListener?.('abort', onAbort, { once: true })
      this.pending.set(id, pending)
      try {
        this.#send({ jsonrpc: '2.0', id, method, params })
      } catch (error) {
        cleanup()
        reject(error)
      }
    })
  }
}

module.exports = {
  PROTOCOL_VERSION, MAX_RESULT_CHARS,
  expandEnvVars, parseMcpConfig, loadMcpServers, mcpFunctionName, formatMcpResult, McpStdioClient
}
