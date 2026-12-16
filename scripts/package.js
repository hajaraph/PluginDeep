'use strict'

const { spawnSync } = require('node:child_process')
const { mkdirSync, readFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const root = resolve(__dirname, '..')
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const npmCli = process.env.npm_execpath

if (!/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(manifest.version)) {
  throw new Error('La version de package.json doit suivre le format semver.')
}

mkdirSync(join(root, 'dist'), { recursive: true })
if (!npmCli) {
  throw new Error('Exécutez l’empaquetage avec « npm run package ».')
}

async function packageExtension() {
  await require('./build')()
  const args = [
    npmCli, 'exec', '--yes', '--package=@vscode/vsce@3', '--',
    'vsce', 'package', '--out', 'dist/plugin-deep-' + manifest.version + '.vsix'
  ]
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
}

packageExtension().catch(error => {
  console.error(error)
  process.exitCode = 1
})
