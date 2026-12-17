'use strict'

const esbuild = require('esbuild')
const { mkdirSync, copyFileSync } = require('node:fs')
const { join, resolve } = require('node:path')

const root = resolve(__dirname, '..')

async function build() {
  mkdirSync(join(root, 'dist'), { recursive: true })
  copyFileSync(join(root, 'src/validation/browser.py'), join(root, 'dist/browser.py'))
  await esbuild.build({
    entryPoints: [join(root, 'src/webview/draft.ts')],
    bundle: true, platform: 'browser', format: 'iife', globalName: 'PluginDeepDraft', target: 'chrome114',
    outfile: join(root, 'dist/webview/draft.js'), minify: true, legalComments: 'eof'
  })
  await esbuild.build({
    entryPoints: [join(root, 'src/validation/shell-worker.mjs')],
    bundle: true, platform: 'node', format: 'esm', target: 'node18',
    outfile: join(root, 'dist/shell-worker.mjs'), minify: true
  })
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
