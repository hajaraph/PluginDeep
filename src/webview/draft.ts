import { EditorState, StateEffect, StateField, type Range } from '@codemirror/state'
import { Decoration, EditorView, WidgetType, keymap, type DecorationSet } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, insertNewline } from '@codemirror/commands'
import { GFM, parser } from '@lezer/markdown'

const markdown = parser.configure(GFM)
const mention = StateEffect.define<Range<Decoration>>()

class Token extends WidgetType {
  constructor(readonly element: HTMLElement) { super() }
  toDOM() { return this.element }
}

class SymbolWidget extends WidgetType {
  constructor(readonly kind: string) { super() }
  eq(widget: SymbolWidget) { return this.kind === widget.kind }
  toDOM() {
    const span = document.createElement('span')
    span.className = 'md-' + this.kind
    span.setAttribute('aria-hidden', 'true')
    return span
  }
}

const styles = new Map([
  ['StrongEmphasis', 'bold'], ['Emphasis', 'italic'], ['Strikethrough', 'strike'],
  ['InlineCode', 'code'], ['CodeText', 'code'], ['CodeInfo', 'language'],
  ['Blockquote', 'quote'], ['TableHeader', 'bold'], ['Autolink', 'link']
])

// Les décorations ne changent jamais le texte envoyé. Le curseur franchit les
// délimiteurs masqués et les mentions en un seul déplacement.
export function formatDraft(text: string, mentions: DecorationSet = Decoration.none) {
  const marks: Range<Decoration>[] = []
  const hidden: Range<Decoration>[] = []
  function style(from: number, to: number, kind: string, title?: string) {
    if (to > from) marks.push(Decoration.mark({ class: 'md-' + kind, attributes: title ? { title } : undefined }).range(from, to))
  }
  function replace(from: number, to: number, kind?: string) {
    if (to > from) hidden.push(Decoration.replace({ widget: kind ? new SymbolWidget(kind) : undefined }).range(from, to))
  }

  markdown.parse(text).iterate({
    enter(ref) {
      const { name, from, to } = ref
      const kind = styles.get(name)
      if (kind) return style(from, to, kind)
      if (/^(?:ATX|Setext)Heading[1-6]$/.test(name)) return style(from, to, 'h' + name.at(-1))
      switch (name) {
        case 'HeaderMark':
          replace(from, to + (text[to] === ' ' ? 1 : 0))
          break
        case 'EmphasisMark': case 'StrikethroughMark': case 'CodeMark':
          replace(from, to)
          break
        case 'Escape':
          replace(from, from + 1)
          break
        case 'ListMark':
          if (ref.node.nextSibling?.name === 'Task') replace(from, to + (text[to] === ' ' ? 1 : 0))
          else if (to - from === 1) replace(from, to, 'bullet')
          break
        case 'QuoteMark':
          replace(from, to, 'bar')
          break
        case 'TaskMarker':
          replace(from, to, text[from + 1] === ' ' ? 'box' : 'checked')
          break
        case 'HorizontalRule':
          replace(from, to, 'rule')
          break
        case 'TableDelimiter':
          replace(from, to, to - from === 1 ? 'column' : 'rule')
          break
        case 'LinkMark':
          if (ref.node.parent?.name === 'Autolink') replace(from, to)
          break
        case 'Link': case 'Image': {
          const node = ref.node
          const url = node.getChild('URL')
          const end = node.getChildren('LinkMark')[1]?.from
          const start = node.firstChild?.to
          if (!url || start === undefined || end === undefined || end <= start) break
          replace(from, start)
          style(start, end, 'link', text.slice(url.from, url.to))
          replace(end, to)
          break
        }
      }
    }
  })
  mentions.between(0, text.length, (from, to, value) => { hidden.push(value.range(from, to)) })
  return { mentions, atomic: Decoration.set(hidden, true), visible: Decoration.set([...marks, ...hidden], true) }
}

const formatting = StateField.define<ReturnType<typeof formatDraft>>({
  create: state => formatDraft(state.doc.toString()),
  update(previous, tr) {
    if (!tr.docChanged) return previous
    let mentions = previous.mentions.map(tr.changes)
    for (const effect of tr.effects) {
      if (effect.is(mention)) mentions = mentions.update({ add: [effect.value] })
    }
    return formatDraft(tr.newDoc.toString(), mentions)
  },
  provide: field => [
    EditorView.decorations.from(field, data => data.visible),
    EditorView.atomicRanges.of(view => view.state.field(field).atomic)
  ]
})

interface DraftEvents {
  changed(): void
  enter(event: KeyboardEvent): boolean
}

export function createDraft(parent: HTMLElement, events: DraftEvents) {
  const extensions = [
    EditorView.cspNonce.of((document.currentScript as HTMLScriptElement)?.nonce ?? ''),
    EditorView.lineWrapping, formatting, history(),
    EditorView.contentAttributes.of({
      id: 'prompt', 'aria-label': 'Message', 'aria-multiline': 'true', 'aria-controls': 'choices',
      'aria-autocomplete': 'list', 'aria-placeholder': '@ fichiers, / skills et commandes…', spellcheck: 'true'
    }),
    EditorView.domEventHandlers({
      keydown(event, view) {
        if (event.defaultPrevented || event.isComposing || view.composing || event.key !== 'Enter') return false
        return events.enter(event) || insertNewline(view)
      }
    }),
    keymap.of([...historyKeymap, ...defaultKeymap]),
    EditorView.updateListener.of(update => {
      if (!update.docChanged) return
      parent.classList.toggle('empty', !update.state.doc.length)
      if (update.transactions.some(tr => tr.isUserEvent('input') || tr.isUserEvent('delete') ||
        tr.isUserEvent('undo') || tr.isUserEvent('redo'))) events.changed()
    })
  ]
  const view = new EditorView({ parent, extensions })
  parent.classList.add('empty')
  return {
    input: view.contentDOM,
    get text() { return view.state.doc.toString() },
    get selection() { return view.state.selection.main },
    get before() { return view.state.sliceDoc(0, view.state.selection.main.from) },
    clear() {
      // Un envoi termine aussi l'historique Annuler du brouillon.
      view.setState(EditorState.create({ extensions }))
      parent.classList.add('empty')
    },
    insert(text: string, range = view.state.selection.main, token?: HTMLElement) {
      const value = token?.dataset.value ?? ''
      const from = range.from
      const effect = token && value ? mention.of(Decoration.replace({ widget: new Token(token) }).range(from, from + value.length)) : []
      view.dispatch({
        changes: { from, to: range.to, insert: value + text }, effects: effect,
        selection: { anchor: from + value.length + text.length }, scrollIntoView: true
      })
    }
  }
}
