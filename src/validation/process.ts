import { execFile, spawn } from 'node:child_process'
import { inspectProject, type Task, type Report } from './project.ts'

export function start(task: Task, root: string, signal: AbortSignal, timeout: number, input?: string, port?: number) {
  signal.throwIfAborted()
  const win = process.platform === 'win32'
  const batch = win && ['npm', 'pnpm', 'yarn', 'mvn', 'composer'].includes(task.program)
  // Seules les tâches prédéfinies peuvent utiliser cmd. Aucune saisie du modèle.
  const program = batch ? 'cmd.exe' : task.program
  const args = batch ? ['/d', '/s', '/c', [task.program, ...task.args].join(' ')] : task.args
  const child = spawn(program, args, {
    cwd: root, windowsHide: true, detached: !win,
    env: { ...process.env, CI: 'true', BROWSER: 'none', ...(port ? { PORT: String(port), HOST: '127.0.0.1' } : {}) }
  })
  let log = ''
  let error = ''
  let stopped = false
  const stop = () => {
    if (stopped || !child.pid || child.exitCode !== null) return
    stopped = true
    if (win) execFile('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {})
    else { try { process.kill(-child.pid, 'SIGKILL') } catch { child.kill() } }
  }
  const abort = () => { error = 'Interrupted'; stop() }
  const timer = setTimeout(() => { error = 'Timeout'; stop() }, timeout)
  signal.addEventListener('abort', abort, { once: true })
  const done = new Promise<Report>(resolve => {
    child.on('error', e => { error = e.message })
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8')
      stream.on('data', chunk => {
        log += chunk
        if (input && log.length > 4_000_000) { error = 'Output too large'; stop() }
        else if (!input) log = log.slice(-12000)
      })
    }
    child.once('close', code => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      resolve({ failed: code !== 0 || Boolean(error), output: error || log || 'Exit ' + code })
    })
  })
  return { done, stop }
}

export async function checkProject(root: string, name: string, signal: AbortSignal): Promise<Report> {
  const { tasks, report } = await inspectProject(root)
  const names = name === 'auto' ? report.automatic : [name]
  if (!names.length) return { failed: true, output: 'No recognized checks. Inspect the project and report what could not be tested.' }
  const lines = []
  for (const key of names) {
    const task = tasks.get(key)
    if (!task || !report.checks.includes(key)) throw Error('Unknown check. Available: ' + report.checks.join(', '))
    const result = await start(task, root, signal, 120000).done
    lines.push([result.failed ? 'FAIL' : 'PASS', task.program, ...task.args].join(' ') + '\n' + result.output.slice(-5500))
    if (result.failed) return { failed: true, output: lines.join('\n') }
  }
  return { output: lines.join('\n') }
}
