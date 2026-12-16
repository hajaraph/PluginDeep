import type { Selection, TextDocument } from 'vscode'

function formatSelection(document: TextDocument, selection: Selection, name: string): string {
  const text = document.getText(selection)
  const first = selection.start.line + 1
  const last = selection.end.line + Number(selection.end.character > 0)
  const fence = '`'.repeat(Math.max(3, ...(text.match(/`{3,}/g) || []).map((run: string) => run.length + 1)))
  return [name + ':' + first + (last > first ? '-' + last : ''), fence + document.languageId, text, fence].join('\n')
}

export { formatSelection }
