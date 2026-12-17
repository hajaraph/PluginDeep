const vscode = acquireVsCodeApi()
const $ = selector => document.querySelector(selector)
const input = $('#prompt')
const preview = $('#image img')
let reader
const main = $('main')
const activity = $('#activity')
const toggle = $('#activity-toggle')
const steps = $('#steps')
const rows = new Map()
const runs = new Map()
const recaps = new Map()
const modes = {
  'approval-required': ['Demander', 'Demander une approbation', 'Confirmer les commandes, les modifications et les accès réseau.'],
  auto: ['Auto', 'Auto', 'Autoriser la sandbox et les modifications. Confirmer les commandes locales, les recherches web et les appels MCP.'],
  'full-access': ['Accès complet', 'Accès complet', 'Autoriser les commandes, les modifications et le réseau sans confirmation.']
}
const post = (type, text) => vscode.postMessage({ type, text })
let state = {}, connection = 'connecting', attachment, issue, account, directUser, explanation = false
const durations = new Map()
let translations = {}
const t = text => Object.hasOwn(translations, text) ? translations[text] : text
const effortLabel = label => document.documentElement.lang !== 'fr' ? label :
  ({ Off: 'Désactivé', Low: 'Faible', Medium: 'Moyen', High: 'Élevé', 'Extra High': 'Très élevé', Default: 'Par défaut' })[label] || label

function localize({ locale, translations: copy }) {
  document.documentElement.lang = locale
  translations = copy
  for (const el of document.querySelectorAll('body *')) {
    for (const name of ['title', 'placeholder', 'aria-placeholder', 'aria-label']) {
      if (el.hasAttribute(name)) el.setAttribute(name, t(el.getAttribute(name)))
    }
    if (!el.matches('#welcome button, h1, #earlier, #edit-queued span, #tool-state span, #sandbox-lock, .approval-actions button, .context-heading strong')) continue
    for (const node of el.childNodes) {
      if (node.nodeType === Node.TEXT_NODE && node.data.trim()) node.data = t(node.data.trim())
    }
  }
  update()
}

function notice(text, label, action) {
  $('#notice').hidden = !text
  $('#notice span').textContent = t(text) || ''
  $('#action').hidden = !label
  $('#action').textContent = t(label) || ''
  $('#action').onclick = () => {
    if (action === 'resume') {
      if (!input.textContent) input.textContent = lastPrompt
      input.focus()
      return update()
    }
    if (action !== 'dismiss') return post(action)
    issue = ''
    update()
  }
}

function duration(ms) {
  const seconds = Math.max(1, Math.round(ms / 1000))
  return [Math.floor(seconds / 3600) + 'h', Math.floor(seconds / 60) % 60 + 'm', seconds % 60 + 's']
    .filter(part => !part.startsWith('0')).join(' ')
}

function updateClock() {
  if (!state.running || activity.dataset.run === String(state.runId)) return
  activity.dataset.run = state.runId
  toggle.setAttribute('aria-expanded', 'false')
}

const queueMenu = $('#queue-menu')
let queueing = vscode.getState()?.queueing !== false
let queueingTouched = vscode.getState()?.queueing !== undefined
let canSend = {}
let queueButton, queueKey

function queueToggleLabel() {
  return t(queueing ? 'Désactiver la mise en file' : 'Activer la mise en file')
}

function toggleQueueing() {
  queueing = !queueing
  queueingTouched = true
  vscode.setState({ ...vscode.getState(), queueing })
  queueMenu.hidePopover()
  update()
  input.focus()
}

$('#toggle-queue').onclick = toggleQueueing
queueMenu.ontoggle = () => queueButton?.setAttribute('aria-expanded', String(queueMenu.matches(':popover-open')))

function renderQueue() {
  const key = JSON.stringify([state.queue, state.sending, state.ready, state.runId, state.phase, connection])
  if (key === queueKey) return
  queueKey = key
  queueMenu.hidePopover()
  const box = $('#queued-messages')
  box.replaceChildren()
  $('#outbox').hidden = !state.queue?.length
  for (const [index, item] of (state.queue || []).entries()) {
    const row = document.createElement('div')
    row.className = 'queue-row'
    const text = document.createElement('span')
    const access = item.local && modes[item.runtimeMode]
    text.textContent = item.label || t('En file d’attente')
    text.title = [text.textContent, access && t(access[0]), item.local && t('En attente dans ce panneau jusqu’au changement d’accès.')].filter(Boolean).join('\n')
    row.append(stepIcon('clock'), text)
    const act = action => vscode.postMessage({ type: 'queueAction', action, id: item.id, target: state.runId })
    const action = (type, title, label) => {
      const button = document.createElement('button')
      button.dataset.action = type
      button.append(stepIcon(type))
      if (label) button.append(t(label))
      button.title = t(title)
      button.setAttribute('aria-label', button.title + ' · ' + text.textContent)
      button.disabled = state.sending || !state.ready || connection !== 'online'
      button.onclick = () => act(type)
      row.append(button)
      return button
    }
    if (state.running && state.phase !== 'queued' && state.runId !== item.id) action('steer', 'Guider la tâche en cours avec ses réglages actuels', 'Guider')
    else if (!state.running && !index && (item.local || item.held)) action('release', 'Reprendre la file', 'Envoyer')
    action('cancel', 'Retirer de la file')
    const more = action('options', 'Options du message')
    more.popoverTargetElement = queueMenu
    more.onclick = () => {
      queueButton = more
      const rect = more.getBoundingClientRect()
      queueMenu.style.right = Math.max(6, window.innerWidth - rect.right) + 'px'
      queueMenu.style.top = Math.min(rect.bottom + 4, window.innerHeight - 84) + 'px'
      $('#toggle-queue span').textContent = queueToggleLabel()
      $('#edit-queued').disabled = !item.editable
      $('#edit-queued').onclick = () => {
        queueMenu.hidePopover()
        if (draftText() || attachment || reader || preview.hasAttribute('src')) {
          input.focus()
          return notice('Envoyez ou effacez le brouillon avant de modifier un message en attente.', 'Fermer', 'dismiss')
        }
        act('edit')
      }
    }
    box.append(row)
  }
}

function renderTheos(reading) {
  const meter = $('#theos')
  meter.hidden = connection !== 'online' || !state.direct
  const balance = meter.firstElementChild
  const change = meter.lastElementChild
  if (meter.hidden || !Number.isFinite(reading?.balance)) {
    balance.textContent = meter.hidden ? '' : '— Theos'
    change.textContent = ''
    meter.title = t('Solde Theos indisponible.')
    meter.setAttribute('aria-label', meter.title)
    return
  }
  const locale = document.documentElement.lang
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 })
  const delta = reading.stale ? undefined : reading.change
  const amount = format.format(reading.balance) + ' Theos'
  const variation = Number.isFinite(delta) ? (delta > 0 ? '+' : '') + format.format(delta) : ''
  const time = new Date(reading.checkedAt).toLocaleTimeString(locale)
  meter.title = [
    t('Solde relevé à {time}').replace('{time}', time),
    reading.stale && t('Actualisation impossible. Dernier solde connu.'),
    variation && t('Variation depuis le relevé précédent') + ' · ' + variation + ' Theos'
  ].filter(Boolean).join('\n')
  meter.setAttribute('aria-label', amount + ' · ' + meter.title)
  meter.classList.toggle('stale', Boolean(reading.stale))
  meter.dataset.change = delta < 0 ? 'down' : delta > 0 ? 'up' : ''
  balance.textContent = amount
  change.textContent = delta ? variation : ''
}

function updateActivity() {
  if (activity.inert) return
  activity.hidden = !state.running
  const run = runs.get(state.runId)
  toggle.disabled = !run?.steps.size
  const compact = state.compacting
  activity.classList.toggle('compacting', Boolean(compact))
  $('#working').textContent = compact ? t('Compaction du contexte…') : state.approval ? t('Approbation requise') :
    state.compactRequested ? t('Compaction en attente') :
    [t('En cours'), effortLabel(state.activeEffort)].filter(Boolean).join(' · ')
  $('#step-count').textContent = compact ? compact.current + ' / ' + compact.total : run?.stepCount || ''
  const phase = { queued: t('En file d’attente'), preparing: t('Préparation'), starting: t('Démarrage'), waiting: t('En attente') }
  const last = $('#messages').lastElementChild
  const streaming = last?.dataset.run === state.runId && last?.getAttribute('aria-busy') === 'true'
  const current = run?.list.lastElementChild?.step
  const thinking = current?.type === 'reasoning' && current.status === 'running'
  const executing = Boolean(run?.activeTools.size)
  const tracking = state.running && !state.pending && !compact
  const tools = $('#tool-state')
  tools.firstElementChild.setAttribute('aria-current', String(Boolean(tracking && executing)))
  tools.querySelector('.think').hidden = !thinking
  tools.querySelector('.think').setAttribute('aria-current', String(Boolean(tracking && thinking)))
  tools.lastElementChild.setAttribute('aria-current', String(Boolean(tracking && !thinking && !executing && !streaming)))
  const status = compact ? t('Résumé du contexte') + ' · ' + compact.current + ' / ' + compact.total :
    state.pending ? t(state.approval ? 'Approbation requise' : 'Votre réponse est attendue') :
    thinking ? t('Réflexion en cours') : executing ? t('Exécution en cours') : streaming ? t('Réponse en cours') :
      phase[state.phase] || t('En attente de ') + (state.activeModel || 'DeepAI')
  const line = $('#phase')
  const responding = Boolean(streaming && !state.pending && !compact && !thinking && !executing)
  if (responding !== line.classList.contains('responding') || line.getAttribute('aria-label') !== status) {
    line.classList.toggle('responding', responding)
    line.setAttribute('aria-label', status)
    if (responding) {
      line.replaceChildren(...Array.from({ length: 5 }, () => document.createElement('i')))
    } else line.textContent = status
  }
}

