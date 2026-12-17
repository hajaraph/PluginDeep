import { extname } from 'node:path'
import type { StructuredPatchHunk } from 'diff'
import type { FileReview } from '../agent/review.ts'

interface Options {
  style: string
  script: string
  nonce: string
  csp: string
  locale: string
  t(text: string): string
  selected?: number
}

const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;')

function stats(files: FileReview[]) {
  if (files.some(file => file.additions === undefined || file.deletions === undefined)) return ''
  const added = files.reduce((sum, file) => sum + file.additions!, 0)
  const removed = files.reduce((sum, file) => sum + file.deletions!, 0)
  return '<span class="stats"><b>+' + added + '</b><b>−' + removed + '</b></span>'
}

function hunkHtml(hunk: StructuredPatchHunk) {
  let left = hunk.oldStart
  let right = hunk.newStart
  const removed: string[] = []
  const added: string[] = []
  const html: string[] = []
  const cell = (number: number, mark: string, value: string) =>
    '<i>' + number + '</i><em>' + mark + '</em><code>' + escape(value) + '</code>'
  function flush() {
    if (!removed.length && !added.length) return
    html.push('<div class="edit">')
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      html.push(removed[i] ?? '<div class="empty"></div>', added[i] ?? '<div class="empty"></div>')
    }
    html.push('</div>')
    removed.length = added.length = 0
  }
  for (const line of hunk.lines) {
    const value = line.slice(1).replace(/\r$/, '')
    if (line[0] === '-') removed.push('<div class="del">' + cell(left++, '−', value) + '</div>')
    else if (line[0] === '+') added.push('<div class="add">' + cell(right++, '+', value) + '</div>')
    else if (line[0] === ' ') {
      flush()
      html.push('<div class="context">' + cell(left++, '', value) + cell(right++, '', value) + '</div>')
    }
  }
  flush()
  return '<div class="hunk">' + html.join('') + '</div>'
}

export function reviewHtml(files: FileReview[], { style, script, nonce, csp, locale, t, selected }: Options) {
  const label = (file: FileReview) => {
    const ext = escape(extname(file.path).slice(1).toLowerCase())
    const type = file.status === 'added' ? '+' : file.status === 'removed' ? '−' : '±'
    return '<span class="type" data-ext="' + ext + '">' + type + '</span>' +
      '<span class="name">' + (file.virtual ? 'Sandbox · ' : '') + escape(file.path) + '</span>' + stats([file])
  }
  const nav = files.map((file, index) => '<button data-file="' + index + '">' + label(file) + '</button>').join('')
  const sections = files.map(file => {
    const header = '<details open><summary>' + label(file) + '</summary>'
    const hunks = file.hunks ?? []
    const lines = hunks.reduce((n, hunk) => n + hunk.lines.length, 0)
    const chars = hunks.reduce((n, hunk) => hunk.lines.reduce((size, line) => size + line.length, n), 0)
    if (lines > 3500 || chars > 600000) {
      const plain = hunks.map(hunk =>
        '@@ -' + hunk.oldStart + ',' + hunk.oldLines + ' +' + hunk.newStart + ',' + hunk.newLines + ' @@\n' +
        hunk.lines.join('\n')).join('\n')
      return header + '<pre class="hunk">' + escape(plain) + '</pre></details>'
    }
    let end = 0
    const blocks = hunks.map(hunk => {
      const skip = hunk.oldStart - end - 1
      end = hunk.oldStart + hunk.oldLines - 1
      const gap = skip > 0 ? '<div class="gap">' +
        t(skip === 1 ? '1 ligne inchangée' : '{n} lignes inchangées').replace('{n}', String(skip)) + '</div>' : ''
      return gap + hunkHtml(hunk)
    })
    const content = blocks.length
      ? '<div class="labels"><span>' + t('Avant') + '</span><span>' + t('Après') + '</span></div>' + blocks.join('')
      : '<p>' + t(file.hunks ? 'Fichier vide' : 'Aperçu indisponible pour ce fichier.') + '</p>'
    return header + content + '</details>'
  }).join('')
  const button = (id: string, title: string, path: string, text = false) =>
    '<button id="' + id + '" title="' + t(title) + '" aria-label="' + t(title) + '">' +
    '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + path + '"/></svg>' +
    (text ? '<span>' + t(title) + '</span>' : '') + '</button>'
  return `<!doctype html><html lang="${locale}"><head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${csp}; script-src 'nonce-${nonce}'; base-uri 'none'">
    <link rel="stylesheet" href="${escape(style)}"></head><body>
    <header>${button('list', 'Liste des fichiers', 'M4 5h16M4 12h16M4 19h16')}
      <strong>${t('Modifications')}</strong>${stats(files)}
      <div class="layout">
        ${button('split', 'Côte à côte', 'M3 4h18v16H3zM12 4v16', true)}
        ${button('inline', 'Vue unifiée', 'M3 4h18v16H3zM3 12h18', true)}
      </div>
      <div class="arrows">
        ${button('prev', 'Bloc précédent', 'M5 15l7-7 7 7')}
        ${button('next', 'Bloc suivant', 'M5 9l7 7 7-7')}
      </div>
      ${button('fold', 'Replier tout', 'M5 3l7 6 7-6M5 21l7-6 7 6')}
      ${button('unfold', 'Déplier tout', 'M5 9l7-6 7 6M5 15l7 6 7-6')}
    </header>
    <nav aria-label="${t('Liste des fichiers')}">${nav}</nav>
    <main data-selected="${selected ?? 0}">${sections}</main>
    <script nonce="${nonce}" src="${escape(script)}"></script></body></html>`
}
