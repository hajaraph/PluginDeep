const { randomBytes } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { extname, join } = require('node:path')
const { parsePatch, diffWordsWithSpace } = require('diff')
const { escapeHtml: esc, highlight } = require('./markdown')

const stats = (plus, minus) => '<span class="stats"><b>+' + plus + '</b><b>−' + minus + '</b></span>'

function renderHunks(hunks, language, t) {
  const paint = text => highlight(text, language) || esc(text)
  let html = '', end = 0, plus = 0, minus = 0
  for (const hunk of hunks) {
    let left = hunk.oldStart, right = hunk.newStart
    const gap = left - end - 1
    if (gap > 0) {
      const label = t(gap === 1 ? '1 ligne inchangée' : '{n} lignes inchangées').replace('{n}', gap)
      html += '<div class="gap">' + label + '</div>'
    }
    html += '<div class="hunk">'
    const removed = [], added = []
    function flush() {
      if (!removed.length && !added.length) return
      html += '<div class="edit">'
      for (let i = 0; i < Math.max(removed.length, added.length); i++) {
        const old = removed[i], next = added[i]
        const words = old && next && old.text.length + next.text.length < 1200 &&
          diffWordsWithSpace(old.text, next.text, { maxEditLength: 100 })
        function cell(line, deleted) {
          if (!line) return '<div class="empty"></div>'
          const code = words ? words.map(part => {
            if (deleted ? part.added : part.removed) return ''
            const text = paint(part.value)
            return part.added || part.removed ? '<mark>' + text + '</mark>' : text
          }).join('') : paint(line.text)
          return '<div class="' + (deleted ? 'del' : 'add') + '"><i>' + line.number + '</i><em>' +
            (deleted ? '−' : '+') + '</em><code>' + code + '</code></div>'
        }
        html += cell(old, true) + cell(next, false)
      }
      html += '</div>'
      removed.length = added.length = 0
    }
    for (const raw of hunk.lines) {
      const sign = raw[0]
      if (sign === '\\') continue
      const text = raw.slice(1).replace(/\r$/, '')
      if (sign === '-') {
        minus++
        removed.push({ number: left++, text })
      } else if (sign === '+') {
        plus++
        added.push({ number: right++, text })
      } else {
        flush()
        const code = '<code>' + paint(text) + '</code>'
        html += '<div class="context"><i>' + left++ + '</i><em></em>' + code +
          '<i>' + right++ + '</i><em></em>' + code + '</div>'
      }
    }
    flush()
    html += '</div>'
    end = left - 1
  }
  return { html, plus, minus }
}

function reviewHtml(content, files, locale, t) {
  // shortcut: keep the native text viewer for very large or non-unified patches.
  if (content.length > 600000 || content.split('\n').length > 3500) return
  let patches
  try { patches = parsePatch(content) } catch { return }
  if (!patches.length) return
  const groups = files.map(() => [])
  for (const patch of patches) {
    if (!patch.hunks.length) return
    const name = patch.newFileName === '/dev/null' ? patch.oldFileName : patch.newFileName
    const path = name?.replaceAll('\\', '/').replace(/^[ab]\//, '')
    const index = path ? files.findIndex(file => file.path.toLowerCase() === path.toLowerCase()) : files.length === 1 ? 0 : -1
    if (index < 0) return
    groups[index].push(...patch.hunks)
  }

  let nav = '', main = '', plus = 0, minus = 0
  files.forEach(({ path }, i) => {
    const ext = extname(path).slice(1).toLowerCase()
    const language = ({ __proto__: null, mjs: 'js', cjs: 'js', jsx: 'js', tsx: 'ts' })[ext] || ext
    const { html, plus: adds, minus: dels } = renderHunks(groups[i], language, t)
    plus += adds
    minus += dels
    const counts = html ? stats(adds, dels) : ''
    const badge = ({ __proto__: null, js: 'JS', ts: 'TS', css: '#', html: '&lt;&gt;', json: '{}', md: 'M↓' })[language] || '≡'
    const type = '<span class="type" data-ext="' + esc(language) + '">' + badge + '</span>'
    const name = '<span class="name" title="' + esc(path) + '">' + esc(path) + '</span>'
    nav += '<button data-file="' + i + '">' + type + name + counts + '</button>'
    main += '<details open><summary>' + type + name + counts + '</summary>'
    if (html) {
      main += '<div class="labels"><span>' + t('Avant') + '</span><span>' + t('Après') + '</span></div>' + html
    } else main += '<p>' + t('Aperçu indisponible pour ce fichier.') + '</p>'
    main += '</details>'
  })
  const nonce = randomBytes(18).toString('base64')
  const asset = name => readFileSync(join(__dirname, 'media', 'review.' + name), 'utf8')
  const count = t(files.length === 1 ? '1 fichier modifié' : '{n} fichiers modifiés').replace('{n}', files.length)
  const button = (id, label, d, text = '') => '<button id="' + id + '" title="' + t(label) + '" aria-label="' + t(label) +
    '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + d + '"/></svg>' + (text ? '<span>' + t(text) + '</span>' : '') + '</button>'
  return '<!doctype html><html lang="' + locale + '"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'nonce-' + nonce +
    '\'; script-src \'nonce-' + nonce + '\'; base-uri \'none\'; form-action \'none\'">' +
    '<title>PluginDeep · ' + t('Modifications') + '</title><style nonce="' + nonce + '">' + asset('css') + '</style></head><body>' +
    '<header>' + button('list', 'Liste des fichiers', 'M3 4h18v16H3zM9 4v16') +
    '<strong>' + count + '</strong>' + stats(plus, minus) +
    '<div class="layout">' + button('split', 'Côte à côte', 'M3 4h18v16H3zM12 4v16M6 9h3m6 6h3', 'Côte à côte') +
    button('inline', 'En ligne', 'M3 4h18v16H3zM3 12h18M7 8h4m-4 8h8', 'En ligne') + '</div>' +
    '<div class="arrows">' + button('prev', 'Bloc précédent', 'm6 15 6-6 6 6') + button('next', 'Bloc suivant', 'm6 9 6 6 6-6') + '</div>' +
    button('fold', 'Replier tout', 'm6 3 6 6 6-6m-12 18 6-6 6 6') + button('unfold', 'Déplier tout', 'm6 9 6-6 6 6m-12 6 6 6 6-6') +
    '</header><nav aria-label="' + t('Liste des fichiers') + '">' + nav + '</nav><main tabindex="0">' + main +
    '</main><script nonce="' + nonce + '">' + asset('js') + '</script></body></html>'
}

module.exports = { reviewHtml }