function update() {
  const online = connection === 'online'
  if (!queueingTouched && state.followUpBehavior) queueing = state.followUpBehavior !== 'steer'
  const directButton = $('#deepaiDirect')
  directButton.classList.toggle('ready', Boolean(directUser))
  directButton.title = directUser ? t('DeepAI direct') + ' · ' + directUser
    : t('Se connecter directement à DeepAI')
  directButton.setAttribute('aria-label', directButton.title)
  directButton.disabled = Boolean(state.sending)
  document.body.classList.toggle('pending', Boolean(state.pending))
  renderApproval(state.approval)
  const busy = state.running || state.sending
  updateActivity()
  $('#image').hidden = !preview.hasAttribute('src')
  $('#image').disabled = Boolean(state.sending)
  $('#image').title = [t('Retirer l’image'), state.imageHint].filter(Boolean).join('\n')
  const locked = !online || !state.ready || state.sending
  const empty = Boolean(reader) || (!input.textContent.trim() && !attachment?.text && $('#image').hidden)
  const paused = Boolean(state.taskPaused)
  const followUp = state.running && state.runId && !locked && !empty
  canSend = {
    send: !state.running && !locked && !empty && state.model && state.project && !state.unavailable,
    queue: followUp && queueing && state.model && !state.unavailable,
    steer: followUp && state.phase !== 'queued'
  }
  const sendMode = state.running ? 'pause' : paused && empty ? 'resume' : 'send'
  $('#send').disabled = sendMode === 'send' ? !canSend.send
    : !online || !state.ready || !state.pauseTarget || state.sending
  if ($('#send').dataset.mode !== sendMode) {
    $('#send').dataset.mode = sendMode
    $('#send').innerHTML = sendMode === 'pause'
      ? '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none"/></svg>'
      : sendMode === 'resume'
        ? '<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z"/></svg>'
        : '<svg viewBox="0 0 24 24"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>'
    const label = sendMode === 'pause' ? 'Mettre en pause en interrompant la génération'
      : sendMode === 'resume' ? 'Reprendre la tâche dans ce fil'
      : 'Envoyer (Entrée)'
    $('#send').title = t(label)
    $('#send').setAttribute('aria-label', t(label))
  }
  input.setAttribute('aria-keyshortcuts', state.running && queueing ? 'Enter Control+Enter Meta+Enter' : 'Enter')
  $('#project').disabled = !online || state.sending
  $('#model').disabled = $('#thinking').disabled = locked
  $('#mode').disabled = locked || state.running || !state.modes?.length
  $('#more').disabled = !online || state.sending
  $('#thinking').hidden = !state.levels?.length
  $('#thinking').textContent = effortLabel(state.effort) || t('Réflexion')
  $('#thinking').setAttribute('aria-label', t('Niveau de réflexion · ') + (effortLabel(state.effort) || t('Par défaut')))
  input.setAttribute('aria-readonly', String(Boolean(state.sending)))
  $('#file').hidden = !attachment
  $('#file span').textContent = attachment?.name || ''
  $('#project span').textContent = state.project || (online ? t('Choisir un projet') : t('Projet'))
  $('#project').title = state.project || t('Choisir un projet')
  $('#model span').textContent = state.model || (online ? t('Choisir un modèle') : t('Modèle'))
  $('#model').classList.toggle('switching', Boolean(state.switchingModel))
  $('#model').title = [state.provider, state.model, state.switchingModel && t('Changement au prochain appel du modèle')].filter(Boolean).join(' · ') || t('Choisir un modèle')
  $('#model').setAttribute('aria-label', $('#model').title)
  renderContext(state.context)
  const mode = modes[state.mode] || modes['approval-required']
  $('#mode span').textContent = t(mode[0])
  const id = state.mode || 'approval-required'
  if ($('#mode').dataset.mode !== id) {
    $('#mode').dataset.mode = id
    $('#mode svg:first-child')?.remove()
    $('#mode').prepend(stepIcon(id))
  }
  $('#sandbox-lock').hidden = !state.sandboxOnly
  $('#mode').dataset.tip = t('Modifier les autorisations')
  $('#mode').setAttribute('aria-label', $('#mode').dataset.tip + ' · ' + t(mode[1]))
  $('#welcome').hidden = rows.size > 0 || Boolean(busy)
  if (connection === 'offline') notice(issue || 'Panneau déconnecté.', 'Reconnecter', 'reconnect')
  else if (issue) notice(issue, account ? 'Ouvrir DeepAI' : 'Fermer', account ? 'official' : 'dismiss')
  else if (online && !state.project) notice('Choisissez un dossier pour commencer.', 'Choisir', 'project')
  else if (state.submitting && !state.running) notice(state.submitting)
  else if (state.failure) {
    const resume = state.failed && !state.unavailable && lastPrompt && !input.textContent
    notice(state.failure, resume ? 'Reprendre le message' : 'Vérifier dans DeepAI', resume ? 'resume' : 'official')
  }
  else if (state.taskPaused) notice('Tâche en pause. Envoyez une instruction ou cliquez sur ▶ pour reprendre.')
  else if (state.phase === 'interrupted' && lastPrompt && !input.textContent) notice('Tâche interrompue.', 'Reprendre le message', 'resume')
  else if (online && state.needsAccount) notice('Aucun modèle connecté.', 'Se connecter à DeepAI', 'official')
  else notice()
}

function renderApproval(request) {
  const panel = $('#approval')
  const deny = $('#approval-deny')
  const allow = $('#approval-allow')
  if (!request) {
    if (panel.hidden) return
    const focused = panel.contains(document.activeElement)
    panel.hidden = true
    delete panel.dataset.id
    $('#approval-detail').textContent = ''
    deny.onclick = allow.onclick = null
    if (focused) input.focus()
    return
  }
  if (panel.dataset.id === request.id) return
  panel.dataset.id = request.id
  panel.hidden = false
  $('#approval-title').textContent = request.title
  $('#approval-target').textContent = request.target
  $('#approval-detail').textContent = request.detail
  $('#approval-detail').scrollTop = 0
  const target = state.runId
  const decide = accepted => {
    if (panel.dataset.id !== request.id || allow.disabled) return
    deny.disabled = allow.disabled = true
    vscode.postMessage({ type: 'toolApproval', target, id: request.id, allow: accepted })
  }
  deny.disabled = allow.disabled = false
  deny.onclick = () => decide(false)
  allow.onclick = () => decide(true)
}

const contextWrap = $('#context-wrap')
const contextMeter = $('#context-meter')
const contextTip = $('#context-tip')
function showContext() {
  if (contextWrap.hidden) return
  contextTip.hidden = false
  const { left, width } = contextWrap.getBoundingClientRect()
  const tipWidth = contextTip.offsetWidth
  const x = Math.max(10, Math.min(left + (width - tipWidth) / 2, innerWidth - tipWidth - 10))
  contextTip.style.left = Math.round(x - left) + 'px'
}
contextWrap.onmouseenter = contextMeter.onfocus = showContext
contextWrap.onmouseleave = () => { if (!contextMeter.matches(':focus-visible')) contextTip.hidden = true }
contextMeter.onblur = () => { contextTip.hidden = true }
contextMeter.onclick = showContext
window.addEventListener('resize', () => { if (!contextTip.hidden) showContext() })
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !contextTip.hidden) contextTip.hidden = true
})

let contextKey
function renderContext(context) {
  const { used, total, input, output, model, triggerTokens } = context || {}
  const locale = document.documentElement.lang
  const key = [locale, used, total, input, output, model, triggerTokens].join('|')
  if (contextKey === key) return
  contextKey = key
  contextWrap.hidden = ![used, total, input, output].every(Number.isSafeInteger) || used <= 0 || total <= 0
  if (contextWrap.hidden) {
    contextTip.hidden = true
    return
  }
  const ratio = used / total
  const format = n => n.toLocaleString(locale)
  const percent = ratio.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })
  const trigger = $('#context-trigger')
  const mark = contextTip.querySelector('.context-bar span')
  trigger.hidden = mark.hidden = !Number.isSafeInteger(triggerTokens) || triggerTokens <= 0
  if (!trigger.hidden) {
    const threshold = triggerTokens / total
    mark.style.left = Math.min(100, threshold * 100) + '%'
    trigger.textContent = t('Compaction à {n}').replace('{n}', format(triggerTokens)) +
      ' · ' + threshold.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 })
  }
  contextWrap.dataset.level = ratio >= 0.9 ? 'full' : used >= (triggerTokens || total * 0.75) ? 'warn' : 'ok'
  const width = Math.min(100, ratio * 100)
  contextMeter.querySelector('.fill').style.strokeDasharray = width + ' 100'
  contextTip.querySelector('.context-bar i').style.width = width + '%'
  contextMeter.setAttribute('aria-label', t('Contexte utilisé') + ' · ' + percent)
  $('#context-percent').textContent = percent
  $('#context-tokens').textContent = format(used) + ' / ' + format(total) + ' ' + t('jetons')
  $('#context-input').textContent = t('Entrée') + ' ' + format(input)
  $('#context-output').textContent = t('Sortie') + ' ' + format(output)
  $('#context-source').textContent = [t('Dernier appel'), model].filter(Boolean).join(' · ')
}

function inline(element, text) {
  for (const bit of text.split(/(\x60[^\x60\n]+\x60|\*\*[^*\n]+\*\*)/g)) {
    if (bit.startsWith('`') && bit.endsWith('`') && bit.length > 2) {
      const code = document.createElement('code')
      code.textContent = bit.slice(1, -1)
      element.append(code)
    } else if (bit.startsWith('**') && bit.endsWith('**') && bit.length > 4) {
      const strong = document.createElement('strong')
      strong.textContent = bit.slice(2, -2)
      element.append(strong)
    } else element.append(bit)
  }
}

const viewer = $('#viewer')
viewer.onclick = () => viewer.close()
viewer.onclose = () => $('#viewer img').removeAttribute('src')
const thumbnails = new IntersectionObserver(entries => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting || !target.isConnected) continue
    thumbnails.unobserve(target)
    post('previewImage', target.dataset.image)
  }
}, { root: main })

function showThumbnail({ id, dataUrl }) {
  for (const file of main.querySelectorAll('.thumbnail:disabled')) {
    if (file.dataset.image !== id) continue
    const img = new Image()
    img.alt = file.title
    img.onload = () => {
      if (!file.isConnected) return
      const follow = main.scrollHeight - main.clientHeight - main.scrollTop < 56
      file.replaceChildren(img)
      file.disabled = false
      if (follow) main.scrollTop = main.scrollHeight
    }
    file.onclick = () => {
      $('#viewer img').alt = img.alt
      $('#viewer img').src = img.src
      viewer.showModal()
    }
    img.src = dataUrl
  }
}

