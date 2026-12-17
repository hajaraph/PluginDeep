import { fileTools, tool } from '../agent/tool-schema.ts'
import { TOOL_KIND } from '../agent/tools.ts'
import type { DirectMode } from '../config/plugin-settings.ts'
import { inspectProject, type Report } from './project.ts'
import { checkProject } from './process.ts'
import { browserTest } from './browser.ts'
import { Sandbox } from './sandbox.ts'

const string = { type: 'string' }
const js = tool('sandbox_js', 'Test plain JavaScript in isolated QuickJS without Node, DOM or network. Optional relative JS files run first. Use assert(condition, message) and console.log().', {
  code: string, files: { type: 'array', items: string, maxItems: 16 }
}, ['code'])
const sandboxTools = [
  tool('run_command', 'Default terminal: virtual Bash in /project, shared across calls. Supports grep, ls, find, sed, awk and pipes. No host commands, npm, network or PowerShell. Edits stay virtual.', { command: string }, ['command']),
  js, tool('sandbox_diff', 'Review changes against the initial in-memory snapshot.')
]
export const isolatedTools = [...fileTools(true), ...sandboxTools]
const virtualNames = new Set(sandboxTools.map(t => t.function.name))
const isolatedNames = new Set(isolatedTools.map(t => t.function.name))

export function toolPolicy(name: string, mode: DirectMode = 'approval-required', sandboxOnly = false) {
  if (name === 'view_attachment') return 'allow'
  if (sandboxOnly && !isolatedNames.has(name)) return 'deny'
  const kind = TOOL_KIND[name as keyof typeof TOOL_KIND]
  if (kind === 'read' || name === 'project_inspect' || name === 'sandbox_diff') return 'allow'
  if (mode === 'full-access' || (mode === 'auto' && (kind === 'write' || virtualNames.has(name)))) return 'allow'
  return 'ask'
}

export function usesSandbox(name: string, sandboxOnly: boolean) {
  return (sandboxOnly ? isolatedNames : virtualNames).has(name)
}

export const validationTools = [
  ...sandboxTools,
  tool('project_inspect', 'Identify technologies, packages, supported checks and local development scripts.'),
  tool('project_check', 'Run a detected check in the real project. Use auto for type checking and tests. Read failures, fix the cause, and verify again.', {
    check: { ...string, description: 'auto or a check from project_inspect' }
  }),
  tool('browser_test', 'Start a temporary local static or development server, run Playwright Chromium actions, return page text, console errors and a screenshot, then stop. Use a local path only.', {
    server: { type: 'string', enum: ['static', 'dev', 'start', 'preview'] },
    path: { ...string, description: 'Local path starting with /, defaults to /' },
    width: { type: 'integer', minimum: 240, maximum: 1920 },
    height: { type: 'integer', minimum: 240, maximum: 1920 },
    actions: { type: 'array', maxItems: 15, items: { type: 'object', additionalProperties: false,
      properties: { op: { type: 'string', enum: ['click', 'fill', 'press', 'visible', 'text'] }, selector: string, value: string },
      required: ['op', 'selector'] } }
  })
]
export const validationNames = new Set(validationTools.map(t => t.function.name))

export async function validate(name: string, args: Record<string, unknown>, root: string, signal: AbortSignal, sandbox?: Sandbox): Promise<Report> {
  try {
    if (sandbox) return await sandbox.execute(name, args, signal)
    if (name === 'project_inspect') return { output: JSON.stringify((await inspectProject(root)).report) }
    if (name === 'project_check') return await checkProject(root, String(args.check ?? 'auto'), signal)
    if (name === 'browser_test') return await browserTest(root, args, signal)
    throw Error('Unavailable tool or missing sandbox')
  } catch (error) {
    return { failed: true, output: error instanceof Error ? error.message : 'Validation failed' }
  }
}
