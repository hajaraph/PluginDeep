import { execFile, type ExecFileException } from 'node:child_process'
import { access, constants, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { tool } from './tool-schema.ts'
import type { ToolDefinition } from '../types.ts'

type ShellName = 'powershell' | 'pwsh' | 'cmd' | 'bash' | 'sh' | 'zsh' | 'fish'
type ToolArgs = Record<string, unknown>
interface ShellContext { command?: ToolDefinition; guidance: string; files: Map<ShellName, string>; shell?: ShellName }

function commandDefinition(host: string, shell: ShellName, available: ShellName[]): ToolDefinition {
  return tool('run_command',
    `Run tests, builds, scripts or other CLI commands in the workspace root on ${host} (default shell: ${shell}). For project exploration use list_files, search and read_file. Output is returned directly. Do not redirect it to scratch files.`, {
      command: { type: 'string', description: `Use ${shell} syntax unless selecting another shell explicitly.` },
      shell: {
        type: 'string',
        enum: ['auto', ...available],
        description: 'Omit or use auto for automatic shell selection. Only override for syntax specific to another listed shell.'
      },
      timeout: { type: 'integer', minimum: 1, maximum: 600, description: 'Timeout in seconds (default 120, max 600)' }
    }, ['command'])
}

function cap(text: string, max = 12000): string {
  if (text.length <= max) return text
  const head = Math.floor(max * 0.7)
  const tail = max - head
  return text.slice(0, head) + `\n…[tronqué, ${text.length} caractères au total]…\n` + text.slice(-tail)
}

// execFile décode les flux en UTF-8, y compris avec Windows PowerShell 5.1.
const powerShellArgs = (command: string) => ['-NoProfile', '-NonInteractive', '-Command',
  '$OutputEncoding = [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n' + command]

const unixArgs = (command: string) => ['-c', command]
const SHELL_ARGS: Record<ShellName, (command: string) => string[]> = {
  powershell: powerShellArgs,
  pwsh: powerShellArgs,
  // Avec /s /c, cmd retire les guillemets externes et préserve ceux de la commande.
  cmd: command => ['/d', '/s', '/c', `"${command}"`],
  bash: unixArgs, sh: unixArgs, zsh: unixArgs, fish: unixArgs
}
const SHELLS: ShellName[] = Object.keys(SHELL_ARGS) as ShellName[]

async function isExecutable(file: string): Promise<boolean> {
  try {
    await access(file, constants.X_OK)
    return (await stat(file)).isFile()
  } catch { return false }
}

export async function detectTools(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, executable: (file: string) => Promise<boolean> = isExecutable): Promise<ShellContext> {
  const win = platform === 'win32'
  const path = win ? win32 : posix
  const dirs = (env.PATH || '').split(path.delimiter)
  const system = path.join(env.SystemRoot || 'C:\\Windows', 'System32')
  const programs = [env.ProgramFiles, env['ProgramFiles(x86)']].filter((dir): dir is string => Boolean(dir))
  const gitBins = programs.flatMap(base => [path.join(base, 'Git', 'bin'), path.join(base, 'Git', 'usr', 'bin')])
  const preferred: Partial<Record<ShellName, string[]>> = win ? {
    powershell: [path.join(system, 'WindowsPowerShell', 'v1.0')],
    pwsh: programs.map(base => path.join(base, 'PowerShell', '7')),
    cmd: [system],
    bash: gitBins,
    sh: gitBins
  } : {}

  const files = new Map<ShellName, string>()
  await Promise.all(SHELLS.map(async shell => {
    if (!win && shell === 'cmd') return
    const locations = win ? (preferred[shell] || []) : ['/bin', '/usr/bin']
    for (const dir of new Set([...locations, ...dirs])) {
      if (!path.isAbsolute(dir)) continue
      // Le lanceur WSL de System32 ne garantit pas un Bash local dans le projet.
      if (win && shell === 'bash' && path.resolve(dir).toLowerCase() === system.toLowerCase()) continue
      const file = path.join(dir, win ? shell + '.exe' : shell)
      if (await executable(file)) {
        files.set(shell, file)
        return
      }
    }
  }))

  const available: ShellName[] = SHELLS.filter(name => files.has(name))
  const priority: ShellName[] = win ? ['powershell', 'pwsh', 'cmd'] :
    platform === 'darwin' ? ['zsh', 'sh', 'bash'] : ['bash', 'sh', 'zsh']
  const shell = priority.find(name => files.has(name)) || available[0]
  const host = ({ win32: 'Windows', darwin: 'macOS', linux: 'Linux' } as Record<string, string>)[platform] || platform
  let command
  let guidance
  if (shell) {
    command = commandDefinition(host, shell, available)
    guidance = `run_command executes on ${host}. ` +
      `Use shell="auto" (default: ${shell}). Available shells: ${available.join(', ')}. ` +
      `Use the selected shell's syntax directly, without wrapping it in another shell. ` +
      commandSyntax(shell, platform)
    if (win) guidance += files.has('bash') || files.has('sh')
      ? ' Leave shell on auto for Unix searches such as grep. Do not mix Unix and PowerShell pipeline commands.'
      : ' Use the search tool instead of Unix grep.'
  } else {
    guidance = `No supported shell detected on ${host}. Command execution is unavailable.`
  }
  return { command, guidance, files, shell }
}

function commandSyntax(shell: ShellName, platform: string): string {
  if (shell === 'powershell' || shell === 'pwsh') {
    const npm = platform === 'win32' ? 'npm.cmd' : 'npm'
    return `Use PowerShell syntax, e.g. $env:CI = "true"; ${npm} test. Avoid &&, ||, export and /dev/null. Run dependent commands separately and check exit codes.`
  }
  if (shell === 'cmd') return 'Use cmd.exe syntax, e.g. set "CI=true" && npm.cmd test. Use %VAR% for variables.'
  if (shell === 'fish') return 'Use fish syntax, e.g. env CI=true npm test. Chain with and.'
  return 'Use Unix paths and shell syntax, e.g. CI=true npm test && npm run build. ' +
    (shell === 'sh' ? 'Use POSIX sh only, no [[ ]], source or Bash arrays. ' : '') +
    (platform === 'darwin' ? 'Use macOS BSD options. Do not assume GNU tools.' : '')
}

let toolsPromise: Promise<ShellContext> | undefined
export function getShellContext() {
  return toolsPromise ??= detectTools(process.platform, process.env)
}

// Résoudre avant l'approbation. Ne jamais rejouer une commande qui a échoué.
export function commandArgs(args: ToolArgs, context: ShellContext): ToolArgs {
  const value = args.shell
  if (value != null && (typeof value !== 'string' || !/^(auto)?$/i.test(value.trim()))) return args
  const command = args.command ?? args.cmd
  const { shell, files } = context
  if (!shell || typeof command !== 'string') return args
  const unix = files.has('bash') ? 'bash' : files.has('sh') ? 'sh' : undefined
  if (unix && (shell === 'powershell' || shell === 'pwsh' || shell === 'cmd')) {
    // Se limiter aux commandes et pipelines Unix simples, sans syntaxe Windows.
    const stages = command.split('|').map(part => part.trim())
    const unixFilter = /^(?:grep|egrep|fgrep|awk|sed|head|tail|cut|wc|uniq|tr)(?:\s|$)/
    const unixList = /^(?:ls\s+-[a-zA-Z]+|find\s+\S+\s+-(?:name|iname|type|path|maxdepth))(?:\s|$)/
    if (!/[;&<>$\r\n]|[a-z]:[\\/]|\\[\\\w]/i.test(command)
      && (unixFilter.test(stages[0]) || unixList.test(stages[0]))
      && stages.slice(1).every(part => unixFilter.test(part) || /^sort(?:\s|$)/.test(part))) {
      return { ...args, shell: unix }
    }
  }
  return { ...args, shell }
}

function normalizeShell(value: unknown, { shell, files }: ShellContext): ShellName {
  if (!shell) throw new Error('Aucun shell disponible.')
  const key = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (value == null || (typeof value === 'string' && (!key || key === 'auto'))) return shell
  const name = key === 'ps' ? 'powershell' : key.replace(/\.exe$/, '')
  if (!SHELLS.includes(name as ShellName)) throw new Error(`shell inconnu. Shells disponibles : auto, ${[...files.keys()].join(', ')}.`)
  if (!files.has(name as ShellName)) throw new Error(`shell "${name}" indisponible. Utilisez auto (${shell}) avec la syntaxe adaptée.`)
  return name as ShellName
}

export async function runCommandTool(args: ToolArgs, root: string, signal?: AbortSignal): Promise<string> {
  const command = args.command
  if (typeof command !== 'string' || !command.trim()) return 'Erreur (run_command) : commande manquante.'
  const context = await getShellContext()
  const shell = normalizeShell(args.shell, context)
  if (signal?.aborted) return '[code ABORTED] (annulé)'
  const timeout = Math.min(600, Math.max(1, Math.floor(Number(args.timeout)) || 120)) * 1000
  const options = { cwd: root, timeout, signal, windowsHide: true, windowsVerbatimArguments: shell === 'cmd', maxBuffer: 1024 * 1024, encoding: 'utf8' as const }
  const file = context.files.get(shell)!
  const { error, stdout, stderr } = await new Promise<{ error: ExecFileException | null; stdout: string; stderr: string }>(resolve => {
    execFile(file, SHELL_ARGS[shell](command), options, (error, stdout, stderr) => resolve({ error, stdout, stderr }))
  })
  if (error?.code === 'ENOENT') {
    return `Erreur (run_command) : shell "${shell}" ou dossier de travail introuvable. Rechargez la fenêtre si les shells ont changé.`
  }
  if (signal?.aborted) return '[code ABORTED] (annulé)'
  const output = [stdout, stderr].filter(Boolean).join('\n').trim()
  const code = error ? (error.code ?? error.signal ?? 'erreur') : 0
  return cap(`[code ${code}] [${shell}]${error?.killed ? ' (délai dépassé)' : ''}\n${output || '(aucune sortie)'}`)
}