function mentionToken({ path, absolute, id, name, displayName, trigger = '/', value, line, folder }) {
  const token = document.createElement(id || value ? 'button' : 'span')
  const label = document.createElement('span')
  label.textContent = name ? displayName || name : path.split('/').pop()
  token.className = 'mention'
  token.dataset.ext = name ? '✦' : folder ? '▰' : label.textContent.match(/\.([a-z0-9]{1,2})[a-z0-9]*$/i)?.[1].toUpperCase() || '≡'
  token.title = name ? '/' + name : (absolute || path) + (line ? ':' + line : '')
  token.append(label)
  if (id || value) {
    token.setAttribute('aria-label', t(name ? 'Ouvrir le Skill' : folder ? 'Ouvrir le dossier' : 'Ouvrir le fichier') + ' ' + (name ? label.textContent : value || path))
    token.onclick = () => id ? post('openMention', id) : vscode.postMessage({ type: 'openPath', text: value, folder })
  } else {
    token.contentEditable = 'false'
    token.dataset.value = name ? trigger + name : /\s/.test(path) ? '@"' + path + '"' : '@' + path
  }
  return token
}

function draftText() {
  const copy = input.cloneNode(true)
  for (const token of copy.querySelectorAll('.mention')) {
    token.replaceWith(token.dataset.value)
  }
  return copy.textContent.trim()
}

const languageNames = new Map([
  ['js', 'JavaScript'], ['javascript', 'JavaScript'], ['ts', 'TypeScript'], ['typescript', 'TypeScript'],
  ['py', 'Python'], ['python', 'Python'], ['md', 'Markdown'], ['markdown', 'Markdown'], ['json', 'JSON'],
  ['html', 'HTML'], ['css', 'CSS'], ['sql', 'SQL'], ['sh', 'Shell'], ['bash', 'Bash'], ['yaml', 'YAML'],
  ['ps1', 'PowerShell'], ['powershell', 'PowerShell'], ['cpp', 'C++'], ['csharp', 'C#'], ['diff', 'Diff']
])
const alertNames = { note: 'Remarque', tip: 'Conseil', important: 'Important', warning: 'Avertissement', caution: 'Prudence' }

function decorateBlock(pre, id, index, streaming) {
  const block = $('#code-template').content.firstElementChild.cloneNode(true)
  const code = pre.firstElementChild
  const lang = code.className.match(/\blanguage-([^\s]+)/)?.[1] || 'text'
  const label = /^(text|txt|plain|plaintext)$/i.test(lang) ? t('Texte brut') : languageNames.get(lang.toLowerCase()) || lang
  block.querySelector('strong').textContent = label
  pre.tabIndex = 0
  pre.setAttribute('aria-label', label)
  for (const button of block.querySelectorAll('button')) {
    const type = button.className
    button.disabled = Boolean(streaming || !code.textContent.trim())
    button.title = t(type === 'copyBlock' ? 'Copier le bloc' : 'Insérer dans l’éditeur')
    button.setAttribute('aria-label', button.title)
    button.onclick = () => vscode.postMessage({ type, id, index })
  }
  pre.replaceWith(block)
  block.append(pre)
}

const pathRequests = new Map()
let pathRequestId = 0

