'use strict'

const esbuild = require('esbuild')
const { mkdirSync } = require('node:fs')
const { join, resolve } = require('node:path')

const root = resolve(__dirname, '..')

async function build() {
  mkdirSync(join(root, 'dist'), { recursive: true })
  await esbuild.build({
    entryPoints: [join(root, 'src', 'extension.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node18',
    external: ['vscode'],
    outfile: join(root, 'dist', 'extension.js'),
    minify: true,
    legalComments: 'none'
  })
}

module.exports = build

if (require.main === module) {
  build().catch(error => {
    console.error(error)
    process.exitCode = 1
  })
}
