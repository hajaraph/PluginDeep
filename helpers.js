function localOrigin(value) {
  const match = /^(?:http:\/\/(localhost|127\.0\.0\.1):)?([1-9]\d{0,4})\/?$/.exec(value.trim())
  if (!match || Number(match[2]) > 65535) return
  return 'http://' + (match[1] || '127.0.0.1') + ':' + match[2]
}

function formatSelection(document, selection, name) {
  const text = document.getText(selection)
  const first = selection.start.line + 1
  const last = selection.end.line + Number(selection.end.character > 0)
  const fence = '`'.repeat(Math.max(3, ...(text.match(/`{3,}/g) || []).map(run => run.length + 1)))
  return [name + ':' + first + (last > first ? '-' + last : ''), fence + document.languageId, text, fence].join('\n')
}

module.exports = { localOrigin, formatSelection }
