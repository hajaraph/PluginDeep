const vscode = require('vscode')
const { basename, join } = require('node:path')
const { randomBytes } = require('node:crypto')
const { readFileSync } = require('node:fs')
const { markdownFileLink, renderMarkdown } = require('./markdown')
const { projectFiles, fileReference, folderReference, resolveFolderMention, resolveMention } = require('./composer')
const { getToolContext, TOOL_KIND, executeTool, resolveInside } = require('./tools')
const { appendFile, mkdir, readdir, readFile, stat, unlink, writeFile } = require('node:fs/promises')
const { homedir } = require('node:os')
const { SUMMARY_PREFIX, piHomeDir, piSessionsDir, parsePiSession, sessionHeader, newSessionId, piEntry, piUserEntry, piAssistantEntry, piToolResultEntry, titleFromContent } = require('./pi-history')
const { formatSelection } = require('./helpers')
const { DEEPAI_SECRET_KEY, parseAccount, startDeepAISignIn } = require('./deepai-auth')
const { DeepAIClient, defaultEffort, detectMachineFingerprint, effortsForModel, isFreeModel } = require('./deepai-client')
const { compactionFor, loadDesktopSettings } = require('./desktop-settings')
const { loadPluginSettings, savePluginSettings } = require('./plugin-settings')
const { loadMcpServers, mcpFunctionName, McpStdioClient } = require('./mcp-client')
const english = require('./media/en.json')
const DIRECT_MODES = ['approval-required', 'auto', 'auto-accept-edits', 'full-access']

