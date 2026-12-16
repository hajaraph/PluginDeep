function formatSelection(document, selection, name) {
  const text = document.getText(selection)
  const first = selection.start.line + 1
  const last = selection.end.line + Number(selection.end.character > 0)
  const fence = '`'.repeat(Math.max(3, ...(text.match(/`{3,}/g) || []).map(run => run.length + 1)))
  return [name + ':' + first + (last > first ? '-' + last : ''), fence + document.languageId, text, fence].join('\n')
}

module.exports = { formatSelection }
