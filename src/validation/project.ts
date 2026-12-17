import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveMention } from '../shared/composer.ts'
import type { ImageAttachment } from '../types.ts'
import type { TextChange } from '../agent/review.ts'

export type Task = { program: string; args: string[] }
export type Report = { output: string; failed?: boolean; screenshot?: string; image?: ImageAttachment; changes?: TextChange[] }

export async function inspectProject(root: string) {
  const names = new Set((await readdir(root, { withFileTypes: true })).filter(f => !f.isSymbolicLink()).map(f => f.name))
  const technologies: string[] = []
  const tasks = new Map<string, Task>()
  const dependencies = new Set<string>()
  let manager = ''
  if (names.has('package.json')) {
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
    manager = names.has('pnpm-lock.yaml') ? 'pnpm' : names.has('yarn.lock') ? 'yarn'
      : names.has('bun.lock') || names.has('bun.lockb') ? 'bun' : 'npm'
    technologies.push('Node.js')
    for (const key of ['dependencies', 'devDependencies', 'peerDependencies']) {
      for (const name of Object.keys(pkg[key] || {})) dependencies.add(name)
    }
    for (const name of ['typecheck', 'test', 'lint', 'build', 'dev', 'start', 'preview']) {
      if (typeof pkg.scripts?.[name] === 'string' && !pkg.scripts[name].includes('no test specified')) {
        tasks.set(name, { program: manager, args: ['run', name] })
      }
    }
    if (names.has('tsconfig.json') || dependencies.has('typescript')) technologies.push('TypeScript')
    for (const name of ['react', 'vue', 'svelte', '@angular/core', 'vite', 'next', 'express', 'vitest', 'jest', '@playwright/test']) {
      if (dependencies.has(name)) technologies.push(name)
    }
  }
  if (names.has('index.html')) technologies.push('HTML')
  if (['pyproject.toml', 'requirements.txt', 'pytest.ini', 'setup.py'].some(n => names.has(n))) {
    technologies.push('Python')
    tasks.set('pytest', { program: process.platform === 'win32' ? 'python' : 'python3', args: ['-m', 'pytest', '-q'] })
  }
  for (const [file, tech, program, arg] of [
    ['Cargo.toml', 'Rust', 'cargo', 'test'], ['go.mod', 'Go', 'go', 'test'],
    ['pom.xml', 'Java', 'mvn', 'test'], ['composer.json', 'PHP', 'composer', 'test']
  ]) {
    if (!names.has(file)) continue
    technologies.push(tech)
    tasks.set(program, { program, args: program === 'go' ? [arg, './...'] : [arg] })
  }
  const checks = [...tasks.keys()].filter(name => !['dev', 'preview', 'start'].includes(name))
  const automatic = checks.filter(name => name !== 'build' && name !== 'lint')
  if (!automatic.length && checks.length) automatic.push(checks[0])
  const report = { technologies, manager, dependencies: [...dependencies].sort().slice(0, 200),
    checks, automatic, servers: [...tasks.keys()].filter(name => !checks.includes(name)), static: names.has('index.html') }
  return { tasks, report }
}

export async function projectFile(root: string, path: string) {
  if (!path || path.length > 1024 || path.split('/').some(p => !p || p === '.' || p === '..')) return
  return resolveMention(root, path, true).catch(() => undefined)
}

export class ValidationCycle {
  private pending = false
  private attempts = 0
  private stopped = false
  changed() { this.pending = true }
  checked() { this.pending = false }
  stop() { this.stopped = true }
  get due() { return this.pending && !this.stopped && this.attempts < 3 }
  start() {
    this.pending = false
    this.attempts++
  }
  get exhausted() { return this.attempts >= 3 }
}
