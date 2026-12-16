import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { start } from './process.ts'
import { inspectProject, projectFile, type Report } from './project.ts'

const mime: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.woff2': 'font/woff2', '.json': 'application/json'
}

export async function browserTest(root: string, args: Record<string, unknown>, signal: AbortSignal): Promise<Report> {
  const { path = '/', actions = [], width = 1280, height = 800, server = 'static' } = args
  if (typeof path !== 'string' || !/^\/(?!\/)/.test(path) || path.includes('\\')) throw Error('Expected /path')
  if (![width, height].every(n => typeof n === 'number' && Number.isInteger(n) && n >= 240 && n <= 1920)) throw Error('Invalid viewport')
  if (!Array.isArray(actions) || actions.length > 15 || actions.some(a => !a || !['click', 'fill', 'press', 'visible', 'text'].includes(a.op)
    || typeof a.selector !== 'string' || !a.selector || a.selector.length > 500
    || (!['visible', 'click'].includes(a.op) && (typeof a.value !== 'string' || a.value.length > 2000)))) throw Error('Invalid browser actions')
  signal.throwIfAborted()
  const host = '127.0.0.1'
  const http = createServer(async (req, res) => {
    try {
      const path = decodeURIComponent((req.url || '/').split('?')[0]).slice(1) || 'index.html'
      const type = mime[extname(path)]
      const file = type && !/(^|\/)\./.test(path) && await projectFile(root, path)
      if (!file || (await stat(file)).size > 8388608) throw Error()
      const data = await readFile(file)
      res.writeHead(200, { 'Content-Type': type }).end(data)
    } catch { res.writeHead(404).end() }
  })
  http.listen(0, host)
  await once(http, 'listening')
  let dev
  try {
    const address = http.address()
    if (!address || typeof address === 'string') throw Error('No local port')
    const { port } = address
    const origin = 'http://' + host + ':' + port
    if (server !== 'static') {
      const { tasks, report } = await inspectProject(root)
      if (typeof server !== 'string' || !report.servers.includes(server)) throw Error('Unknown server script')
      const task = tasks.get(server)!
      if (report.technologies.includes('vite') || report.technologies.includes('next')) {
        if (task.program === 'npm') task.args.push('--')
        task.args.push(report.technologies.includes('next') ? '--hostname' : '--host', host, '--port', String(port))
      }
      await new Promise<void>(resolve => http.close(() => resolve()))
      dev = start(task, root, signal, 80000, undefined, port)
      let exited: Report | undefined
      dev.done.then(result => { exited = result })
      const deadline = Date.now() + 30000
      for (;;) {
        if (exited) throw Error(exited.output.slice(-1500))
        if (Date.now() > deadline) throw Error('Server did not start on PORT. Use a script that supports PORT and HOST.')
        await delay(250, undefined, { signal })
        try {
          const response = await fetch(origin, { redirect: 'manual', signal: AbortSignal.timeout(800) })
          await response.body?.cancel()
          break
        } catch { /* serveur en démarrage */ }
      }
    }
    const task = { program: process.platform === 'win32' ? 'python' : 'python3', args: ['-E', '-B', join(__dirname, 'browser.py')] }
    const result = await start(task, __dirname, signal, 45000, JSON.stringify({ origin, path, actions, width, height })).done
    if (result.failed) throw Error('Playwright Python + Chromium required. ' + result.output.slice(-600))
    const data = JSON.parse(result.output)
    const { screenshot, ...report } = data
    return { failed: report.errors.length > 0, output: JSON.stringify(report, null, 2).slice(0, 12000), screenshot }
  } finally {
    if (dev) { dev.stop(); await dev.done }
    if (http.listening) { http.close(); http.closeAllConnections() }
  }
}