function activate(context) {
  const { window, workspace, commands, env, Uri } = vscode
  const media = Uri.joinPath(context.extensionUri, 'media')
  const locale = /^fr(?:-|$)/i.test(env.language) ? 'fr' : 'en-US'
  const translations = locale === 'fr' ? {} : english
  const t = text => translations[text] ?? text
  let view, directLogin, directClient, directSession, directOutput, fileIndex
  let mcpPromise, mcpClients = new Map(), mcpToolDefs = []
  let generation = 0
  context.subscriptions.push({ dispose: () => directLogin?.cancel() })
  context.subscriptions.push({ dispose: () => closeAllMcp() })

  function register(id, action) {
    context.subscriptions.push(commands.registerCommand('pluginDeep.' + id, action))
  }

  function post(message) {
    view?.webview.postMessage(message)
  }

  function disconnect() {
    generation++
    directSession?.abort?.abort()
    commands.executeCommand('setContext', 'pluginDeep.open', false)
  }

  function currentFolder() {
    const file = window.activeTextEditor?.document.uri
    const folder = (file && workspace.getWorkspaceFolder(file)) || workspace.workspaceFolders?.[0]
    return folder?.uri.scheme === 'file' ? folder.uri.fsPath : undefined
  }

  function openRoot(cwd) {
    if (!cwd || !workspace.isTrusted) return
    const root = Uri.file(cwd)
    return workspace.getWorkspaceFolder(root) && root
  }

  async function openReference(ref, folder) {
    const cwd = currentFolder()
    if (!ref || !cwd || !openRoot(cwd)) return post({ error: 'Ouvrez ce projet dans l’éditeur pour lire ce fichier.' })
    try {
      const file = folder ? await resolveFolderMention(cwd, ref.path) : await resolveMention(cwd, ref.path)
      if (!file || currentFolder() !== cwd || !workspace.isTrusted) return
      if (folder) return commands.executeCommand('revealInExplorer', Uri.file(file))
      const selection = ref.line ? new vscode.Range(ref.line - 1, 0, ref.line - 1, 0) : undefined
      return window.showTextDocument(Uri.file(file), { preview: true, selection })
    } catch {
      // Le fichier peut avoir été déplacé depuis l’envoi.
    }
    post({ error: 'Ce fichier est introuvable ou inaccessible dans ce projet.' })
  }

  async function suggestFiles(query, request) {
    const cwd = currentFolder()
    const root = cwd && openRoot(cwd)
    if (!root) return post({ request, files: [], hint: 'Ouvrez ce projet dans l’éditeur pour rechercher ses fichiers.' })
    if (typeof query !== 'string' || query.length > 2048) return
    if (!fileIndex || fileIndex.cwd !== cwd || Date.now() - fileIndex.time > 10000) {
      fileIndex = {
        cwd, time: Date.now(),
        paths: workspace.findFiles(new vscode.RelativePattern(root, '**/*'), undefined, 30000)
          .then(uris => projectFiles(cwd, uris))
      }
    }
    let files
    try { files = await fileIndex.paths }
    catch {
      fileIndex = undefined
      return post({ request, files: [], hint: 'Recherche de fichiers indisponible. Réessayez.' })
    }
    if (currentFolder() !== cwd || !fileIndex) return
    if (!fileIndex.folders) fileIndex.folders = new Set([...files].flatMap(path => {
      const parts = path.split('/')
      return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
    }))
    const part = query.toLowerCase().replaceAll('\\', '/').replace(/\/+$/, '')
    const rank = path => basename(path).toLowerCase().startsWith(part) ? 0 : 1
    const matches = [...[...files].map(path => ({ path })), ...[...fileIndex.folders].map(path => ({ path, folder: true }))] 
      .filter(item => item.path.toLowerCase().includes(part))
      .sort((a, b) => rank(a.path) - rank(b.path) || a.path.length - b.path.length || a.path.localeCompare(b.path))
    post({ request, files: matches.slice(0, 40).map(item => ({ ...item, absolute: Uri.joinPath(root, item.path).fsPath })) })
  }

  function selection() {
    const editor = window.activeTextEditor
    if (!editor || editor.selection.isEmpty) {
      window.showInformationMessage(t('Sélectionnez du code dans l’éditeur.'))
      return
    }
    const { document, selection } = editor
    const name = basename(document.fileName)
    if (document.offsetAt(selection.end) - document.offsetAt(selection.start) > 80000) {
      window.showWarningMessage(t('Sélection trop longue. Limitez-la à 80 000 caractères.'))
      return
    }
    return { name, text: formatSelection(document, selection, name) }
  }

  async function attach() {
    const attachment = selection()
    if (!attachment) return
    await commands.executeCommand('pluginDeep.chat.focus')
    if (viewReady) post({ attachment })
    else queuedAttachment = attachment
  }

  async function deepaiLogin(autoOpen = true) {
    if (env.remoteName) {
      return window.showErrorMessage(t('Connexion DeepAI directe uniquement dans une fenêtre locale (pas en distant).'))
    }
    if (directLogin) {
      return window.showInformationMessage(t('Connexion DeepAI directe déjà en cours.'))
    }
    const session = startDeepAISignIn()
    directLogin = session
    try {
      const url = await session.ready
      void window.showInformationMessage(t('Ouvrez le navigateur pour vous connecter à DeepAI (Google ou Apple), puis revenez ici.'))
      if (directLogin !== session) return
      if (!await env.openExternal(Uri.parse(url))) throw new Error(t('Le navigateur n’a pas pu être ouvert.'))
      const account = await session.wait()
      if (directLogin !== session) return
      await context.secrets.store(DEEPAI_SECRET_KEY, JSON.stringify(account))
      window.showInformationMessage(
        t('Connecté directement à DeepAI') +
        (account.username ? ' : ' + account.username : '') + ' — ' + t('clé enregistrée dans le stockage sécurisé de VS Code.'))
      post({ directAccount: account.username || '' })
      if (autoOpen) void openDirectPanel()
    } catch (error) {
      if (error?.code !== 'DEEPAI_AUTH_CANCELLED') {
        window.showErrorMessage(t('Connexion directe à DeepAI impossible.') + (error?.message ? ' ' + error.message : ''))
      }
    } finally {
      if (directLogin === session) directLogin = undefined
    }
  }

  async function deepaiStatus() {
    const account = parseAccount(await context.secrets.get(DEEPAI_SECRET_KEY))
    if (!account) {
      const raw = await context.secrets.get(DEEPAI_SECRET_KEY)
      if (raw) await context.secrets.delete(DEEPAI_SECRET_KEY)
      return window.showInformationMessage(t('Aucun compte DeepAI direct enregistré. Lancez « Se connecter directement à DeepAI ».'))
    }
    const date = account.obtainedAt ? new Date(account.obtainedAt).toLocaleDateString(locale) : ''
    return window.showInformationMessage(
      t('Compte DeepAI direct') + ' : ' + (account.username || 'DeepAI') +
      (account.isPro ? ' (Pro)' : '') + (date ? ' — ' + date : '') +
      ' — ' + t('clé enregistrée dans le stockage sécurisé de VS Code.'))
  }

  async function deepaiLogout() {
    directLogin?.cancel()
    directLogin = undefined
    directSession?.abort?.abort()
    directSession = undefined
    directClient?.setApiKey('')
    await context.secrets.delete(DEEPAI_SECRET_KEY)
    post({ directAccount: '', reset: true, connection: 'offline', error: 'Compte DeepAI direct supprimé.' })
    return window.showInformationMessage(t('Compte DeepAI direct supprimé de PluginDeep.'))
  }

  async function deepaiSwitchAccount() {
    directLogin?.cancel()
    directLogin = undefined
    directSession?.abort?.abort()
    directSession = undefined
    await context.secrets.delete(DEEPAI_SECRET_KEY)
    post({ directAccount: '', reset: true, connection: 'connecting' })
    return deepaiLogin()
  }

  async function directAccount() {
    return parseAccount(await context.secrets.get(DEEPAI_SECRET_KEY))
  }

  async function ensureDirectClient() {
    let account = await directAccount()
    if (!account) {
      await deepaiLogin(false)
      account = await directAccount()
      if (!account) return undefined
    }
    if (!directClient) {
      const retry = (await desktopSettings()).pi?.retry || {}
      directClient = new DeepAIClient({
        maxRetries: retry.enabled === false ? 0 : (retry.maxRetries || 0),
        baseDelayMs: retry.baseDelayMs || 1000
      })
      directClient.setMachine(await detectMachineFingerprint().catch(() => ''))
    }
    directClient.setApiKey(account.apiKey)
    return directClient
  }

  function directErrorMessage(error) {
    switch (error?.code) {
      case 'social_login_required': return t('DeepAI exige un compte connecté via Google ou Apple pour l’inférence. Reconnectez-vous avec Google/Apple.')
      case 'network_bound': return t('Quota direct DeepAI atteint pour ce réseau. Réessayez plus tard.')
      case 'check_in_refused': return t('Check-in DeepAI du jour épuisé. La réponse peut venir d’un backend secondaire.')
      case 'lane_version_unsupported': return t('Version DeepAI (lane) refusée. Mettez à jour PluginDeep.')
      case 'machine_required': return t('Empreinte machine introuvable. Définissez DEEPAI_MACHINE_ID puis rouvrez VS Code.')
      case 'auth_required': case 'invalid_api_key': case 'email_unverified':
        return t('Session DeepAI directe invalide. Reconnectez-vous.')
    }
    if (error?.status === 426) return t('Version DeepAI (lane) refusée. Mettez à jour PluginDeep.')
    return error?.message || t('Requête DeepAI directe impossible.')
  }

  function directState() {
    const session = directSession
    const model = session?.model
    const levels = effortsForModel(model)
    return {
      direct: true,
      ready: Boolean(model), loading: false,
      sending: false, running: Boolean(session?.busy), runId: session?.turnId,
      phase: session?.busy ? 'waiting' : undefined,
      model: model?.name || model?.id, provider: t('DeepAI direct'),
      project: currentFolder() ? basename(currentFolder()) : t('DeepAI direct'),
      title: t('DeepAI direct'),
      needsAccount: false, unavailable: false,
      models: (session?.models || []).map(entry => ({
        label: entry.name || entry.id, description: t('DeepAI direct'),
        cost: theosCost(entry),
        instanceId: 'deepai-direct', model: entry.id
      })),
      selected: model ? { instanceId: 'deepai-direct', model: model.id } : undefined,
      levels, effortId: session?.effortId,
      effort: levels.find(level => level.id === session?.effortId)?.label,
      imageHint: model && !modelSupportsImages(model) ? t('Ce modèle ne lit pas les images.') : undefined,
      context: contextUsage(session),
      modes: DIRECT_MODES, mode: session?.mode || pluginSettingsCache?.permissionMode || 'approval-required',
      queue: (session?.pendingQueue || []).map(item => ({
        id: item.id, label: item.text.split('\n')[0].slice(0, 120), editable: true, local: true
      })),
      pauseTarget: session?.busy ? session.turnId : session?.taskPaused ? 'paused' : undefined,
      taskPaused: Boolean(session?.taskPaused),
      sendShortcut: desktopSettingsCache?.client.sendShortcut || 'enter',
      followUpBehavior: desktopSettingsCache?.client.followUpBehavior || 'queue',
      pending: false, submitting: undefined, failure: undefined
    }
  }

  // Remplissage du contexte pour la jauge du webview (utilisé / fenêtre du modèle).
  function contextUsage(session) {
    const model = session?.model
    const window = Number(model?.contextWindow)
    const used = Number(session?.lastUsageInput)
    if (!Number.isFinite(window) || window <= 0 || !Number.isFinite(used) || used <= 0) return undefined
    return { used, window, total: window }
  }

  // Affichage lisible du coût Theos d'un modèle (theosPerRequest / theosPerSecond).
  function theosCost(model) {
    const perRequest = Number.parseFloat(model?.theosPerRequest)
    const parts = []
    if (Number.isFinite(perRequest)) {
      parts.push(perRequest === 0 ? t('Gratuit') : `${perRequest} Theos/requête`)
    }
    const perSecond = model?.theosPerSecond
    if (perSecond && typeof perSecond === 'object') {
      for (const [unit, value] of Object.entries(perSecond)) {
        const number = Number.parseFloat(value)
        if (Number.isFinite(number)) parts.push(`${unit} : ${number} Theos/s`)
      }
    }
    return parts.join(' · ') || undefined
  }

  async function deepaiModels() {
    const clientInstance = await ensureDirectClient()
    if (!clientInstance) return
    let models
    try {
      models = await clientInstance.listModels()
    } catch (error) {
      return window.showErrorMessage(directErrorMessage(error))
    }
    if (!directOutput) {
      directOutput = window.createOutputChannel('PluginDeep Direct')
      context.subscriptions.push(directOutput)
    }
    directOutput.clear()
    directOutput.show(true)
    directOutput.appendLine(`DeepAI direct — ${models.length} modèle(s) (lane ${clientInstance.lane})`)
    for (const model of models) {
      const efforts = effortsForModel(model).map(effort => effort.label).join(', ') || '—'
      directOutput.appendLine(`• ${model.name || model.id} (${model.id}) — contexte ${model.contextWindow || '?'}${isFreeModel(model) ? ' — gratuit' : model.premier ? ' — premier' : ''}${theosCost(model) ? ' — ' + theosCost(model) : ''} — Think : ${efforts}`)
    }
    const picked = await window.showQuickPick(models.map(model => ({
      label: model.name || model.id, description: model.id,
      detail: `${model.contextWindow || '?'} tokens · Think : ${effortsForModel(model).map(effort => effort.label).join(', ') || '—'}${theosCost(model) ? ' · ' + theosCost(model) : ''}`,
      model
    })), { title: t('Modèles DeepAI directs'), placeHolder: t('Choisissez un modèle') })
    if (picked) {
      window.showInformationMessage(`${picked.model.name || picked.model.id} — Think : ${effortsForModel(picked.model).map(effort => effort.label).join(', ') || t('aucun')}`)
    }
  }

  function maxStepsSetting() {
    const value = workspace.getConfiguration('pluginDeep').get('agent.maxSteps', 0)
    const number = Math.floor(Number(value))
    return Number.isFinite(number) && number > 0 ? number : 0
  }

  function piAppendEntry(session, entry) {
    if (!session.piFile || !entry) return
    session.piLastId = entry.id
    if (entry.type === 'message') (session.piMessageIds ||= []).push(entry.id)
    const line = JSON.stringify(entry) + '\n'
    session.piQueue = (session.piQueue || Promise.resolve())
      .then(() => appendFile(session.piFile, line, 'utf8'))
      .catch(() => { session.piFile = undefined })
  }

  async function piEnsureSession(session, root) {
    if (!root || session.piFile) return
    try {
      const dir = piSessionsDir(root)
      await mkdir(dir, { recursive: true })
      const id = newSessionId()
      const stamp = new Date().toISOString()
      const file = join(dir, stamp.replaceAll(':', '-') + '_' + id + '.jsonl')
      await writeFile(file, JSON.stringify(sessionHeader(id, root, stamp)) + '\n', 'utf8')
      session.piFile = file
      session.piLastId = undefined
      session.piMessageIds = []
      piAppendEntry(session, piEntry('model_change', session.piLastId, { provider: 'deepai', modelId: session.model.id }))
      if (session.effortId) {
        piAppendEntry(session, piEntry('thinking_level_change', session.piLastId, { thinkingLevel: session.effortId }))
      }
    } catch { session.piFile = undefined }
  }

  function sameCwd(a, b) {
    const norm = value => String(value || '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
    return norm(a) === norm(b)
  }

  async function loadPiSessionFile(session, dir, name, cwd) {
    const parsed = parsePiSession(await readFile(join(dir, name), 'utf8'))
    if (!parsed || (cwd && !sameCwd(parsed.cwd, cwd))) return false
    const model = session.models.find(entry => entry.id === parsed.modelId)
    if (model) session.model = model
    if (parsed.thinkingLevel &&
      effortsForModel(session.model).some(effort => effort.id === parsed.thinkingLevel)) {
      session.effortId = parsed.thinkingLevel
    }
    session.history = parsed.messages
    session.rows = []
    session.previewImages = new Map()
    for (const message of parsed.messages) {
      if (message.role !== 'user' && message.role !== 'assistant') continue
      if (!message.content && !message.images?.length) continue
      // Le résumé de compaction est un artefact interne : il reste dans l’historique
      // envoyé au modèle mais ne s’affiche pas comme un message de l’utilisateur.
      if (message.role === 'user' && String(message.content || '').startsWith(SUMMARY_PREFIX)) continue
      const id = randomBytes(16).toString('hex')
      const images = (message.images || []).map((image, index) => ({
        id: id + ':' + index, name: 'Image ' + (index + 1)
      }))
      if (message.images?.length) (session.previewImages ||= new Map()).set(id, message.images)
      session.rows.push({
        id, role: message.role, text: message.content,
        markdownHtml: renderMarkdown(message.content, session.blocks, id, false),
        model: message.role === 'assistant' ? (session.model.name || session.model.id) : undefined,
        ...(images.length ? { images } : {})
      })
    }
    session.piFile = join(dir, name)
    session.piLastId = parsed.lastId
    session.piMessageIds = parsed.messageIds
    session.lastUsageInput = parsed.lastUsageInput
    return true
  }

  async function restorePiSession(session, cwd) {
    if (!cwd) return
    try {
      const dir = piSessionsDir(cwd)
      const names = (await readdir(dir)).filter(name => name.endsWith('.jsonl')).sort().reverse()
      for (const name of names.slice(0, 3)) {
        if (await loadPiSessionFile(session, dir, name, cwd)) return
      }
    } catch { /* aucune session pi lisible : on repart de zéro */ }
  }

  async function listPiSessions(cwd) {
    if (!cwd) return []
    const dir = piSessionsDir(cwd)
    let names = []
    try { names = (await readdir(dir)).filter(name => name.endsWith('.jsonl')) } catch { return [] }
    const threads = []
    for (const name of names) {
      try {
        const parsed = parsePiSession(await readFile(join(dir, name), 'utf8'))
        if (!parsed || !sameCwd(parsed.cwd, cwd)) continue
        const firstUser = parsed.messages.find(message => message.role === 'user')
        const file = join(dir, name)
        threads.push({
          id: name,
          title: titleFromContent(firstUser?.content) || t('Nouvelle conversation'),
          updatedAt: (await stat(file)).mtime.toISOString(),
          selected: directSession?.piFile === file,
          busy: Boolean(directSession?.busy && directSession?.piFile === file)
        })
      } catch { /* session illisible ignorée */ }
    }
    return threads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  let desktopSettingsPromise
  let desktopSettingsCache
  let pluginSettingsCache
  async function ensurePluginSettings() {
    pluginSettingsCache ??= await loadPluginSettings()
    return pluginSettingsCache
  }
  void ensurePluginSettings()
  function desktopSettings() {
    desktopSettingsPromise ||= loadDesktopSettings()
      .then(settings => { desktopSettingsCache = settings; return settings })
      .catch(() => { desktopSettingsCache = { client: {}, pi: {} }; return desktopSettingsCache })
    return desktopSettingsPromise
  }
  void desktopSettings()

  async function favoriteModelIds() {
    return (await desktopSettings()).client.favorites || []
  }

  function applyFavoriteOrder(models, ids) {
    if (!ids.length) return models
    const rank = new Map(ids.map((id, index) => [id, index]))
    return [...models].sort((a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length))
  }

  function skillFrontmatter(head, key) {
    const match = head.match(new RegExp('^' + key + ':\\s*(.+)$', 'm'))
    return match ? match[1].trim().replace(/^["']|["']$/g, '') : undefined
  }

  async function loadSkills(cwd) {
    const dirs = []
    if (cwd) dirs.push(join(cwd, '.pi', 'skills'), join(cwd, '.agents', 'skills'))
    dirs.push(join(homedir(), '.agents', 'skills'))
    for (const root of [join(homedir(), '.agents', 'packages'), join(piHomeDir(), 'packages')]) {
      let packages
      try { packages = await readdir(root, { withFileTypes: true }) } catch { continue }
      for (const pkg of packages) if (pkg.isDirectory()) dirs.push(join(root, pkg.name, 'skills'))
    }
    dirs.push(join(piHomeDir(), 'skills'), join(homedir(), '.pi', 'agent', 'skills'))
    const found = new Map()
    for (const dir of dirs) {
      let entries
      try { entries = await readdir(dir, { withFileTypes: true }) } catch { continue }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const skillFile = join(dir, entry.name, 'SKILL.md')
        let head
        try { head = (await readFile(skillFile, 'utf8')).slice(0, 4096) } catch { continue }
        const name = skillFrontmatter(head, 'name') || entry.name
        if (found.has(name)) continue
        found.set(name, {
          name, displayName: name,
          detail: (skillFrontmatter(head, 'description') || '').slice(0, 180),
          local: Boolean(cwd && dir.startsWith(cwd)),
          path: skillFile
        })
      }
    }
    return [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
  }

  async function skillContent(session, name) {
    if (!session.skillsCache) session.skillsCache = await loadSkills(currentFolder()).catch(() => [])
    const skill = session.skillsCache.find(entry => entry.name === name) ||
      session.skillsCache.find(entry => entry.name.toLowerCase() === String(name).toLowerCase())
    if (!skill) return
    if (!skill.content) {
      try { skill.content = await readFile(skill.path, 'utf8') } catch { return }
    }
    return skill
  }

  function dshHomeDir() {
    return join(homedir(), '.deepai-code', 'userdata', 'deepai', 'dsh')
  }

  async function loadAgentsContext(cwd) {
    const paths = []
    const seen = new Set()
    const add = path => {
      const key = path.toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      paths.push(path)
    }
    add(join(homedir(), '.agents', 'AGENTS.md'))
    add(join(piHomeDir(), 'AGENTS.md'))
    add(join(dshHomeDir(), 'AGENTS.md'))
    add(join(homedir(), '.pi', 'agent', 'AGENTS.md'))
    if (cwd) {
      add(join(cwd, 'AGENTS.md'))
      add(join(cwd, '.agents', 'AGENTS.md'))
      add(join(cwd, '.pi', 'AGENTS.md'))
    }
    const parts = []
    let total = 0
    for (const path of paths) {
      let content
      try { content = (await readFile(path, 'utf8')).trim() } catch { continue }
      if (!content) continue
      if (content.length > 20000) content = content.slice(0, 20000) + '\n…[tronqué]'
      if (total + content.length > 60000) break
      total += content.length
      parts.push('<agents-md path="' + path.replaceAll('\\', '/') + '">\n' + content + '\n</agents-md>')
    }
    return parts.join('\n\n')
  }

  async function expandSkillMentions(session, text) {
    if (!text || !session) return text
    const names = []
    for (const match of text.matchAll(/(?:^|\s)[/$]([\p{L}\p{N}][\p{L}\p{N}_.-]*)/gu)) {
      const name = match[1].replace(/[.-]+$/, '')
      if (name && !names.includes(name)) names.push(name)
    }
    if (!names.length) return text
    let body = text
    const leading = text.match(/^[/$]([\p{L}\p{N}][\p{L}\p{N}_.-]*)(?:\s+|$)/u)
    if (leading) {
      const first = await skillContent(session, leading[1].replace(/[.-]+$/, '')).catch(() => undefined)
      if (first) body = text.slice(leading[0].length)
    }
    const blocks = []
    const seenSkills = new Set()
    for (const name of names) {
      const skill = await skillContent(session, name).catch(() => undefined)
      if (!skill || seenSkills.has(skill.name)) continue
      seenSkills.add(skill.name)
      const description = skill.detail ? '\n' + skill.detail : ''
      blocks.push('[Skill: ' + skill.name + '] Chemin : ' + skill.path.replaceAll('\\', '/') +
        description + '\nLis ce fichier avec read_file avant de suivre les instructions du skill.')
    }
    return blocks.length ? blocks.join('\n\n') + '\n\n---\n' + body : text
  }

  async function ensureMcpTools() {
    if (mcpPromise) return mcpPromise
    mcpPromise = (async () => {
      const defs = await loadMcpServers().catch(() => [])
      if (!defs.length) return mcpToolDefs
      const cwd = currentFolder() || homedir()
      const started = await Promise.allSettled(defs.map(async def => {
        const client = new McpStdioClient(def, { cwd })
        const tools = await client.start()
        return { def, client, tools }
      }))
      for (const result of started) {
        if (result.status !== 'fulfilled') continue
        const { def, client, tools } = result.value
        for (const tool of tools) {
          if (!tool?.name) continue
          const fnName = mcpFunctionName(def.name, tool.name)
          if (mcpClients.has(fnName)) continue
          mcpClients.set(fnName, { client, toolName: tool.name })
          mcpToolDefs.push({
            type: 'function',
            function: {
              name: fnName,
              description: (tool.description || tool.name) + ' (MCP ' + def.name + ')',
              parameters: tool.inputSchema && typeof tool.inputSchema === 'object'
                ? tool.inputSchema
                : { type: 'object', properties: {} }
            }
          })
        }
      }
      return mcpToolDefs
    })().catch(() => mcpToolDefs)
    return mcpPromise
  }

  function closeAllMcp() {
    for (const { client } of mcpClients.values()) {
      try { client.close() } catch { /* déjà fermé */ }
    }
    mcpClients.clear()
    mcpToolDefs = []
    mcpPromise = undefined
  }

  async function openDirectPanel() {
    const clientInstance = await ensureDirectClient()
    if (!clientInstance) return
    if (!directSession || (!directSession.pending && !directSession.model)) {
      directSession = { pending: true, models: [], model: undefined, history: [], rows: [], blocks: new Map(), busy: false, pendingQueue: [], taskPaused: false, steerText: undefined }
    }
    await ensurePluginSettings()
    if (DIRECT_MODES.includes(pluginSettingsCache?.permissionMode)) {
      directSession.mode = directSession.mode || pluginSettingsCache.permissionMode
    }
    await commands.executeCommand('pluginDeep.chat.focus')
    disconnect()
    const id = generation
    post({ connection: 'connecting' })
    let models
    try {
      models = await clientInstance.listModels()
    } catch (error) {
      if (generation !== id) return
      directSession = undefined
      post({ connection: 'offline', error: directErrorMessage(error) })
      return window.showErrorMessage(directErrorMessage(error))
    }
    if (generation !== id) return
    if (!models.length) {
      directSession = undefined
      return post({ connection: 'offline', error: t('Aucun modèle DeepAI reçu.') })
    }
    models = applyFavoriteOrder(models, await favoriteModelIds())
    const preferredIds = (await desktopSettings()).client.preferredModelIds || []
    const preferred = preferredIds.map(id => models.find(entry => entry.id === id)).find(Boolean)
    const model = preferred || models.find(entry => entry.reasoning && isFreeModel(entry)) ||
      models.find(entry => entry.reasoning) || models[0]
    directSession = {
      models, model, effortId: defaultEffort(model), mode: 'approval-required',
      history: [], rows: [], blocks: new Map(), busy: false, pendingQueue: [], taskPaused: false, steerText: undefined
    }
    await ensurePluginSettings()
    if (!directSession.mode && DIRECT_MODES.includes(pluginSettingsCache?.permissionMode)) {
      directSession.mode = pluginSettingsCache.permissionMode
    }
    await restorePiSession(directSession, currentFolder())
    void ensureMcpTools().catch(() => [])
    commands.executeCommand('setContext', 'pluginDeep.open', true)
    post({ reset: true, connection: 'online', state: directState(), messages: directSession.rows })
  }

  function setDirectModel(request) {
    const session = directSession
    if (!session?.models || !request || session.busy) return
    const model = session.models.find(entry => entry.id === request.model)
    if (!model) return
    if (request.effort !== undefined &&
      !effortsForModel(model).some(effort => effort.id === request.effort)) return
    session.model = model
    if (request.effort !== undefined) session.effortId = request.effort
    if (!effortsForModel(model).some(effort => effort.id === session.effortId)) {
      session.effortId = defaultEffort(model)
    }
    if (session.piFile) {
      piAppendEntry(session, piEntry('model_change', session.piLastId, { provider: 'deepai', modelId: session.model.id }))
      if (session.effortId) {
        piAppendEntry(session, piEntry('thinking_level_change', session.piLastId, { thinkingLevel: session.effortId }))
      }
    }
    post({ state: directState() })
  }

  function stepFor(name, args, root) {
    const base = { type: 'dynamic_tool', label: name, toolInput: JSON.stringify(args) }
    const relPath = value => {
      try { return resolveInside(root, value).rel } catch { return value }
    }
    switch (name) {
      case 'read_file': return { ...base, type: 'read', toolIcon: 'read', readPath: relPath(args.path) }
      case 'search': return { ...base, type: 'file_search', toolIcon: 'file_search', detail: args.query }
      case 'list_files': return { ...base, type: 'file_search', toolIcon: 'list', detail: args.pattern || args.path }
      case 'write_file': return { ...base, type: 'file_change', toolIcon: 'write', detail: relPath(args.path) }
      case 'edit_file': return { ...base, type: 'file_change', toolIcon: 'edit', detail: relPath(args.path) }
      case 'run_command': return { ...base, type: 'command_execution', toolIcon: 'command_execution', command: args.command, cwd: root }
      default: return { ...base, toolIcon: 'dynamic_tool' }
    }
  }

  // Détecte un modèle qui prétend ne pas voir l’image qui lui a été envoyée en data URL.
  function deniedImage(text) {
    return /(ne\s+vois\s+pas|l['’]?impossible\s+de\s+voir|can(?:no|')t\s+see|don['’]?t\s+see|do\s+not\s+see|unable\s+to\s+see|not\s+able\s+to\s+see|je ne peux pas voir|impossible de lire)/i.test(String(text || '')) &&
      /(image|photo|screenshot|capture|pièce jointe|attachment)/i.test(String(text || ''))
  }

  async function agentSystemPrompt(guidance) {
    const folder = currentFolder()
    const context = await loadAgentsContext(folder).catch(() => '')
    return 'You are Plugin Deep, a coding agent. ' +
      (folder ? `Workspace folder: ${folder}. ` : 'No workspace folder is open, so file tools are unavailable. ') +
      'Use the provided tools to inspect and change workspace files and run commands when the task needs them.\n' +
      (guidance ? guidance + '\n' : '') +
      'Answer briefly, in the user\'s language.' +
      (context ? '\n\nUser/agent instructions from AGENTS.md files (global locations like ~/.agents and the DeepAI Desktop pi/dsh homes first, then the workspace; they apply to this conversation):\n' + context : '')
  }

  function summarizeTool(name, args) {
    let parsed = args
    if (typeof args === 'string') {
      try { parsed = JSON.parse(args) } catch { parsed = {} }
    }
    if (name === 'run_command' && parsed?.command) return '$ ' + parsed.command
    if (parsed?.path) return `${name} ${parsed.path}`
    return name
  }

  async function approveTool(session, name, args) {
    const kind = TOOL_KIND[name] || 'command'
    if (kind === 'read') return true
    const mode = session.mode || pluginSettingsCache?.permissionMode || 'approval-required'
    if (mode === 'full-access') return true
    if (kind === 'write' && (mode === 'auto' || mode === 'auto-accept-edits')) return true
    const allow = t('Autoriser')
    const answer = await window.showWarningMessage(
      t('PluginDeep veut exécuter un outil'),
      { modal: true, detail: summarizeTool(name, args) },
      allow, t('Refuser')
    )
    return answer === allow
  }

  async function maybeCompact(session) {
    try {
      const limits = compactionFor((await desktopSettings()).pi, session.model?.id, session.model?.contextWindow)
      if (!limits || !session.lastUsageInput || session.lastUsageInput < limits.triggerTokens) return
      const history = session.history
      if (history.length < 3) return
      let estimate = 0
      let split = history.length
      for (let i = history.length - 1; i >= 0; i--) {
        const size = Math.ceil(JSON.stringify(history[i].content ?? '').length / 4) + 4
        if (estimate + size > limits.keepRecentTokens && i < history.length - 1) break
        estimate += size
        split = i
      }
      const dropped = history.slice(0, split)
      const kept = history.slice(split)
      if (!dropped.length || !kept.length) return
      const transcript = dropped.map(message =>
        (message.role === 'tool' ? 'outil' : message.role) + ': ' + String(message.content ?? '')
      ).join('\n').slice(0, 60000)
      const result = await directClient.chat({
        model: session.model, effort: undefined, signal: session.abort?.signal,
        messages: [{ role: 'user', content: 'Résume en français, de façon compacte mais fidèle (objectifs, décisions, fichiers modifiés, tâches restantes), cette conversation...\n\n' + transcript }]
      })
      const summary = String(result?.text || '').trim()
      if (!summary) return
      session.history = [{ role: 'user', content: SUMMARY_PREFIX + '\n' + summary }, ...kept]
      const keptIds = (session.piMessageIds || []).slice(split)
      if (session.piFile) {
        const entry = piEntry('compaction', session.piLastId, {
          summary, firstKeptEntryId: keptIds[0] || null,
          tokensBefore: session.lastUsageInput, details: { readFiles: [] }, fromHook: false
        })
        piAppendEntry(session, entry)
        session.piMessageIds = [entry.id, ...keptIds]
      }
      session.lastUsageInput = undefined
      const id = randomBytes(16).toString('hex')
      const note = t('Contexte compacté.') + '\n\n' + summary
      const row = {
        id, role: 'assistant', text: note,
        markdownHtml: renderMarkdown(note, session.blocks, id, false),
        model: session.model.name || session.model.id
      }
      session.rows.push(row)
      post({ messages: [row] })
    } catch { /* la compaction ne doit jamais bloquer l'envoi */ }
  }

  // Pièce jointe du webview : data URL « data:image/png;base64,… » (10 Mo max).
  function parseImageAttachment(value) {
    if (typeof value !== 'string') return []
    const match = value.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/)
    if (!match) return []
    const bytes = Math.floor((match[2].length * 3) / 4)
    if (bytes > 10 * 1024 * 1024) return []
    return [{ name: 'Capture.' + match[1].split('/')[1], mimeType: match[1], data: match[2] }]
  }

  function modelSupportsImages(model) {
    return Array.isArray(model?.input) && model.input.includes('image')
  }

  function findSessionImage(session, id) {
    const [rowId, index] = String(id).split(':')
    return session.previewImages?.get(rowId)?.[Number(index)]
  }

  async function directSend(text, image) {
    const session = directSession
    if (!session?.model || session.busy || !text || !directClient) return
    const images = image ? parseImageAttachment(image) : []
    if (image && !images.length) return post({ error: t('Image invalide. Formats acceptés : PNG, JPEG, WebP ou GIF, 10 Mo maximum.') })
    if (images.length && !modelSupportsImages(session.model)) {
      return post({ error: t('Ce modèle ne lit pas les images. Choisissez un modèle multimodal ou retirez l’image.') })
    }
    session.busy = true
    session.taskPaused = false
    session.abort = new AbortController()
    session.repeatCalls = new Map()
    const historyStart = session.history.length
    const rowsStart = session.rows.length
    const userId = randomBytes(16).toString('hex')
    const userRow = {
      id: userId, role: 'user', text,
      markdownHtml: renderMarkdown(text, session.blocks, userId, false), sentAt: Date.now(),
      ...(images.length ? {
        images: images.map((item, index) => ({ id: userId + ':' + index, name: item.name }))
      } : {})
    }
    const root = currentFolder()
    const apiText = await expandSkillMentions(session, text).catch(() => text)
    // Le texte affiché et enregistré reste le texte de l’utilisateur : l’instruction image
    // n’est ajoutée qu’à la requête envoyée au modèle.
    const userText = apiText
    session.rows.push(userRow)
    const apiImages = images.map(({ data, mimeType }) => ({ type: 'image', data, mimeType }))
    if (apiImages.length) (session.previewImages ||= new Map()).set(userId, apiImages)
    session.history.push(apiImages.length ? { role: 'user', content: userText, images: apiImages } : { role: 'user', content: apiText })
    post({ sent: true, state: directState(), messages: [userRow] })
    await piEnsureSession(session, root)
    if (session.piFile) piAppendEntry(session, piUserEntry(session.piLastId, userText, apiImages))
    const turnId = randomBytes(16).toString('hex')
    session.turnId = turnId
    const turnStart = Date.now()
    await maybeCompact(session)
    const [mcpDefs, localTools] = await Promise.all([
      ensureMcpTools().catch(() => mcpToolDefs),
      root ? getToolContext() : { defs: [] }
    ])
    const apiMessages = [{ role: 'system', content: await agentSystemPrompt(localTools.guidance) }, ...session.history]
    if (apiImages.length) {
      const last = apiMessages[apiMessages.length - 1]
      apiMessages[apiMessages.length - 1] = {
        ...last,
        content: String(last.content || '') + '\n\n' + t('Lis directement l’image jointe, sans chercher de fichier ni lancer de script ou d’outil pour la lire. Si tu ne vois pas l’image, signale-le.')
      }
    }
    let failure
    let lastRow
    let toolOrdinal = 0
    let reasoningOrdinal = 0
    let lastReasoning
    const stepLimit = maxStepsSetting()
    try {
      for (let round = 0; stepLimit <= 0 || round < stepLimit; round++) {
        if (session.abort.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
        if (session.steerText) {
          const steer = session.steerText
          session.steerText = undefined
          const steerId = randomBytes(16).toString('hex')
          const steerRow = {
            id: steerId, role: 'user', text: steer,
            markdownHtml: renderMarkdown(steer, session.blocks, steerId, false), sentAt: Date.now()
          }
          const steerApi = await expandSkillMentions(session, steer).catch(() => steer)
          session.rows.push(steerRow)
          session.history.push({ role: 'user', content: steerApi })
          apiMessages.push({ role: 'user', content: steerApi })
          if (session.piFile) piAppendEntry(session, piUserEntry(session.piLastId, steerApi))
          post({ messages: [steerRow] })
        }
        const assistantId = randomBytes(16).toString('hex')
        const assistantRow = {
          id: assistantId, role: 'assistant', text: '', markdownHtml: '', streaming: true,
          model: session.model.name || session.model.id, runId: turnId
        }
        session.rows.push(assistantRow)
        lastRow = assistantRow
        post({ state: directState(), messages: [assistantRow] })
        let output = ''
        let last = 0
        // Le raisonnement du modèle apparaît comme une étape « Réflexion »
        // dans le fil d’activité, au-dessus des outils du tour.
        const reasoningId = assistantId + ':reasoning'
        const reasoningStepOrdinal = --reasoningOrdinal
        let reasoning = ''
        let reasoningShown = false
        let reasoningLast = 0
        const showReasoning = (status, done) => {
          const detail = reasoning.length > 300 ? reasoning.slice(0, 300) + '…' : reasoning
          lastReasoning = { id: reasoningId, ordinal: reasoningStepOrdinal, detail }
          post({ activities: [{
            id: reasoningId, runId: turnId, ordinal: reasoningStepOrdinal,
            type: 'reasoning', label: 'Réflexion', detail,
            status: done ? 'completed' : status
          }] })
        }
        const result = await directClient.chat({
          model: session.model, effort: session.effortId, messages: apiMessages,
          tools: [...localTools.defs, ...mcpDefs], signal: session.abort.signal,
          onReasoning: delta => {
            reasoning += delta
            const now = Date.now()
            if (!reasoningShown) {
              reasoningShown = true
              showReasoning('running', false)
            } else if (now - reasoningLast >= 600) {
              reasoningLast = now
              showReasoning('running', false)
            }
          },
          onText: delta => {
            output += delta
            const now = Date.now()
            if (now - last >= 80) {
              last = now
              assistantRow.text = output
              assistantRow.markdownHtml = renderMarkdown(output, session.blocks, assistantId, true)
              post({ messages: [{ ...assistantRow }] })
            }
          }
        })
        output = result.text || output
        if (reasoningShown) showReasoning('completed', true)
        session.lastUsageInput = result.usage?.prompt_tokens || session.lastUsageInput
        post({ state: directState() })
        assistantRow.text = output
        assistantRow.markdownHtml = renderMarkdown(output, session.blocks, assistantId, false)
        assistantRow.streaming = false
        const calls = (result.toolCalls || []).filter(call => call.name)
        if (!calls.length) {
          if (apiImages.length && !session.imageRetried && deniedImage(output)) {
            session.imageRetried = true
            assistantRow.text = ''
            assistantRow.markdownHtml = ''
            post({ messages: [{ ...assistantRow }] })
            apiMessages.push({
              role: 'user',
              content: t('L’image est bien jointe à ce message sous forme de data URL (bloc image). Regarde-la directement : décris ce qu’elle montre et réponds à la demande, sans dire que tu ne la vois pas.')
            })
            continue
          }
          session.imageRetried = false
          if (session.piFile) {
            piAppendEntry(session, piAssistantEntry(session.piLastId, {
              text: output, reasoning: result.reasoning || '', toolCalls: [],
              modelId: session.model.id, thinkingLevel: session.effortId,
              usage: result.usage, stopReason: 'stop'
            }))
          }
          if (output) session.history.push({ role: 'assistant', content: output })
          post({ messages: [{ ...assistantRow }] })
          break
        }
        const toolCalls = calls.map(call => ({
          id: call.id || 'call_' + randomBytes(8).toString('hex'),
          type: 'function',
          function: { name: call.name, arguments: call.arguments || '{}' }
        }))
        // Garde-fou anti-tournant : le même appel d'outil répété 3 fois dans le tour courant
        // recadre le modèle. On ne lui demande jamais d’arrêter la tâche, seulement de changer d’approche.
        let repeated = 0
        for (const call of calls) {
          const key = call.name + '\u0000' + (call.arguments || '{}')
          const hits = (session.repeatCalls ||= new Map())
          const count = (hits.get(key) || 0) + 1
          hits.set(key, count)
          if (count >= 3) repeated++
        }
        if (repeated) {
          // Rappel de la demande initiale : sans elle le modèle conclut qu’aucune tâche n’a été formulée.
          const firstAsk = session.history.find(message =>
            message.role === 'user' && typeof message.content === 'string' &&
            message.content.trim() && !message.content.startsWith(SUMMARY_PREFIX))
          const original = firstAsk ? '\n' + t('Demande initiale de l’utilisateur :') + ' ' + firstAsk.content.trim().slice(0, 600) : ''
          apiMessages.push({
            role: 'user',
            content: t('Tu as répété le même appel d’outil sans résultat nouveau. Change d’approche : ne répète pas cet appel, utilise un autre outil ou des paramètres différents (par exemple list_files avec un pattern, ou search), puis continue jusqu’à accomplir la demande initiale.') + original
          })
          session.repeatCalls = new Map()
        }
        const assistantMessage = { role: 'assistant', content: output, tool_calls: toolCalls }
        if (result.reasoning) assistantMessage.reasoning_content = result.reasoning
        apiMessages.push(assistantMessage)
        session.history.push(assistantMessage)
        if (session.piFile) {
          piAppendEntry(session, piAssistantEntry(session.piLastId, {
            text: output, reasoning: result.reasoning || '', toolCalls: calls,
            modelId: session.model.id, thinkingLevel: session.effortId,
            usage: result.usage, stopReason: 'toolUse'
          }))
        }
        for (let i = 0; i < calls.length; i++) {
          const call = calls[i]
          let args = {}
          try { args = JSON.parse(call.arguments || '{}') } catch { args = {} }
          const ordinal = toolOrdinal++
          const step = {
            id: turnId + ':' + ordinal, runId: turnId, ordinal,
            ...stepFor(call.name, args, root)
          }
          if (step.type === 'file_change' && typeof args.path === 'string') {
            (session.stepPaths ||= {})[step.id] = step.detail || args.path
          }
          post({ activities: [{ ...step, status: 'running' }] })
          const toolStart = Date.now()
          let content
          let status = 'completed'
          const extra = {}
          if (session.abort.signal.aborted) {
            content = 'Interrompu par l’utilisateur.'
            status = 'interrupted'
          } else if (!await approveTool(session, call.name, args)) {
            content = 'Refusé par l’utilisateur.'
            status = 'cancelled'
          } else {
            const mcp = mcpClients.get(call.name)
            content = mcp
              ? await mcp.client.callTool(mcp.toolName, args, session.abort.signal).catch(error => 'Erreur (' + call.name + ') : ' + error.message)
              : await executeTool(call.name, args, root, session.abort.signal)
            if (call.name === 'run_command') {
              const match = content.match(/^\[code (\S+)\]/)
              if (match && /^\d+$/.test(match[1])) extra.exitCode = Number(match[1])
              extra.output = content.replace(/^\[code [^\]]*\]\n?/, '')
              if (extra.exitCode !== 0) status = 'failed'
            } else if (call.name === 'read_file' && !content.startsWith('Erreur (')) {
              extra.readOutput = content
              if (content.startsWith('Erreur (')) status = 'failed'
            } else {
              extra.output = content
              if (content.startsWith('Erreur (')) status = 'failed'
            }
          }
          if (extra.output === undefined && extra.readOutput === undefined) extra.output = content
          post({ activities: [{ ...step, status, ...extra }] })
          if (session.piFile) {
            piAppendEntry(session, piToolResultEntry(session.piLastId, toolCalls[i].id, call.name, content, status !== 'completed', Date.now() - toolStart))
          }
          const toolMessage = { role: 'tool', tool_call_id: toolCalls[i].id, content }
          apiMessages.push(toolMessage)
          session.history.push(toolMessage)
        }
        post({ messages: [{ ...assistantRow }] })
        if (stepLimit > 0 && round === stepLimit - 1) {
          const note = t('Limite d’étapes atteinte ({n}).').replace('{n}', String(stepLimit))
          const noteRow = {
            id: randomBytes(16).toString('hex'), role: 'assistant', text: note,
            markdownHtml: renderMarkdown(note, session.blocks, turnId + 'note', false),
            model: session.model.name || session.model.id, runId: turnId, sentAt: Date.now()
          }
          session.rows.push(noteRow)
          session.history.push({ role: 'assistant', content: note })
          if (session.piFile) {
            piAppendEntry(session, piAssistantEntry(session.piLastId, {
              text: note, toolCalls: [], modelId: session.model.id,
              thinkingLevel: session.effortId, stopReason: 'stop'
            }))
          }
          post({ messages: [noteRow] })
        }
      }
    } catch (error) {
      if (session.abort.signal.aborted || error?.name === 'AbortError') {
        if (lastRow && lastReasoning) {
          post({ activities: [{ ...lastReasoning, runId: session.turnId, type: 'reasoning', label: 'Réflexion', status: 'completed' }] })
        }
        if (lastRow) {
          lastRow.streaming = false
          if (!lastRow.text) lastRow.text = t('Génération interrompue.')
          lastRow.markdownHtml = renderMarkdown(lastRow.text, session.blocks, lastRow.id, false)
          post({ messages: [{ ...lastRow }] })
        }
      } else {
        failure = directErrorMessage(error)
        session.history.length = historyStart
        session.rows.length = rowsStart
      }
    }
    session.busy = false
    session.abort = undefined
    if (failure) post({ reset: true, error: failure, state: directState(), messages: session.rows })
    else post({ state: directState(), durations: [[turnId, Date.now() - turnStart]] })
    if (!failure && !session.taskPaused && session.pendingQueue?.length) {
      const next = session.pendingQueue.shift()
      return directSend(next.text)
    }
  }

  async function receive(data) {
    if (!data || typeof data.type !== 'string') return
    switch (data.type) {
      case 'ready': {
        if (viewReady) return
        viewReady = true
        post({ locale, translations })
        if (queuedAttachment) post({ attachment: queuedAttachment })
        queuedAttachment = undefined
        const account = await directAccount()
        post({ directAccount: account?.username || '' })
        if (directSession?.pending) return
        if (directSession?.model) {
          commands.executeCommand('setContext', 'pluginDeep.open', true)
          return post({ reset: true, connection: 'online', state: directState(), messages: directSession.rows || [] })
        }
        if (!account) {
          return post({ connection: 'offline', error: t('Connectez-vous à DeepAI pour commencer.') })
        }
        return openDirectPanel()
      }
      case 'deepaiLogin': return deepaiLogin()
      case 'deepaiSwitchAccount': return deepaiSwitchAccount()
      case 'deepaiSignOut': return deepaiLogout()
      case 'deepaiOpenDirect': return openDirectPanel()
      case 'deepaiModels': return deepaiModels()
      case 'reconnect':
        if (directSession?.model) {
          return post({ reset: true, connection: 'online', state: directState(), messages: directSession.rows || [] })
        }
        return openDirectPanel()
      case 'attach': return attach()
      case 'previewImage': {
        const session = directSession
        if (!session || typeof data.text !== 'string') return
        const image = findSessionImage(session, data.text)
        if (!image?.data || !image?.mimeType) return post({ preview: { id: data.text } })
        return post({ preview: {
          id: data.text, dataUrl: 'data:' + image.mimeType + ';base64,' + image.data
        } })
      }
      case 'model': return setDirectModel(data.text)
      case 'mode': {
        const session = directSession
        if (!session?.model || session.busy || !DIRECT_MODES.includes(data.text) || session.mode === data.text) return
        session.mode = data.text
        pluginSettingsCache = await savePluginSettings({ permissionMode: data.text }) || pluginSettingsCache
        return post({ state: directState() })
      }
      case 'files': return suggestFiles(data.text, data.request)
      case 'openPath': {
        const cwd = currentFolder()
        const ref = cwd && (data.folder ? folderReference(cwd, data.text) : fileReference(cwd, data.text))
        if (ref) return openReference(ref, Boolean(data.folder || ref.folder))
        return post({ error: 'Ce fichier est introuvable ou inaccessible dans ce projet.' })
      }
      case 'resolvePaths': {
        const cwd = currentFolder()
        if (!Array.isArray(data.text) || data.text.length > 100 || !Number.isInteger(data.requestId)) return
        if (!cwd || !openRoot(cwd)) return post({ paths: [], requestId: data.requestId })
        const paths = await Promise.all(data.text.map(async value => {
          if (/[\/]$/.test(value)) {
            const ref = folderReference(cwd, value)
            if (!ref) return
            const absolute = await resolveFolderMention(cwd, ref.path).catch(() => undefined)
            if (absolute) return { value, path: ref.path, absolute, folder: true }
            return
          }
          const ref = fileReference(cwd, value)
          if (!ref) return
          const absolute = await resolveMention(cwd, ref.path).catch(() => undefined)
          if (absolute) return { value, path: ref.path, absolute, line: ref.line }
        }))
        if (currentFolder() === cwd) post({ paths: paths.filter(Boolean), requestId: data.requestId })
        return
      }
      case 'copyReply': {
        const text = directSession?.rows.find(row => row.id === data.id)?.text
        if (!text || !workspace.isTrusted) return
        await env.clipboard.writeText(text)
        return post({ blockDone: data.type, id: data.id })
      }
      case 'copyBlock': case 'insertBlock': {
        if (!workspace.isTrusted || !Number.isInteger(data.index)) return
        const text = directSession?.blocks.get(data.id)?.[data.index]
        if (!text) return
        if (data.type === 'copyBlock') await env.clipboard.writeText(text)
        else {
          const editor = window.activeTextEditor
          if (editor && (editor.document.isUntitled || workspace.getWorkspaceFolder(editor.document.uri))) {
            if (!await editor.edit(edit => edit.insert(editor.selection.active, text))) {
              return post({ error: 'Impossible d’insérer le bloc dans cet éditeur.' })
            }
          } else await window.showTextDocument(await workspace.openTextDocument({ content: text }))
        }
        return post({ blockDone: data.type, id: data.id, index: data.index })
      }
      case 'openStep': {
        const rel = directSession?.stepPaths?.[data.id]
        const cwd = currentFolder()
        const ref = cwd && rel && fileReference(cwd, rel)
        if (ref) return openReference(ref, Boolean(ref.folder))
        return post({ error: 'Ce fichier est introuvable ou inaccessible dans ce projet.' })
      }
      case 'commands': {
        const session = directSession
        if (!session) return post({ request: data.request, catalog: { skills: [], commands: [], tools: [] }, editor: [] })
        if (!session.skillsCache) session.skillsCache = await loadSkills(currentFolder()).catch(() => [])
        const showSkills = (await desktopSettings()).client.showSkillsInSlashMenu !== false
        const skills = showSkills ? session.skillsCache.map(({ content, ...skill }) => skill) : []
        const mcpDefs = await ensureMcpTools().catch(() => mcpToolDefs)
        return post({ request: data.request, catalog: { skills, commands: [], tools: mcpDefs.map(def => def.function.name) }, editor: [] })
      }
      case 'link': {
        if (typeof data.text !== 'string' || data.text.length > 4096) return
        const ref = markdownFileLink(data.text)
        if (ref) return openReference(ref, Boolean(ref.folder))
        let target
        try { target = Uri.parse(data.text) } catch { return }
        if (!['http', 'https', 'mailto'].includes(target.scheme)) return
        return env.openExternal(target)
      }
      case 'stop': {
        const session = directSession
        if (!session) return
        session.pendingQueue = []
        session.steerText = undefined
        session.taskPaused = false
        session.abort?.abort()
        return post({ state: directState() })
      }
      case 'pause': {
        const session = directSession
        if (!session) return
        if (data.resume) {
          session.taskPaused = false
          const next = session.pendingQueue?.shift()
          if (next) return directSend(next.text)
          return post({ state: directState() })
        }
        if (session.busy) {
          session.taskPaused = true
          session.abort?.abort()
        }
        return
      }
      case 'queueAction': {
        const session = directSession
        if (!session) return
        session.pendingQueue ||= []
        const index = session.pendingQueue.findIndex(item => item.id === data.id)
        if (index < 0) return post({ state: directState() })
        const [item] = session.pendingQueue.splice(index, 1)
        if (data.action === 'cancel') return post({ state: directState() })
        if (data.action === 'edit') {
          post({ queueDraft: { text: item.text, mentions: [] }, state: directState() })
          return
        }
        if (data.action === 'steer') {
          if (session.busy) {
            session.steerText = session.steerText ? session.steerText + '\n' + item.text : item.text
            return post({ state: directState() })
          }
          return directSend(item.text)
        }
        if (data.action === 'release') return directSend(item.text)
        return post({ state: directState() })
      }
      case 'newThread': {
        const session = directSession
        if (!session) return
        if (session.busy) session.abort?.abort()
        session.pendingQueue = []
        session.steerText = undefined
        session.taskPaused = false
        session.history = []
        session.rows = []
        session.blocks = new Map()
        session.piFile = undefined
        session.piLastId = undefined
        session.piMessageIds = []
        session.lastUsageInput = undefined
        session.turnId = undefined
        if (DIRECT_MODES.includes(pluginSettingsCache?.permissionMode)) {
          session.mode = pluginSettingsCache.permissionMode
        }
        return post({ reset: true, state: directState(), messages: session.rows })
      }
      case 'history': {
        const threads = await listPiSessions(currentFolder())
        return post({ history: threads, fromClock: true })
      }
      case 'selectThread': {
        const session = directSession
        const cwd = currentFolder()
        if (!session || !cwd || typeof data.text !== 'string' || !/^[\w.-]+\.jsonl$/.test(data.text)) return
        if (session.busy) session.abort?.abort()
        session.pendingQueue = []
        session.steerText = undefined
        session.taskPaused = false
        session.history = []
        session.rows = []
        session.blocks = new Map()
        session.piFile = undefined
        session.piLastId = undefined
        await loadPiSessionFile(session, piSessionsDir(cwd), data.text, cwd).catch(() => false)
        return post({ reset: true, state: directState(), messages: session.rows })
      }
      case 'confirmDelete': {
        const session = directSession
        const cwd = currentFolder()
        if (!cwd || typeof data.text !== 'string' || !/^[\w.-]+\.jsonl$/.test(data.text)) return
        const file = join(piSessionsDir(cwd), data.text)
        try { await unlink(file) } catch { return }
        if (session?.piFile === file) {
          if (session.busy) session.abort?.abort()
          session.pendingQueue = []
          session.steerText = undefined
          session.taskPaused = false
          session.history = []
          session.rows = []
          session.blocks = new Map()
          session.piFile = undefined
          session.piLastId = undefined
          return post({ reset: true, state: directState(), messages: session.rows })
        }
        return post({ state: directState() })
      }
      case 'send': case 'queue': case 'steer': {
        if (!directSession || typeof data.text !== 'string') return
        if (data.text.length > 100000) return post({ error: 'Le message dépasse 100 000 caractères.' })
        const text = data.text.trim()
        if (!text) return
        if (directSession.busy) {
          if (data.type === 'steer') {
            directSession.steerText = directSession.steerText ? directSession.steerText + '\n' + text : text
            return post({ sent: true, state: directState() })
          }
          directSession.pendingQueue ||= []
          directSession.pendingQueue.push({ id: randomBytes(16).toString('hex'), text })
          return post({ sent: true, state: directState() })
        }
        if (data.type === 'queue' && directSession.taskPaused) {
          directSession.pendingQueue ||= []
          directSession.pendingQueue.push({ id: randomBytes(16).toString('hex'), text })
          return post({ sent: true, state: directState() })
        }
        return directSend(text, data.image)
      }
    }
  }

  let viewReady = false, queuedAttachment
  context.subscriptions.push({ dispose: disconnect }, window.registerWebviewViewProvider('pluginDeep.chat', {
    resolveWebviewView(current) {
      view = current
      viewReady = false
      const web = current.webview
      web.options = { enableScripts: true, localResourceRoots: [media] }
      const nonce = randomBytes(18).toString('base64')
      const asset = name => web.asWebviewUri(Uri.joinPath(media, name)).toString()
      const listener = web.onDidReceiveMessage(data => {
        receive(data).catch(() => post({ error: 'Action refusée ou interrompue. Vérifiez la conversation avant de réessayer.' }))
      })
      current.onDidDispose(() => {
        listener.dispose()
        if (view === current) {
          view = undefined
          viewReady = false
          disconnect()
        }
      })
      web.html = readFileSync(Uri.joinPath(media, 'chat.html').fsPath, 'utf8')
        .replaceAll('NONCE', nonce).replace('STYLE_URI', asset('chat.css'))
        .replace('SCRIPT_URI', asset('chat.js')).replace('CSP_SOURCE', web.cspSource)
    }
  }, { webviewOptions: { retainContextWhenHidden: true } }))

  register('attach', attach)
  register('copy', async () => {
    const snippet = selection()
    if (snippet) await env.clipboard.writeText(snippet.text)
  })
  register('deepaiLogin', deepaiLogin)
  register('deepaiStatus', deepaiStatus)
  register('deepaiLogout', deepaiLogout)
  register('deepaiOpenDirect', openDirectPanel)
  register('deepaiModels', deepaiModels)
  register('chatOpen', () => commands.executeCommand('pluginDeep.chat.focus'))
}

module.exports = { activate }
