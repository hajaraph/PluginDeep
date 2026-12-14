const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')
const { readFile } = require('node:fs/promises')
const { homedir } = require('node:os')
const { join, isAbsolute } = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const http = require('node:http')
const net = require('node:net')
const { localOrigin } = require('./helpers')

const home = process.env.T3CODE_HOME || join(homedir(), '.deepai-code')
const run = promisify(execFile)

function desktopCli() {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) {
    throw new Error('Cette commande nécessite Windows et DeepAI Code Desktop.')
  }
  const root = join(process.env.LOCALAPPDATA, 'Programs', 'deepai-code-desktop')
  const archive = join(root, 'resources', 'server.asar')
  return {
    executable: join(root, 'DeepAI Code.exe'),
    entry: join(archive, 'apps', 'server', 'dist', 'bin.mjs'),
    cwd: homedir(), windowsHide: true,
    env: {
      ...process.env, ELECTRON_RUN_AS_NODE: '1', T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: 'false',
      T3CODE_BUNDLED_PI_ENTRY: join(archive, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js')
    }
  }
}

function runtimeOrigin(info) {
  if (info?.version !== 1 || !Number.isInteger(info.pid) || info.pid <= 0 ||
      !Number.isInteger(info.port) || !['127.0.0.1', 'localhost'].includes(info.host)) return
  return localOrigin('http://' + info.host + ':' + info.port)
}

async function discover() {
  let info
  try {
    info = JSON.parse(await readFile(join(home, 'userdata', 'server-runtime.json'), 'utf8'))
    if (!Number.isInteger(info?.pid) || info.pid <= 0) throw new Error()
    process.kill(info.pid, 0)
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ESRCH') return
    throw new Error('Vérifiez que DeepAI Code utilise une adresse locale et un profil accessible.')
  }
  const origin = runtimeOrigin(info)
  if (!origin) throw new Error('Le serveur DeepAI Code doit écouter sur une adresse locale.')
  return origin
}

function availablePort(preferred) {
  const requested = Number.isInteger(preferred) && preferred >= 1024 && preferred <= 65535 ? preferred : 3773
  return new Promise((resolve, reject) => {
    const listener = net.createServer()
    listener.once('error', error => {
      if (error.code !== 'EADDRINUSE') return reject(error)
      listener.once('error', reject)
      listener.listen(0, '127.0.0.1')
    })
    listener.once('listening', () => {
      const port = listener.address().port
      listener.close(() => resolve(String(port)))
    })
    listener.listen(requested, '127.0.0.1')
  })
}

function ready(origin) {
  return new Promise(resolve => {
    const request = http.get(origin, { agent: false, signal: AbortSignal.timeout(1500) }, response => {
      let html = ''
      response.setEncoding('utf8')
      response.on('data', part => {
        html += part
        if (html.length > 65536) response.destroy()
      })
      response.on('close', () => resolve(response.complete && response.statusCode === 200 && html.includes('deepai-mark.png')))
      response.on('error', () => resolve(false))
    })
    request.on('error', () => resolve(false))
  })
}

function pairingUrl(output, origin) {
  const match = /^Pairing URL: (\S+)\/pair#token=([A-Za-z0-9_-]+)\r?$/m.exec(output)
  if (!match || match[1] !== origin || localOrigin(origin) !== origin) {
    throw new Error('Lien de jumelage local invalide. Reconnectez le serveur.')
  }
  return origin + '/pair#token=' + match[2]
}

async function pair(origin) {
  if (!origin || !isAbsolute(home) || origin !== await discover() || !await ready(origin)) {
    throw new Error('Reconnectez le serveur local avant de le jumeler.')
  }
  const { executable, entry, ...options } = desktopCli()
  const { stdout } = await run(executable, [
    entry, 'pair', '--base-dir', home, '--label', 'PluginDeep', '--ttl', '1m',
    '--scope', 'orchestration:read', '--scope', 'orchestration:operate', '--scope', 'filesystem:read'
  ], { ...options, timeout: 15000, maxBuffer: 65536 }).catch(() => {
    // Les erreurs du processus peuvent inclure la sortie de jumelage.
    throw new Error('DeepAI Code n’a pas pu créer de lien de jumelage. Reconnectez le serveur.')
  })
  if (origin !== await discover()) throw new Error('Le serveur a changé. Reconnectez-le.')
  return pairingUrl(stdout, origin)
}

async function chatSocket(origin) {
  if (!origin || !isAbsolute(home) || origin !== await discover() || !await ready(origin)) {
    throw new Error('Le serveur local DeepAI Code a changé.')
  }
  const { executable, entry, ...options } = desktopCli()
  try {
    const { stdout } = await run(executable, [
      entry, 'auth', 'session', 'issue', '--base-dir', home, '--label', 'PluginDeep',
      '--token-only', '--ttl', '1h', '--scope', 'orchestration:read', '--scope', 'orchestration:operate'
    ], { ...options, timeout: 15000, maxBuffer: 16384 })
    if (!stdout.trim() || origin !== await discover()) throw new Error()
    const response = await fetch(origin + '/api/auth/websocket-ticket', {
      method: 'POST', headers: { authorization: 'Bearer ' + stdout.trim() },
      redirect: 'error', signal: AbortSignal.timeout(5000)
    })
    if (!response.ok) throw new Error()
    const { ticket } = await response.json()
    if (typeof ticket !== 'string' || !ticket) throw new Error()
    const url = new URL('/ws', origin)
    url.protocol = 'ws:'
    url.searchParams.set('orchestrationProtocol', '2')
    url.searchParams.set('wsTicket', ticket)
    return new WebSocket(url)
  } catch {
    // Ni la sortie du CLI ni l’adresse de connexion ne doivent quitter l’hôte.
    throw new Error('Autorisation locale impossible. Vérifiez DeepAI Code et la version de l’éditeur.')
  }
}

async function connect(preferredPort) {
  if (!isAbsolute(home)) throw new Error('Le dossier DeepAI Code doit être un chemin absolu.')
  let origin = await discover()
  let child
  if (!origin) {
    const { executable, entry, ...options } = desktopCli()
    child = spawn(executable, [
      entry, 'start', '--no-browser', '--host', '127.0.0.1', '--port', await availablePort(preferredPort), '--base-dir', home
    ], { ...options, stdio: 'ignore' })
    await new Promise((resolve, reject) => {
      child.once('error', () => reject(new Error('Impossible de lancer DeepAI Code. Vérifiez son installation Windows.')))
      child.once('spawn', resolve)
    })
    child.unref()
  }

  const deadline = Date.now() + 25000
  while (Date.now() < deadline) {
    origin = await discover()
    if (origin && await ready(origin)) return origin
    if (!origin && child?.exitCode != null) break
    await delay(300)
  }
  throw new Error('Serveur indisponible. Vérifiez le serveur local ou choisissez le port manuellement.')
}

module.exports = { connect, discover, runtimeOrigin, availablePort, pair, pairingUrl, chatSocket }