function linkPaths(body, userMessage) {
  const nodes = new Map()
  function remember(value, node) {
    if (!nodes.has(value)) nodes.set(value, [])
    nodes.get(value).push(node)
  }
  for (const link of body.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href')
    if (nodes.size >= 100 || !href || /^(?:#|\/|[a-z][\w+.-]*:)/i.test(href)) continue
    let value
    try { value = decodeURIComponent(href) } catch { continue }
    const file = value.replace(/[\\/]+$/, '').split(/[\\/]/).pop().replace(/#L\d+(?:-L?\d+)?$/i, '')
    if (link.textContent !== file && link.textContent !== value) continue
    remember(value, link)
  }
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const texts = []
  while (walker.nextNode()) {
    if (!walker.currentNode.parentElement.closest('a,pre,button')) texts.push(walker.currentNode)
  }
  const mentions = /(?<!\S)@(?:"([^"\n]+)"|([\p{L}\p{M}\p{N}_./\\-]*[\p{L}\p{M}\p{N}_/\\-]))(?=$|[\s.,;:!?)])/gu
  for (const text of texts.slice()) {
    if (!userMessage || text.parentElement.matches('code')) continue
    // Découper à rebours pour conserver les positions des mentions précédentes.
    for (const match of [...text.data.matchAll(mentions)].reverse()) {
      const value = match[1] || match[2]
      if (nodes.size >= 100 || value.length > 2048) continue
      const part = text.splitText(match.index)
      texts.push(part.splitText(match[0].length))
      remember(value, part)
    }
  }
  for (const text of texts) {
    const inline = text.parentElement.matches('code')
    const matches = inline ? [text.data] :
      text.data.match(/(?<![\w./\\:-])(?:[A-Za-z]:[\\/]|\.?[\\/])?(?:(?:[\w.-]+[\\/])*[\w-]+(?:\.[\w-]+)+(?:#L\d+|:\d+)?|(?:[\w.-]+[\\/])*[\w-]+[\\/])/gu) || []
    let tail = text
    for (const value of matches) {
      if (nodes.size >= 100 || value.length > 2048 || !/[.\\/]/.test(value)) continue
      if (inline) {
        remember(value, text.parentElement)
        continue
      }
      const part = tail.splitText(tail.data.indexOf(value))
      tail = part.splitText(value.length)
      remember(value, part)
    }
  }
  if (!nodes.size) return
  pathRequests.set(++pathRequestId, nodes)
  vscode.postMessage({ type: 'resolvePaths', text: [...nodes.keys()], requestId: pathRequestId })
}

function showPaths({ paths, requestId }) {
  const nodes = pathRequests.get(requestId)
  pathRequests.delete(requestId)
  for (const ref of paths) {
    for (const node of nodes?.get(ref.value) || []) {
      if (node.isConnected) node.replaceWith(mentionToken(ref))
    }
  }
}

function decorateMarkdown(body, id, streaming, role) {
  if (!streaming) linkPaths(body, role === 'user')
  body.querySelectorAll('pre > code').forEach((code, index) => decorateBlock(code.parentElement, id, index, streaming))
  for (const table of body.querySelectorAll('table')) {
    const region = document.createElement('div')
    region.className = 'table-scroll'
    region.tabIndex = 0
    region.setAttribute('role', 'region')
    region.setAttribute('aria-label', t('Tableau'))
    table.replaceWith(region)
    region.append(table)
  }
  for (const item of body.querySelectorAll('li[data-task]')) {
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.disabled = true
    box.checked = item.dataset.task === 'done'
    box.setAttribute('aria-label', item.textContent.trim().split('\n')[0])
    item.prepend(box)
  }
  for (const quote of body.querySelectorAll('blockquote[data-alert]')) {
    const title = document.createElement('strong')
    title.textContent = t(alertNames[quote.dataset.alert])
    quote.prepend(title)
  }
  body.addEventListener('click', event => {
    const link = event.target.closest('a[href]')
    if (!link) return
    event.preventDefault()
    const href = link.getAttribute('href')
    if (!href.startsWith('#')) return post('link', href)
    let anchor
    try { anchor = decodeURIComponent(href.slice(1)).toLowerCase() } catch { return }
    const used = new Set()
    for (const heading of body.querySelectorAll('h1,h2,h3,h4,h5,h6')) {
      const slug = heading.textContent.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '').replace(/\s+/g, '-')
      let key = slug
      for (let i = 1; used.has(key); i++) key = slug + '-' + i
      if (key === anchor) return heading.scrollIntoView({ block: 'start' })
      used.add(key)
    }
  })
}

function motionEnabled() {
  return !document.body.classList.contains('vscode-reduce-motion') && !matchMedia('(prefers-reduced-motion: reduce)').matches
}

function animateContinuation(previous, body, source) {
  const count = previous.childElementCount
  for (const block of previous.querySelectorAll(':scope > .enter')) {
    const next = body.children[block.index]
    if (next) enterBlock(next, block.index, block.startedAt)
  }
  for (let i = count; i < body.childElementCount; i++) enterBlock(body.children[i], i)
  if (!count || count !== body.childElementCount || body.parentElement.classList.contains('enter')) return
  const last = body.lastElementChild
  if (last.tagName !== 'P' || last.classList.contains('enter')) return
  const before = previous.lastElementChild.textContent
  const after = last.textContent
  if (before === after) return
  if (!after.startsWith(before)) {
    if (!previous.source || !source.startsWith(previous.source)) enterBlock(last, count - 1)
    return
  }
  const tail = last.lastChild
  const added = after.length - before.length
  if (tail?.nodeType !== Node.TEXT_NODE || added > tail.length) return
  const span = document.createElement('span')
  span.className = 'reply-tail'
  const text = tail.splitText(tail.length - added)
  text.replaceWith(span)
  span.append(text)
}

// Le Markdown est recréé à chaque fragment. Garder le départ de la transition en cours.
function enterBlock(block, index, startedAt = performance.now()) {
  block.index = index
  block.startedAt = startedAt
  block.style.animationDelay = (startedAt - performance.now()) + 'ms'
  block.classList.add('enter')
}

function messageRow({ id, role, text, markdownHtml, streaming, runId, model, images, imageHint, mentions, sentAt, canRevert }, animate) {
  if (role === 'user') lastPrompt = text
  let row = rows.get(id)
  const motion = animate && role === 'assistant' && motionEnabled()
  const entering = motion && (!row || row.hidden)
  if (!row) {
    row = document.createElement('article')
    row.className = role
    rows.set(id, row)
    $('#messages').append(row)
  }
  const scrolls = [...row.querySelectorAll('pre,.table-scroll')].map(el => el.scrollLeft)
  const previous = motion && !entering && row.querySelector('.markdown')
  for (const file of row.querySelectorAll('.thumbnail')) thumbnails.unobserve(file)
  row.replaceChildren()
  if (runId) row.dataset.run = runId
  row.setAttribute('aria-busy', String(streaming))
  let content = row
  let actions
  if (role === 'user') {
    content = document.createElement('div')
    content.className = 'bubble'
    actions = document.createElement('footer')
    row.append(content, actions)
    if (sentAt && Number.isFinite(Date.parse(sentAt))) {
      const time = document.createElement('time')
      time.dateTime = sentAt
      time.textContent = new Date(sentAt).toLocaleTimeString(document.documentElement.lang, { hour: 'numeric', minute: '2-digit' })
      actions.append(time)
    }
    if (canRevert) {
      const revert = document.createElement('button')
      revert.className = 'revert'
      revert.title = t('Modifier à partir de ce message')
      revert.setAttribute('aria-label', revert.title)
      revert.append(stepIcon('revert'))
      revert.onclick = () => {
        if (attachment || reader || preview.hasAttribute('src')) return notice('Retirez la pièce jointe du brouillon avant de revenir à ce message.', 'Fermer', 'dismiss')
        post('revertMessage', id)
      }
      actions.append(revert)
    }
  }
  for (const image of images || []) {
    const file = document.createElement('button')
    file.className = 'thumbnail'
    file.dataset.image = image.id
    file.disabled = true
    file.title = [image.name, imageHint].filter(Boolean).join('\n')
    file.textContent = '📎 ' + image.name
    content.append(file)
    thumbnails.observe(file)
  }
  if (role === 'assistant') {
    row.hidden = !text?.trim() && !images?.length
    if (entering && !row.hidden) row.classList.add('enter')
    if (runId && !row.hidden) {
      const run = activityGroup(runId, row)
      if (!run.replies.has(row)) {
        if (run.last) run.box.append(run.last)
        run.replies.add(row)
        run.last = row
      }
    }
    actions = document.createElement('div')
    actions.className = 'agent'
    actions.textContent = model || state.model || 'DeepAI'
    row.append(actions)
  }
  if (actions && !streaming && text?.trim()) {
    const copy = $('#code-template').content.querySelector('.copyBlock').cloneNode(true)
    copy.className = 'copyReply'
    copy.title = t(role === 'user' ? 'Copier le message' : 'Copier la réponse en Markdown')
    copy.setAttribute('aria-label', copy.title)
    copy.onclick = () => vscode.postMessage({ type: 'copyReply', id })
    actions.append(copy)
  }
  if (['assistant', 'user'].includes(role) && typeof markdownHtml === 'string') {
    const body = document.createElement('div')
    body.className = 'markdown'
    body.innerHTML = markdownHtml
    decorateMarkdown(body, id, streaming, role)
    if (mentions) {
      const paths = new Map(mentions.map(m => ['t3-context://v1/' + (m.name ? 'skill/' : 'mention/') + m.id, m]))
      for (const link of body.querySelectorAll('a[href]')) {
        const ref = paths.get(link.getAttribute('href'))
        if (ref) link.replaceWith(mentionToken(ref))
      }
    }
    content.append(body)
    if (role === 'assistant' && streaming) body.source = text
    if (previous) animateContinuation(previous, body, text)
    if (scrolls.some(Boolean)) body.querySelectorAll('pre,.table-scroll').forEach((el, i) => { el.scrollLeft = scrolls[i] || 0 })
    return
  }
  const parts = text.split(/^`{3,}[^\n]*\n?/gm)
  parts.forEach((part, i) => {
    if (i % 2 === 0) inline(content, part)
    else {
      const pre = document.createElement('pre')
      pre.textContent = part.trimEnd()
      content.append(pre)
    }
  })
}

const stepStatus = {
  idle: 'En attente', pending: 'En attente', waiting: 'En attente', running: 'En cours',
  completed: 'Terminé', cancelled: 'Annulé', interrupted: 'Interrompu', failed: 'Échec'
}

const clockPath = 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2'
const stepIcons = {
  'approval-required': 'M7 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-6a1.5 1.5 0 0 1 3 0v7-4a1.5 1.5 0 0 1 3 0v7a7 7 0 0 1-12.5 4.3L3 14a1.6 1.6 0 0 1 2.5-2L7 13.5Z',
  auto: 'M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM8.5 12l2.5 2.5 4.5-5',
  'full-access': 'M12 2l8 3v6q0 7-8 11-8-4-8-11V5zM12 8v5m0 3h.01',
  clock: clockPath,
  system_notice: clockPath,
  steer: 'M3 6v6h17m-4-4 4 4-4 4',
  revert: 'M9 4 3 10l6 6M4 10h11a5 5 0 0 1 0 10h-3',
  release: 'M12 20V4m-7 7 7-7 7 7',
  cancel: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  options: 'M5 12a1 1 0 1 1-2 0 1 1 0 1 1 2 0m8 0a1 1 0 1 1-2 0 1 1 0 1 1 2 0m8 0a1 1 0 1 1-2 0 1 1 0 1 1 2 0',
  tools: 'M3 19l9-9 3 3-9 9zM8 6l4-4 6 2 4 5-4 4-6-6z',
  read: 'M2 12Q12-3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  dynamic_tool: 'M21 6a6 6 0 0 1-7 8l-7 7a3 3 0 0 1-4-4l7-7a6 6 0 0 1 8-7l-4 4 3 3z',
  command_execution: 'M4 5l7 7-7 7m9 0h7',
  file_change: 'M4 16 17 3l4 4L8 20l-5 1zM14 6l4 4',
  edit: 'M4 20h4l10-10-4-4L4 16zM13 5l4 4',
  write: 'M6 3h9l4 4v14H6zM9 3v5h5M9 13h6m-6 4h6',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  file_search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  web_search: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-8 10 0 20 8-10 0-20',
  reasoning: 'M9 17c0-4-4-4-4-9a7 7 0 0 1 14 0c0 5-4 5-4 9zM10 21h4',
  todo_list: 'M2 6l2 2 4-5m3 3h10M2 16l2 2 4-5m3 3h10',
  proposed_plan: 'M5 2h10l4 4v16H5zM9 11h6m-6 5h6',
  approval_request: 'M12 2l9 4v6q0 6-9 10-9-4-9-10V6zM8 12l3 3 5-6',
  user_input_request: 'M3 4h18v13H9l-6 5zM10 9a2 2 0 1 1 3 1l-1 1m0 3h.1',
  checkpoint: 'M3 4v6h6M3 10a9 9 0 1 1 1 7m8-10v5l4 2',
  compaction: 'M4 3l8 6 8-6M4 21l8-6 8 6',
  subagent: 'M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0'
}

function stepIcon(type) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', stepIcons[type] || stepIcons.dynamic_tool)
  svg.append(path)
  return svg
}

function showRead(pre, path, output) {
  pre.className = 'read-output'
  pre.textContent = output.startsWith(path + '\n') ? output : path + '\n\n' + output
}

function showWebSources(pre, sources) {
  pre.className = 'web-sources'
  pre.replaceChildren()
  for (const source of sources) {
    let url
    try { url = new URL(source.url) } catch { continue }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) continue
    const link = document.createElement('a')
    link.href = url.href
    link.title = url.href
    const domain = document.createElement('small')
    domain.textContent = url.hostname
    link.append(domain, source.title)
    link.onclick = event => {
      event.preventDefault()
      post('link', url.href)
    }
    pre.append(link)
    if (source.excerpt) {
      const excerpt = document.createElement('span')
      excerpt.textContent = source.excerpt
      pre.append(excerpt)
    }
  }
}

function showThink(pre, { detail }, previous) {
  pre.className = 'think-output'
  const follow = pre.scrollHeight - pre.clientHeight - pre.scrollTop < 24
  if (previous?.trim() && detail.startsWith(previous) && pre.firstChild) {
    pre.firstChild.appendData(detail.slice(previous.length))
  } else pre.textContent = detail
  if (follow && pre.clientHeight) pre.scrollTop = pre.scrollHeight
}

function revealStep(row) {
  const list = row.parentElement
  const bounds = list.getBoundingClientRect()
  const item = row.getBoundingClientRect()
  const overflow = Math.min(item.bottom - bounds.bottom, item.top - bounds.top)
  if (overflow > 0) list.scrollTop += overflow
}

function renderStep(row, animate, previousStep) {
  const { status, label, detail, command, toolInput, cwd, exitCode, readPath: path, readOutput, output } = row.step
  const thinking = row.step.type === 'reasoning'
  const isTool = row.classList.contains('tool-step')
  const caption = document.createElement('span')
  caption.className = 'activity-label'
  if (thinking) {
    const { effort, tokens, elapsed } = row.step
    caption.textContent = [
      'Think', effortLabel(effort), tokens ? tokens + ' ' + t('jetons') : '', elapsed >= 1000 && duration(elapsed)
    ].filter(Boolean).join(' · ')
  } else if (row.step.type === 'web_search') {
    caption.textContent = [t(label), detail].filter(Boolean).join(' · ')
  } else if (path) {
    const file = document.createElement('button')
    file.className = 'file-link'
    file.title = path
    file.onclick = () => post('openPath', path)
    file.textContent = path.split(/[\\/]/).slice(-2).join('/')
    if (isTool) caption.append(file)
    else caption.append(t(status === 'running' ? 'Lecture en cours' : 'Lecture'), ' ', file)
  } else if (row.step.type === 'file_change' && status === 'completed' && detail) {
    const file = document.createElement('button')
    file.className = 'file-link'
    file.textContent = detail
    file.onclick = () => vscode.postMessage({ type: 'openStep', text: row.step.runId, id: row.step.id })
    if (isTool) caption.append(file)
    else caption.append(t(label) + ' · ', file)
  } else {
    const info = command || (label === 'Demande d’approbation' ? t(detail) : detail)
    caption.textContent = isTool
      ? (info || t(label))
      : [t(label), info].filter(Boolean).join(' · ')
  }
  if (row.classList.contains('tool-step')) {
    const shimmer = document.createElement('span')
    shimmer.append(...caption.childNodes)
    caption.append(shimmer)
  }
  let icon = row.step.toolIcon || row.step.type
  if (icon === 'dynamic_tool') {
    if (/^(read|read_file)$/i.test(detail)) icon = 'read'
    else if (/search|grep|glob|find/i.test(detail)) icon = 'file_search'
    else if (/^(write|edit|apply_patch)$/i.test(detail)) icon = 'file_change'
    else if (label === 'Historique consulté') icon = 'checkpoint'
  }
  if (row.dataset.icon !== icon) {
    const symbol = stepIcon(icon)
    if (animate) symbol.classList.add('enter')
    row.querySelector('svg')?.remove()
    row.prepend(symbol)
    row.dataset.icon = icon
  }
  let details = row.querySelector('.activity-details')
  if (!details) {
    details = document.createElement('details')
    details.className = 'activity-details'
    const summary = document.createElement('summary')
    summary.onclick = event => {
      if (event.target.closest('button')) return
      details.classList.toggle('interactive', event.detail > 0)
      if (steps.contains(row) && toggle.getAttribute('aria-expanded') === 'false') toggle.click()
    }
    details.append(summary, document.createElement('pre'))
    // La hauteur évolue pendant le dépliage et le chargement différé des lectures.
    let observer
    details.ontoggle = () => {
      observer?.disconnect()
      if (!details.open || !details.isConnected) return
      observer ??= new ResizeObserver(() => revealStep(row))
      observer.observe(row)
      if (row.step.deferredRead && !details.dataset.requested) {
        details.dataset.requested = 'true'
        post('loadRead', row.step.id)
      }
    }
    row.append(details)
  }
  const summary = details.firstElementChild
  const pre = details.lastElementChild
  const previous = summary.firstElementChild
  if (previous?.classList.contains('enter')) caption.classList.add('enter')
  if (!previous?.isEqualNode(caption)) {
    const commandReady = command && !previousStep?.command
    caption.classList.toggle('enter', animate && (!previous || commandReady || !caption.textContent.startsWith(previous.textContent)))
    if (previous) previous.replaceWith(caption)
    else summary.append(caption)
  }
  summary.setAttribute('aria-label', t('Détails') + ' · ' + caption.textContent)
  const extra = [toolInput && t('Arguments') + ':\n' + toolInput,
    cwd && t('Répertoire') + ': ' + cwd,
    Number.isInteger(exitCode) && t('Code de sortie') + ': ' + exitCode,
    output && t('Sortie') + ':\n' + output].filter(Boolean).join('\n\n')
  if (thinking) showThink(pre, row.step, previousStep?.detail)
  else if (row.step.sources?.length) showWebSources(pre, row.step.sources)
  else if (readOutput != null) showRead(pre, path, readOutput)
  else if (!pre.classList.contains('read-output')) pre.textContent = extra || t(stepStatus[status] || 'En attente')
  if (row.step.image) {
    const zoom = document.createElement('button')
    zoom.className = 'browser-shot'
    const image = new Image()
    image.alt = t('Agrandir l’image')
    image.src = 'data:' + row.step.image.mimeType + ';base64,' + row.step.image.data
    zoom.append(image)
    zoom.onclick = () => {
      $('#viewer img').src = image.src
      $('#viewer img').alt = image.alt
      viewer.showModal()
    }
    pre.prepend(zoom)
  }
  row.dataset.status = status
  row.title = t(stepStatus[status]) || ''
  row.setAttribute('aria-label', caption.textContent + ' · ' + row.title)
}

function activityGroup(runId, reply) {
  let run = runs.get(runId)
  if (!run) {
    const box = document.createElement('details')
    const summary = document.createElement('summary')
    const list = document.createElement('ol')
    list.className = 'activity-list'
    box.className = 'progress'
    const count = document.createElement('span')
    summary.append(stepIcon('tools'), count)
    summary.onclick = event => {
      if (steps.contains(list)) finishCollapse?.()
      box.classList.toggle('interactive', event.detail > 0)
    }
    box.append(summary, list)
    if (reply) reply.before(box)
    else {
      const prompt = [...rows.values()].find(row => row.dataset.run === runId && row.className === 'user')
      if (prompt) prompt.after(box)
      else $('#messages').append(box)
    }
    run = { box, list, caption: count, steps: new Map(), replies: new Set(), activeTools: new Set() }
    runs.set(runId, run)
  }
  return run
}

function activityRow(step, animate) {
  if (step.type === 'reasoning' && !step.detail?.trim()) return
  const { id, runId, ordinal } = step
  const run = activityGroup(runId)
  if (!run.changed) {
    const list = run.list
    run.follow = list.scrollHeight - list.clientHeight - list.scrollTop < 24
  }
  let row = run.steps.get(id)
  if (!row) {
    row = document.createElement('li')
    row.dataset.order = ordinal
    const next = [...run.list.children].find(li => Number(li.dataset.order) > ordinal)
    run.list.insertBefore(row, next || null)
    run.steps.set(id, row)
  }
  if (row.step && ['type', 'toolIcon', 'status', 'label', 'detail', 'effort', 'tokens', 'elapsed', 'command', 'toolInput', 'cwd', 'exitCode', 'readOutput', 'output', 'image', 'sources', 'deferredRead', 'runId'].every(key => row.step[key] === step[key])) return
  const previous = row.step
  const live = animate && state.running && runId === state.runId && row === run.list.lastElementChild
  const slide = live && !previous && row.previousElementSibling && toggle.getAttribute('aria-expanded') === 'false'
  row.step = step
  const tool = ['command_execution', 'dynamic_tool', 'file_search', 'web_search', 'file_change'].includes(step.type)
  row.classList.toggle('tool-step', tool || step.type === 'reasoning')
  if (tool && step.status === 'running') run.activeTools.add(id)
  else run.activeTools.delete(id)
  renderStep(row, live && !slide && !row.classList.contains('arriving'), previous)
  if (slide && motionEnabled()) {
    row.previousElementSibling.classList.remove('arriving')
    row.classList.add('arriving')
  }
  run.changed = true
  if (step.label === 'Historique consulté' && !run.historyNote) {
    const note = document.createElement('div')
    note.className = 'history-note'
    const fresh = document.createElement('button')
    fresh.textContent = t('Nouveau fil sans historique')
    fresh.title = t('Utiliser les réglages par défaut de DeepAI. Le fil actuel reste disponible.')
    fresh.onclick = () => post('new')
    note.append(t('Historique consulté'), ' · ', fresh)
    run.box.after(note)
    run.historyNote = note
  }
}

function fileStats(files) {
  const numbers = document.createElement('span')
  numbers.className = 'numbers'
  for (const [key, tag, sign] of [['additions', 'ins', '+'], ['deletions', 'del', '−']]) {
    if (!files.every(file => Number.isInteger(file[key]))) continue
    const value = document.createElement(tag)
    value.textContent = sign + files.reduce((total, file) => total + file[key], 0)
    numbers.append(value)
  }
  return numbers
}

function changeCard({ runId, files, canView, canUndo }) {
  const old = recaps.get(runId)
  const expanded = old?.querySelector('.more-files').getAttribute('aria-expanded') === 'true'
  old?.remove()
  recaps.delete(runId)
  if (!files.length) return
  const card = $('#changes-template').content.firstElementChild.cloneNode(true)
  recaps.set(runId, card)
  card.querySelector('strong').textContent = t(files.length === 1 ? '1 fichier modifié' : '{n} fichiers modifiés').replace('{n}', files.length)
  card.querySelector('.changes-count').append(fileStats(files))
  const undo = card.querySelector('.undo')
  undo.hidden = !canUndo
  undo.textContent = t('Annuler')
  undo.dataset.available = String(canUndo)
  undo.onclick = () => post('undoChanges', runId)
  const view = card.querySelector('.view')
  view.textContent = t('Voir les modifications')
  view.disabled = !canView
  view.onclick = () => post('viewChanges', runId)
  const list = card.querySelector('.changes-list')
  files.forEach((file, index) => {
    const button = document.createElement('button')
    const label = document.createElement('span')
    label.textContent = (file.virtual ? 'Sandbox · ' : '') + file.path
    button.title = file.path
    button.append(label, fileStats([file]))
    button.onclick = () => vscode.postMessage({ type: 'openChange', text: runId, index })
    list.append(button)
  })
  const more = card.querySelector('.more-files')
  more.hidden = files.length <= 3
  const setExpanded = open => {
    more.setAttribute('aria-expanded', String(open))
    more.textContent = open ? t('Afficher moins') :
      t(files.length === 4 ? 'Voir 1 autre fichier' : 'Voir {n} autres fichiers').replace('{n}', files.length - 3)
  }
  setExpanded(expanded)
  more.onclick = () => setExpanded(more.getAttribute('aria-expanded') !== 'true')
}

function placeChanges() {
  if (!recaps.size) return
  const anchors = new Map()
  for (const row of rows.values()) anchors.set(row.dataset.run, row)
  for (const [id, card] of recaps) {
    const run = runs.get(id)
    const row = anchors.get(id)
    const anchor = run?.last || run?.historyNote || run?.box || row
    if (!anchor) continue
    if (anchor.nextElementSibling !== card) anchor.after(card)
    card.hidden = state.running && state.runId === id
    const undo = card.querySelector('.undo')
    undo.disabled = undo.dataset.available !== 'true' || state.runId !== id || !state.ready || state.running || state.sending
  }
}

for (const event of ['animationend', 'animationcancel']) {
  $('#messages').addEventListener(event, e => {
    if (e.animationName === 'step-in') e.target.classList.remove('enter')
  })
  steps.addEventListener(event, e => {
    if (e.animationName === 'step-arrive') e.target.classList.remove('arriving')
  })
}

function followSteps() {
  const list = steps.firstElementChild
  if (list && toggle.getAttribute('aria-expanded') === 'true') list.scrollTop = list.scrollHeight
}

let resizeActivity
let finishCollapse

function animateActivity(from, closing = false) {
  resizeActivity?.cancel()
  const to = closing ? 0 : activity.offsetHeight
  resizeActivity = activity.animate([
    { height: from + 'px', opacity: 1 },
    { height: to + 'px', opacity: closing ? 0 : 1 }
  ], { duration: 200, easing: getComputedStyle(activity).getPropertyValue('--ease-out'), fill: 'backwards' })
  return resizeActivity
}

function archiveSteps(run) {
  const restore = () => run.caption.parentElement.after(run.list)
  if (state.running || activity.hidden || !motionEnabled() || !steps.contains(run.list)) return restore()
  // Garder la liste visible pendant le repli, puis réutiliser les mêmes nœuds dans l’historique.
  activity.inert = true
  const transition = animateActivity(activity.offsetHeight, true)
  finishCollapse = transition.onfinish = () => {
    transition.onfinish = null
    transition.cancel()
    finishCollapse = undefined
    activity.hidden = true
    activity.inert = false
    restore()
  }
}

toggle.onclick = event => {
  const follow = main.scrollHeight - main.clientHeight - main.scrollTop < 56
  const from = activity.offsetHeight
  toggle.setAttribute('aria-expanded', String(toggle.getAttribute('aria-expanded') !== 'true'))
  if (toggle.getAttribute('aria-expanded') === 'false') steps.querySelector('li:last-child details')?.removeAttribute('open')
  followSteps()
  if (event.detail && motionEnabled()) animateActivity(from)
  else resizeActivity?.cancel()
  if (follow) {
    main.scrollTop = main.scrollHeight
    const start = main.scrollTop
    if (resizeActivity?.playState === 'running') resizeActivity.onfinish = () => {
      if (main.scrollTop === start) main.scrollTop = main.scrollHeight
    }
  }
}

function refreshActivity() {
  for (const [runId, run] of runs) {
    const live = Boolean(state.running && state.runId === runId)
    const completed = run.live && !live
    if (run.live !== live) {
      run.live = live
      run.box.classList.remove('interactive')
      run.box.open = live
      if (live) steps.append(run.list)
      else archiveSteps(run)
    }
    const notes = Math.max(0, run.replies.size - 1)
    run.stepCount = run.steps.size ? run.steps.size + (run.steps.size === 1 ? t(' étape') : t(' étapes')) : ''
    const count = [!live && run.stepCount, notes > 0 &&
      t(notes === 1 ? '1 message intermédiaire' : '{n} messages intermédiaires').replace('{n}', notes)].filter(Boolean).join(' · ')
    run.box.hidden = !count
    if (!live && run.last && durations.has(runId)) {
      if (!run.elapsed) {
        run.elapsed = document.createElement('div')
        run.elapsed.className = 'elapsed'
      }
      if (run.last.previousElementSibling !== run.elapsed) run.last.before(run.elapsed)
      const label = t('Terminé en {time}').replace('{time}', duration(durations.get(runId)))
      if (run.elapsed.textContent !== label) run.elapsed.textContent = label
    } else run.elapsed?.remove()
    run.list.hidden = !run.steps.size
    if (run.caption.textContent !== count) run.caption.textContent = count
    if (completed && motionEnabled()) {
      const easing = getComputedStyle(run.box).getPropertyValue('--ease-out')
      if (count) run.box.animate({ opacity: [0, 1] }, { duration: 180, easing })
      run.elapsed?.animate({ opacity: [0, 1] }, { duration: 180, delay: 50, fill: 'backwards', easing })
    }
    if (live && run.changed && run.follow) followSteps()
    run.changed = false
  }
}

const picker = $('#picker')
new ResizeObserver(([entry]) => {
  picker.style.setProperty('--toolbar-height', entry.contentRect.height + 'px')
}).observe($('.tools'))
const historyPanel = $('#history')
const accountMenu = $('#account-menu')

function closeHistory() {
  historyPanel.hidden = true
  historyPanel.replaceChildren()
}

function closeAccountMenu() {
  accountMenu.hidden = true
}

function toggleAccountMenu() {
  if (!accountMenu.hidden) return closeAccountMenu()
  $('#switchAccount').textContent = t('Changer de compte')
  $('#signOut').textContent = t('Se déconnecter')
  accountMenu.hidden = false
}

function setHistoryActivity(row, busy) {
  const select = row.querySelector('.thread')
  const remove = row.querySelector('.delete-thread')
  const title = select.querySelector('span').textContent
  select.title = busy ? title + ' · ' + t('Conversation en cours') : title
  select.setAttribute('aria-label', [select.title, select.querySelector('time').textContent].filter(Boolean).join(' · '))
  remove.disabled = busy
  if (busy) row.classList.remove('confirming')
  remove.title = t(busy ? 'Conversation en cours' : 'Supprimer définitivement')
  remove.setAttribute('aria-label', remove.title + ' · ' + title)
}

function toggleHistory(threads, fromClock) {
  if (!historyPanel.hidden) return closeHistory()
  closeMenu()
  const title = document.createElement('strong')
  title.textContent = t(threads.length ? 'Conversations du projet' : 'Ce projet n’a encore aucune conversation.')
  historyPanel.append(title)
  for (const thread of threads) {
    const row = $('#thread-template').content.firstElementChild.cloneNode(true)
    const select = row.querySelector('.thread')
    row.dataset.thread = thread.id
    select.querySelector('span').textContent = thread.title
    select.setAttribute('aria-current', String(thread.selected))
    if (thread.updatedAt) select.querySelector('time').textContent = new Date(thread.updatedAt)
      .toLocaleDateString(document.documentElement.lang, { day: 'numeric', month: 'short' })
    setHistoryActivity(row, thread.busy)
    select.onclick = () => { closeHistory(); post('selectThread', thread.id) }
    const remove = row.querySelector('.delete-thread')
    const confirm = row.querySelector('.confirm-delete')
    const cancel = row.querySelector('.cancel-delete')
    confirm.title = t('Supprimer définitivement cette conversation dans DeepAI ?')
    cancel.title = t('Annuler la suppression')
    for (const button of [confirm, cancel]) button.setAttribute('aria-label', button.title + ' · ' + thread.title)
    remove.onclick = () => {
      historyPanel.querySelector('.confirming')?.classList.remove('confirming')
      row.classList.add('confirming')
      cancel.focus()
    }
    cancel.onclick = () => {
      row.classList.remove('confirming')
      remove.focus()
    }
    confirm.onclick = () => {
      if (remove.disabled || !row.classList.contains('confirming')) return
      closeHistory()
      post('confirmDelete', thread.id)
    }
    historyPanel.append(row)
  }
  historyPanel.classList.toggle('from-clock', Boolean(fromClock))
  historyPanel.hidden = false
  const focus = historyPanel.querySelector('[aria-current=true]') || historyPanel.querySelector('.thread') || historyPanel
  focus.focus()
}
const choices = $('#choices')
const modelSearch = $('#model-search')
const clearModelSearch = $('#clear-model-search')
let menu, lastPrompt, request = 0, searchTimer

function closeMenu() {
  clearTimeout(searchTimer)
  menu?.button?.setAttribute('aria-expanded', 'false')
  input.removeAttribute('aria-activedescendant')
  if (menu?.button === $('#model')) {
    modelSearch.value = ''
    modelSearch.removeAttribute('aria-activedescendant')
  }
  picker.hidden = true
  menu = undefined
  request++
}

function highlight(index) {
  const items = choices.children
  if (!items.length) {
    menu.index = -1
    modelSearch.removeAttribute('aria-activedescendant')
    if (!menu.button) input.removeAttribute('aria-activedescendant')
    return
  }
  items[menu.index]?.classList.remove('active')
  menu.index = (index + items.length) % items.length
  const item = items[menu.index]
  item.classList.add('active')
  if (menu.button === $('#model')) modelSearch.setAttribute('aria-activedescendant', item.id)
  else if (!menu.button) input.setAttribute('aria-activedescendant', item.id)
  item.scrollIntoView({ block: 'nearest' })
}

function renderMenu(title, items, empty = t('Aucun résultat')) {
  picker.hidden = false
  picker.classList.remove('thinking')
  picker.removeAttribute('role')
  picker.removeAttribute('aria-label')
  picker.classList.toggle('compact', Boolean(menu.button))
  picker.classList.toggle('models', menu.button === $('#model'))
  picker.classList.toggle('permissions', menu.button === $('#mode'))
  picker.classList.toggle('right', menu.button === $('#model') || menu.button === $('#thinking'))
  $('#caption').hidden = menu.button === $('#model') && items.length > 0
  choices.setAttribute('role', 'listbox')
  choices.setAttribute('aria-labelledby', 'caption')
  choices.removeAttribute('aria-label')
  $('#caption').textContent = items.length ? title : empty
  choices.replaceChildren()
  items.forEach(({ label, detail, cost, note, checked, run, mode }, i) => {
    const button = document.createElement('button')
    button.id = 'choice-' + i
    if (mode) {
      button.dataset.mode = mode
      button.append(stepIcon(mode))
    }
    button.tabIndex = -1
    button.setAttribute('role', 'option')
    if (checked !== undefined) button.setAttribute('aria-selected', String(checked))
    const text = document.createElement('span')
    const name = document.createElement('strong')
    name.textContent = label
    text.append(name)
    if (cost) {
      const price = document.createElement('span')
      price.className = 'model-cost'
      price.textContent = cost
      text.append(price)
    }
    if (detail) {
      const sub = document.createElement('span')
      sub.className = 'detail'
      sub.textContent = detail
      text.append(sub)
    }
    button.append(text)
    if (note) {
      const info = document.createElement('small')
      info.textContent = note
      button.append(info)
    }
    button.title = [label, detail, cost, note].filter(Boolean).join(' · ')
    button.onpointermove = () => { if (menu.index !== i) highlight(i) }
    button.onmousedown = e => e.preventDefault()
    button.onclick = () => {
      const range = menu.range
      closeMenu()
      input.focus()
      run(range)
    }
    choices.append(button)
  })
  choices.scrollTop = 0
  highlight(Math.max(0, items.findIndex(item => item.checked)))
}

function insert(text, range, suggest = false, mention) {
  input.focus()
  const selection = getSelection()
  if (!range) {
    if (!input.contains(selection.anchorNode)) selection.collapse(input, input.childNodes.length)
    range = selection.getRangeAt(0)
    const before = range.startContainer.textContent.slice(0, range.startOffset)
    if (text && /\S$/.test(before)) text = ' ' + text
  }
  if (!input.contains(range.commonAncestorContainer)) return
  range.deleteContents()
  const fragment = document.createDocumentFragment()
  const tail = document.createTextNode(text)
  if (mention) fragment.append(mentionToken(mention))
  fragment.append(tail)
  range.insertNode(fragment)
  selection.collapse(tail, text.length)
  input.normalize()
  if (suggest) complete()
  update()
}

function modelSearchKey(text) {
  return text.normalize('NFD').toLowerCase().replace(/[\p{M}\s._/-]+/gu, '')
}

function modelMenu() {
  const providers = new Set(state.models.map(m => m.description))
  menu.models = state.models.map(({ label, description, cost, capabilities, instanceId, model }) => ({
    label, note: providers.size > 1 ? description : undefined,
    detail: capabilities, cost,
    searchKey: [label, model, description, capabilities, cost].filter(Boolean).map(modelSearchKey).join(' '),
    checked: state.selected?.instanceId === instanceId && state.selected.model === model,
    run: () => post('model', { instanceId, model })
  }))
  filterModels()
}

function filterModels() {
  const terms = modelSearch.value.split(/\s+/).map(modelSearchKey).filter(Boolean)
  const items = menu.models.filter(item => terms.every(term => item.searchKey.includes(term)))
  const count = $('#model-count')
  count.textContent = terms.length ? items.length + ' / ' + menu.models.length : String(items.length)
  count.setAttribute('aria-label', t('Modèles affichés : {n} sur {total}').replace('{n}', items.length).replace('{total}', menu.models.length))
  clearModelSearch.hidden = !modelSearch.value
  if (!terms.length && state.direct) items.push({ label: t('Actualiser les modèles'), run: () => post('refreshModels') })
  renderMenu(t('Choisir un modèle'), items, t(terms.length ? 'Aucun modèle trouvé' : 'Aucun modèle connecté'))
}

modelSearch.oninput = filterModels
clearModelSearch.onmousedown = event => event.preventDefault()
clearModelSearch.onclick = () => {
  modelSearch.value = ''
  filterModels()
  modelSearch.focus()
}

function thinkingMenu() {
  const levels = state.levels || []
  const index = Math.max(0, levels.findIndex(({ id }) => id === state.effortId))
  picker.hidden = false
  picker.classList.add('compact', 'right', 'thinking')
  picker.classList.remove('permissions', 'models')
  picker.setAttribute('role', 'dialog')
  picker.setAttribute('aria-label', t('Niveau de réflexion'))
  $('#caption').hidden = true
  choices.replaceChildren()
  choices.setAttribute('role', 'group')
  choices.setAttribute('aria-label', t('Niveau de réflexion'))
  choices.removeAttribute('aria-labelledby')

  const panel = document.createElement('div')
  panel.className = 'thinking-panel'
  const heading = document.createElement('div')
  heading.className = 'thinking-heading'
  const level = document.createElement('strong')
  level.textContent = effortLabel(levels[index]?.label) || t('Par défaut')
  const model = document.createElement('button')
  model.className = 'thinking-model'
  model.textContent = (state.model || t('Modèle')) + ' ›'
  model.setAttribute('aria-label', t('Choisir un modèle') + ' · ' + (state.model || t('Modèle')))
  model.onclick = () => { closeMenu(); $('#model').click() }
  heading.append(level, model)

  const track = document.createElement('div')
  track.className = 'thinking-track'
  levels.forEach(({ id, label }, i) => {
    const button = document.createElement('button')
    button.textContent = effortLabel(label)
    button.setAttribute('aria-pressed', String(i === index))
    if (i <= index) {
      button.className = 'filled'
      button.style.setProperty('--fill-width', (index + 1) * 100 + '%')
      button.style.setProperty('--fill-position', (index ? i / index * 100 : 0) + '%')
    }
    button.onclick = () => {
      closeMenu()
      $('#thinking').focus()
      if (id !== state.effortId) post('model', { ...state.selected, effort: id })
    }
    button.onkeydown = event => {
      const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: levels.length - 1 }[event.key]
      if (next === undefined) return
      event.preventDefault()
      track.children[next]?.focus()
    }
    track.append(button)
  })
  panel.append(heading, track)
  choices.append(panel)
}

function modeMenu() {
  renderMenu(t('Comment approuver les actions ?'), state.modes.map(id => ({
    mode: id, label: t(modes[id][1]), detail: t(modes[id][2]), checked: state.mode === id, run: () => post('mode', id)
  })))
}

function toolsMenu() {
  renderMenu(t('Outils et pièces jointes'), [
    { label: t('Mentionner un fichier ou dossier'), note: '@', run: () => insert('@', null, true) },
    { label: t('Joindre une image'), run: () => $('#choose-image').click() },
    { label: t('Joindre la sélection'), run: () => post('attach') },
    { label: t('Skills et commandes'), note: '/', run: () => insert('/', null, true) },
    ...(!state.sandboxOnly ? [{ label: t('Outils MCP'), note: '/mcp', run: () => insert('/mcp', null, true) }] : []),
    ...(!$('#mode').disabled ? [{
      label: t('Sandbox uniquement'), checked: Boolean(state.sandboxOnly),
      detail: t('Limiter tous les outils à la copie en mémoire.'),
      run: () => post('sandboxOnly', !state.sandboxOnly)
    }] : []),
    { label: queueToggleLabel(), run: toggleQueueing }
  ])
}

function commandsMenu({ skills, commands, tools }, hint, editor = []) {
  const { query, trigger } = menu
  const entry = (label, note, text, detail) => ({ label, note, detail, run: range => insert(text + ' ', range) })
  if (trigger === '/' && query === 'mcp') {
    const items = tools.map(name => entry(name, t('Vu dans ce fil'), t('Utilise l’outil MCP ') + name + t(' pour')))
    if (commands.some(c => c.name === 'mcp')) items.unshift(entry('/mcp', t('Fournisseur'), '/mcp'))
    items.push(entry(t('Lister les outils MCP'), t('Préparer'), t('Liste les serveurs MCP et leurs outils disponibles dans ce projet, sans exécuter ces outils.')))
    for (const id of editor) {
      const label = id === 'mcpList' ? t('Gérer les serveurs') : t('Parcourir les ressources')
      items.push({ label, note: t('Éditeur'), run: range => { insert('', range); post(id) } })
    }
    return renderMenu('MCP · ' + (tools.length ? t('Outils vus dans ce fil') : t('Demander au fournisseur')), items)
  }
  const items = []
  const skillEntry = skill => ({
    label: skill.displayName || skill.name, key: skill.name, detail: skill.detail,
    note: skill.local ? t('Skill local') : 'Skill',
    run: range => insert(' ', range, false, { ...skill, trigger })
  })
  if (trigger === '/') {
    if (query !== 'skills') {
      const action = (label, note, button) => items.push({ label, note, run: range => { insert('', range); $(button).click() } })
      items.push({ label: '/skills', note: t('Voir les Skills'), run: range => insert('/skills', range, true) })
      items.push({ label: '/mcp', note: t('Outils MCP'), run: range => insert('/mcp', range, true) })
      items.push({ label: '/new', note: t('Nouveau fil sans historique'), run: range => { insert('', range); post('new') } })
      items.push({ label: '/compact', note: t('Compacter le contexte'), run: range => { insert('', range); post('compact') } })
      if (!$('#model').disabled) action('/model', t('Modèle'), '#model')
      if (!$('#mode').disabled) action('/permissions', t('Autorisations'), '#mode')
      if (state.levels?.length && !$('#thinking').disabled) action('/think', t('Réflexion'), '#thinking')
    }
    for (const cmd of commands) {
      if (cmd.name !== 'mcp' && (query !== 'skills' || cmd.skill)) {
        items.push(cmd.skill ? skillEntry(cmd) : entry('/' + cmd.name, t('Commande'), '/' + cmd.name, cmd.detail))
      }
    }
  }
  for (const skill of skills) items.push(skillEntry(skill))
  const filter = query === 'skills' && trigger === '/' ? '' : query
  const matches = items.filter(i => i.label.toLowerCase().includes(filter) || i.key?.toLowerCase().includes(filter) || i.note.toLowerCase().includes(filter))
  const rank = i => i.label.replace(/^[/\$]/, '').toLowerCase().startsWith(filter) || i.key?.toLowerCase().startsWith(filter) ? 0 : 1
  if (filter) matches.sort((a, b) => rank(a) - rank(b))
  renderMenu(trigger === '/' && query !== 'skills' ? t('Skills et commandes') : 'Skills', matches, hint || t('Aucun résultat'))
}

function complete() {
  closeMenu()
  const selection = getSelection()
  const node = selection.anchorNode
  if (connection !== 'online' || !selection.isCollapsed || node?.nodeType !== Node.TEXT_NODE || !input.contains(node)) return
  const end = selection.anchorOffset
  const match = node.data.slice(0, end).match(/(?:^|\s)([@/$])([^\s"]*)$/)
  if (!match) return
  const [, trigger, word] = match
  const range = selection.getRangeAt(0).cloneRange()
  range.setStart(node, end - word.length - 1)
  menu = { trigger, query: word.toLowerCase(), range }
  renderMenu('', [], t('Recherche…'))
  searchTimer = setTimeout(() => vscode.postMessage({ type: trigger === '@' ? 'files' : 'commands', text: menu.query, request }), 60)
}

function suggestions(data) {
  if (!menu || request !== data.request) return
  if (data.catalog) commandsMenu(data.catalog, t(data.hint), data.editor)
  if (data.files) renderMenu(t('Fichiers et dossiers du projet'), data.files.map(({ path, absolute, folder }) => ({
    label: path.split('/').pop(), detail: path.includes('/') ? path : undefined, note: folder ? t('Dossier') : undefined,
    run: range => insert(' ', range, false, { path, absolute, folder })
  })), t(data.hint) || t('Aucun fichier trouvé'))
}

for (const [id, render] of [['model', modelMenu], ['thinking', thinkingMenu], ['mode', modeMenu], ['more', toolsMenu]]) {
  const button = $('#' + id)
  button.onclick = () => {
    const opened = menu?.button === button
    closeMenu()
    if (opened) return
    menu = { button }
    if (id === 'model' && state.modelsExpireAt && state.modelsExpireAt <= Date.now()) post('checkModels')
    button.setAttribute('aria-expanded', 'true')
    render()
    const target = id === 'thinking' ? $('.thinking-track [aria-pressed=true]') :
      id === 'model' ? modelSearch : choices.children[menu.index]
    target?.focus()
  }
}
document.addEventListener('pointerdown', e => {
  if (!historyPanel.hidden && !historyPanel.contains(e.target) && !$('#historyButton').contains(e.target)) closeHistory()
  if (!accountMenu.hidden && !accountMenu.contains(e.target) && !$('#deepaiDirect').contains(e.target)) closeAccountMenu()
  if (!picker.contains(e.target) && !menu?.button?.contains(e.target)) closeMenu()
})
picker.addEventListener('focusout', event => {
  if (menu?.button === $('#thinking') && !picker.contains(event.relatedTarget)) closeMenu()
})
document.addEventListener('keydown', event => {
  if (!historyPanel.hidden && event.key === 'Escape') {
    const cancel = historyPanel.querySelector('.confirming .cancel-delete')
    if (cancel) return cancel.click()
    closeHistory()
    return input.focus()
  }
  if (!menu || event.isComposing) return
  const { key } = event
  if (picker.classList.contains('thinking') && picker.contains(event.target)) {
    if (key === 'Escape') {
      const button = menu.button
      closeMenu()
      button?.focus()
      event.preventDefault()
    }
    return
  }
  const searching = event.target === modelSearch
  if (searching && key === 'Escape' && modelSearch.value) {
    event.preventDefault()
    return clearModelSearch.click()
  }
  if (key === 'Escape' || (key === 'Tab' && (menu.button || event.shiftKey))) {
    const button = menu.button
    closeMenu()
    button?.focus()
    if (key === 'Escape') event.preventDefault()
  } else if (key === 'ArrowDown' || key === 'ArrowUp') {
    event.preventDefault()
    highlight((menu.index || 0) + (key === 'ArrowDown' ? 1 : -1))
    if (menu.button && !searching) choices.children[menu.index]?.focus()
  } else if ((key === 'Enter' && !event.shiftKey) || key === 'Tab') {
    event.preventDefault()
    const item = choices.children[menu.index]
    if (item) item.click()
    else if (!searching) closeMenu()
  } else if (!searching && ['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) closeMenu()
}, true)

function clearImage() {
  reader?.abort()
  reader = undefined
  preview.removeAttribute('src')
}

function attachImage(files) {
  if (!files?.length || state.sending || reader) return
  const file = files[0]
  account = false
  if (preview.hasAttribute('src')) {
    issue = 'Retirez l’image avant d’en joindre une autre.'
    return update()
  }
  if (files.length !== 1 || !/^image\/(png|jpeg|webp|gif)$/.test(file.type) || !file.size || file.size > 10485760) {
    issue = 'Image invalide. Formats acceptés : PNG, JPEG, WebP ou GIF, 10 Mo maximum.'
    return update()
  }
  issue = ''
  reader = new FileReader()
  reader.onload = () => {
    preview.src = reader.result
    reader = undefined
    update()
  }
  reader.onerror = preview.onerror = () => {
    clearImage()
    issue = 'Impossible de joindre l’image.'
    update()
  }
  reader.readAsDataURL(file)
  update()
}

$('#choose-image').onchange = event => {
  attachImage(event.target.files)
  event.target.value = ''
  input.focus()
}
input.addEventListener('paste', event => {
  if (!event.clipboardData?.files.length) return
  event.preventDefault()
  attachImage(event.clipboardData.files)
})
input.addEventListener('dragover', event => {
  if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
})
input.addEventListener('drop', event => {
  if (!event.dataTransfer?.files.length) return
  event.preventDefault()
  attachImage(event.dataTransfer.files)
})

window.addEventListener('message', ({ data }) => {
  if ('theos' in data) {
    state.theos = data.theos
    return renderTheos(data.theos)
  }
  if (data.blockDone) {
    const row = rows.get(data.id)
    const button = data.blockDone === 'copyReply' ? row?.querySelector('.copyReply') :
      row?.querySelectorAll('.code-bar .' + data.blockDone)[data.index]
    if (!button) return
    const title = button.getAttribute('aria-label')
    button.title = t(data.blockDone === 'insertBlock' ? 'Inséré' : 'Copié')
    button.setAttribute('aria-label', button.title)
    button.classList.add('done')
    button.disabled = true
    setTimeout(() => {
      button.title = title
      button.setAttribute('aria-label', title)
      button.classList.remove('done')
      button.disabled = false
    }, 1500)
    return
  }
  if (data.preview) return showThumbnail(data.preview)
  if (data.readResult) {
    const { id, runId, output } = data.readResult
    const row = runs.get(runId)?.steps.get(id)
    if (row?.step.deferredRead && output != null) showRead(row.querySelector('pre'), row.step.readPath, output)
    return
  }
  if (data.locale) return localize(data)
  if (data.paths) return showPaths(data)
  if (data.history) return toggleHistory(data.history, data.fromClock)
  if (data.historyActivity) {
    const { id, busy } = data.historyActivity
    const row = historyPanel.querySelector('[data-thread="' + CSS.escape(id) + '"]')
    if (row) setHistoryActivity(row, busy)
    return
  }
  if (data.queueDraft) {
    closeMenu()
    issue = ''
    const { text, mentions, image } = data.queueDraft
    if (input.textContent && text) input.append('\n\n')
    const refs = new Map(mentions.map(({ id, ...ref }) => [id, ref]))
    let start = 0
    for (const match of text.matchAll(/\[ref\]\(t3-context:\/\/v1\/(?:mention|skill)\/([\w-]+)\)/g)) {
      const ref = refs.get(match[1])
      if (!ref) continue
      input.append(text.slice(start, match.index), mentionToken(ref))
      start = match.index + match[0].length
    }
    input.append(text.slice(start))
    if (image) preview.src = image
    input.focus()
    getSelection().collapse(input, input.childNodes.length)
    input.scrollTop = input.scrollHeight
    return update()
  }
  if (data.reset || data.connection || data.sent) closeHistory()
  if (data.request !== undefined) return suggestions(data)
  if (data.clearAttachment || data.sent || (data.state && state.project && state.project !== data.state.project)) clearImage()
  if (data.clearAttachment) attachment = undefined
  if (data.reset || data.sent || data.connection || data.attachment) closeMenu()
  const follow = main.scrollHeight - main.clientHeight - main.scrollTop < 56
  if (data.connection) {
    connection = document.body.dataset.status = data.connection
    issue = ''
    if (connection !== 'online') state = {}
  }
  if (data.state) {
    if (!state.ready && data.state.ready && document.activeElement === document.body) input.focus()
    if (state.project && state.project !== data.state.project) attachment = undefined
    const previousExpiry = state.modelsExpireAt
    state = data.state
    if (menu?.button === $('#model') && state.modelsExpireAt !== previousExpiry) modelMenu()
  }
  if (data.state || data.connection) {
    renderTheos(state.theos)
    renderQueue()
  }
  if (data.reset || state.running) finishCollapse?.()
  if (data.reset) {
    resizeActivity?.cancel()
    pathRequests.clear()
    thumbnails.disconnect()
    viewer.close()
    lastPrompt = undefined
    rows.clear()
    runs.clear()
    durations.clear()
    recaps.clear()
    steps.replaceChildren()
    toggle.setAttribute('aria-expanded', 'false')
    $('#messages').replaceChildren()
    $('#earlier').hidden = !data.earlier
    issue = ''
  }
  if (typeof data.compactNotice === 'string') {
    issue = data.compactNotice
    account = false
  }
  if (data.error) {
    issue = data.error
    account = data.account
  }
  if (data.directAccount !== undefined) directUser = data.directAccount
  if (data.attachment) {
    attachment = data.attachment
    if (explanation && !input.textContent) input.textContent = t('Explique cette sélection et son rôle dans le projet.')
    explanation = false
    input.focus()
  }
  if (data.resumed) issue = ''
  if (data.sent) {
    issue = ''
    input.replaceChildren()
    attachment = undefined
    input.focus()
  }
  data.messages?.forEach(message => messageRow(message, !data.reset))
  for (const [id, ms] of data.durations || []) durations.set(id, ms)
  if (data.messages || data.state || data.connection) {
    const locked = connection !== 'online' || !state.ready || state.sending || state.running || state.pending || state.queue?.length
    for (const button of main.querySelectorAll('.revert')) button.disabled = Boolean(locked)
  }
  data.activities?.forEach(step => activityRow(step, !data.reset))
  data.summaries?.forEach(changeCard)
  if (data.undone) {
    const undo = recaps.get(data.undone)?.querySelector('.undo')
    if (undo) {
      undo.dataset.available = 'false'
      undo.textContent = t('Annulé')
    }
  }
  placeChanges()
  updateClock(data)
  if (data.activities || data.messages || data.state || data.connection) refreshActivity()
  update()
  if (data.reset || data.sent || ((data.messages || data.state || data.activities || data.summaries) && follow)) main.scrollTop = main.scrollHeight
})

function send(type) {
  if (!canSend[type]) return
  closeMenu()
  issue = ''
  canSend = {}
  $('#send').disabled = true
  const text = [draftText(), attachment?.text].filter(Boolean).join('\n\n')
  vscode.postMessage({ type, target: state.runId, text, image: preview.getAttribute('src') || undefined })
}
$('#project').onclick = () => post('project')
$('#deepaiDirect').onclick = () => directUser ? toggleAccountMenu() : post('deepaiLogin')
$('#switchAccount').onclick = () => { closeAccountMenu(); post('deepaiSwitchAccount') }
$('#signOut').onclick = () => { closeAccountMenu(); post('deepaiSignOut') }
$('#historyButton').onclick = () => post('history')
$('#newThread').onclick = () => post('newThread')
$('#file').onclick = () => { attachment = undefined; update(); input.focus() }
$('#image').onclick = () => { clearImage(); issue = ''; update(); input.focus() }
$('#explain').onclick = () => { explanation = true; post('attach') }
$('#explore').onclick = () => {
  if (!input.textContent) input.textContent = t('Présente la structure de ce projet et les principaux points d’entrée.')
  input.focus()
  update()
}
$('#send').onclick = () => {
  if (state.running) return vscode.postMessage({ type: 'pause', target: state.pauseTarget, resume: false })
  const hasDraft = Boolean(draftText() || attachment?.text || preview.getAttribute('src'))
  if (state.taskPaused && !hasDraft) return vscode.postMessage({ type: 'pause', target: state.pauseTarget, resume: true })
  return send('send')
}
input.onbeforeinput = event => {
  if (state.sending) event.preventDefault()
}
input.oninput = event => {
  if (event.inputType?.startsWith('delete') && input.textContent === '\n') input.replaceChildren()
  update()
  complete()
}
input.onkeydown = event => {
  if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.defaultPrevented) return
  const shortcut = String(state.sendShortcut || 'enter').toLowerCase()
  const modOk = shortcut.includes('ctrl') ? (event.ctrlKey || event.metaKey)
    : shortcut.includes('cmd') || shortcut.includes('meta') ? event.metaKey : true
  if (!modOk) return
  event.preventDefault()
  send(state.running ? (!queueing || event.ctrlKey || event.metaKey ? 'steer' : 'queue') : 'send')
}
update()
post('ready')
