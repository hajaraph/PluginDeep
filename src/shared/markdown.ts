import MarkdownIt = require('markdown-it')

const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true }).disable('image')
type MarkdownToken = ReturnType<typeof markdown.parse>[number]
// Les noms de fichier comme « app.js » ne sont pas des adresses web.
markdown.linkify.set({ fuzzyLink: false, fuzzyEmail: false }).add('ftp:', null).add('//', null)
const safeLink = markdown.validateLink
markdown.validateLink = (href: string) => safeLink(href) && !href.startsWith('//') &&
  (!/^[a-z][a-z\d+.-]*:/i.test(href) || /^(?:https?:\/\/|mailto:|t3-context:\/\/v1\/)/i.test(href))

interface Highlighter {
  registerLanguage(name: string, definition: unknown): void
  getLanguage(name: string): unknown
  highlight(code: string, options: { language: string; ignoreIllegals: boolean }): { value: string }
}

let highlighter: Highlighter | undefined
function highlight(code: string, language: string): string {
  if (!language || code.length > 50000 || /^(?:text|txt|plaintext|plain)$/i.test(language)) return ''
  if (!highlighter) {
    highlighter = require('highlight.js/lib/common') as Highlighter
    highlighter.registerLanguage('powershell', require('highlight.js/lib/languages/powershell'))
  }
  if (!highlighter.getLanguage(language)) return ''
  return highlighter.highlight(code, { language, ignoreIllegals: true }).value
}

function markdownFileLink(href: string): { path: string; line?: number } | undefined {
  const [target, fragment] = href.split('#')
  let path
  try { path = decodeURIComponent(target).replace(/^\.\//, '') } catch { return }
  if (!path || path.length > 2048 || /^\/|[:\\?\x00-\x1f]|(?:^|\/)\.\.?(?:\/|$)/.test(path)) return
  const line = fragment?.match(/^L([1-9]\d{0,6})(?:-L?\d+)?$/i)
  return { path, ...(line ? { line: Number(line[1]) } : {}) }
}

function renderMarkdown(text: string, blocks: Map<string, string[]>, id: string, streaming: boolean): string {
  const env = {}
  const tokens = markdown.parse(text, env) as MarkdownToken[]
  const snippets = []
  for (const [i, token] of tokens.entries()) {
    if (token.type === 'fence' || token.type === 'code_block') {
      snippets.push(token.content.replace(/\n$/, ''))
    } else if (token.type === 'th_open' || token.type === 'td_open') {
      // La CSP de la webview interdit les styles en ligne produits par markdown-it.
      const style = token.attrGet('style')
      const align = typeof style === 'string' ? style.match(/^text-align:(left|center|right)$/) : null
      if (align) token.attrs = [['data-align', align[1]]]
    } else if (token.type === 'inline' && tokens[i - 1]?.type === 'paragraph_open') {
      const parent = tokens[i - 2]
      const children = token.children
      if (!children) continue
      const first = children[0]
      if (first?.type !== 'text') continue
      if (parent?.type === 'list_item_open') {
        const task = token.content.match(/^\[([ xX])\][ \t]+/)
        if (!task) continue
        parent.attrSet('data-task', task[1] === ' ' ? 'open' : 'done')
        first.content = first.content.slice(task[0].length)
      } else if (parent?.type === 'blockquote_open') {
        const alert = token.content.match(/^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*(?:\n|$)/i)
        if (!alert) continue
        parent.attrSet('data-alert', alert[1].toLowerCase())
        children.shift()
        if (['softbreak', 'hardbreak'].includes(children[0]?.type)) children.shift()
      }
    }
  }
  if (snippets.length) blocks.set(id, snippets)
  else blocks.delete(id)
  const options = streaming ? markdown.options : { ...markdown.options, highlight }
  return markdown.renderer.render(tokens, options, env)
}

export { renderMarkdown, markdownFileLink, highlight }
