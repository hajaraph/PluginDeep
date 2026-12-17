import * as vscode from 'vscode'
import { basename, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { appendFile, mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import type { ApiMessage, ImageAttachment, UpstreamModel } from './types.ts'
import { markdownFileLink, renderMarkdown, streamingRenderer } from './shared/markdown.ts'
import { reviewHtml } from './shared/review.ts'
import { TaskReview, reviewFile, reviewSummary, type FileReview } from './agent/review.ts'
import { projectFiles, fileReference, folderReference, resolveFolderMention, resolveMention, type FileReference } from './shared/composer.ts'
import { commandArgs, getShellContext } from './agent/native-shell.ts'
import { FILE_TOOLS, viewAttachmentTool } from './agent/tool-schema.ts'
import { executeTool, normalizeArgs, resolveInside } from './agent/tools.ts'
import { inspectionDefinitions, isProjectOverview, replyText, ToolProgress } from './agent/tool-turn.ts'
import { searchWeb, webSearchTool, type WebSource } from './agent/web-search.ts'
import { messagesForModel, selectModel, type ModelSelection } from './agent/conversation.ts'
import { planCompaction, projectedUsage, summarizeHistory, type CompactionProgress } from './agent/compaction.ts'
import { parseImage } from './agent/file-content.ts'
import { contextReading, tokenUsage, SUMMARY_PREFIX, piSessionsDir, parsePiSession, sessionHeader, newSessionId, piEntry, piUserEntry, piAssistantEntry, piToolResultEntry, titleFromContent, type PiEntry, type ContextReading } from './agent/pi-history.ts'
import { profileForModel, loadAgentsContext, loadSkills, skillCatalog, expandSkillMentions, skillTool, loadSkillBlock, type Profile, type SkillEntry } from './agent/agent-context.ts'
import { formatSelection } from './shared/helpers.ts'
import { DEEPAI_SECRET_KEY, parseAccount, startDeepAISignIn, type DeepAIAccount, type SignInSession } from './deepai/deepai-auth.ts'
import { thinkActivity, type ThinkStep } from './agent/think-activity.ts'
import { ModelCatalog } from './deepai/model-catalog.ts'
import { CHECK_IN_MIN_INTERVAL_MS, DeepAIClient, defaultEffort, detectMachineFingerprint, effortsForModel, imagesSupported, isFreeModel } from './deepai/deepai-client.ts'
import { compactionFor, loadDesktopSettings } from './config/desktop-settings.ts'
import { DIRECT_MODES, loadPermissions, permissionMode, savePluginSettings, type DirectMode } from './config/plugin-settings.ts'
import { connectMcp, mcpTurn, mentionsMcp, type McpConnection, type McpToolEntry } from './agent/mcp-client.ts'
import english from '../media/en.json'
import { Sandbox } from './validation/sandbox.ts'
import { ValidationCycle, inspectProject } from './validation/project.ts'
import { isolatedTools, toolPolicy, usesSandbox, validationTools, validationNames, validate } from './validation/tools.ts'
import { checkModel } from './validation/model-check.ts'
interface MessageRow {
  id: string
  role: 'user' | 'assistant'
  text: string
  markdownHtml: string
  model?: string
  runId?: string
  sentAt?: number
  streaming?: boolean
  images?: Array<{ id: string; name: string }>
}
interface QueueItem { id: string; text: string; image?: ImageAttachment }
interface ThreadInfo { id: string; title: string; updatedAt: string }
interface HistoryItem extends ThreadInfo { selected: boolean; busy: boolean; pending: boolean }
interface DirectSession {
  thread?: ThreadInfo & { root?: string }
  activities?: Map<string, ToolActivity | ThinkStep>
  durations?: Map<string, number>
  failure?: string
  sandbox?: Sandbox
  sandboxOnly?: boolean
  pending?: boolean
  models: UpstreamModel[]
  model?: UpstreamModel
  effortId?: string
  nextModel?: ModelSelection
  mode?: DirectMode
  history: ApiMessage[]
  rows: MessageRow[]
  blocks: Map<string, string[]>
  busy: boolean
  pendingQueue: QueueItem[]
  taskPaused: boolean
  approval?: {
    request: { id: string; title: string; target: string; detail: string }
    decide(allow: boolean): void
  }
  resumeAfterPause?: QueueItem
  steers?: QueueItem[]
  abort?: AbortController
  turnId?: string
  piFile?: string
  piLastId?: string
  piMessageIds?: string[]
  piQueue?: Promise<void>
  lastUsage?: ContextReading
  compacting?: CompactionProgress
  compactRequested?: boolean
  compactionFailed?: boolean
  attachments?: ImageAttachment[]
  skillsCache?: Promise<SkillEntry[]>
  skillsKey?: string
  stepPaths?: Record<string, string>
  reviews?: Map<string, FileReview[]>
}
interface FileIndex { cwd: string; time: number; paths: Promise<Set<string>>; folders?: Set<string> }
interface DirectError extends Error { code?: string; status?: number; refreshAt?: Date }
interface ToolArguments extends Record<string, unknown> {
  path?: string
  query?: string
  pattern?: string
  command?: string
  name?: string
  uri?: string
  server?: string
  cursor?: string
}
interface ToolActivity {
  image?: ImageAttachment
  sources?: WebSource[]
  id: string
  runId: string
  ordinal: number
  type: string
  label: string
  toolInput: string
  status?: string
  detail?: string
  readPath?: string
  command?: string
  cwd?: string
  toolIcon?: string
  exitCode?: number
  output?: string
  readOutput?: string
}
interface WebviewMessage extends Record<string, unknown> {
  type?: string
  id?: string
  text?: unknown
  image?: string
  request?: unknown
  requestId?: number
  action?: string
  folder?: boolean
  resume?: boolean
  index?: number
}

export function activate(context: vscode.ExtensionContext): void {
  const { window, workspace, commands, env, Uri } = vscode
  const media = Uri.joinPath(context.extensionUri, 'media')
  const webviewAssets = Uri.joinPath(context.extensionUri, 'dist', 'webview')
  const locale = /^fr(?:-|$)/i.test(env.language) ? 'fr' : 'en-US'
  const costFormat = new Intl.NumberFormat(locale, { maximumSignificantDigits: 17 })
  const translations: Record<string, string> = locale === 'fr' ? {} : english
  const t = (text: string): string => translations[text] ?? text
  let view: vscode.WebviewView | undefined
  let directLogin: SignInSession | undefined
  let directClient: DeepAIClient | undefined
  let theosTimer: ReturnType<typeof setTimeout> | undefined
  let modelCatalog: InstanceType<typeof ModelCatalog> | undefined
  let directSession: DirectSession | undefined
  const background = new Set<DirectSession>()
  let directOutput: vscode.OutputChannel | undefined
  let fileIndex: FileIndex | undefined
  const mcpCatalogs = new Map<string, Promise<McpConnection>>()
  let generation = 0
  context.subscriptions.push({ dispose: () => directLogin?.cancel() })
  context.subscriptions.push({ dispose: () => closeAllMcp() })
  context.subscriptions.push(workspace.onDidSaveTextDocument(document => {
    const name = basename(document.uri.fsPath)
    if (name === 'mcp.json') void closeAllMcp()
    if (name.endsWith('.md')) {
      for (const session of openSessions()) session.skillsCache = undefined
    }
  }))

  function register<Args extends unknown[]>(id: string, action: (...args: Args) => unknown): void {
    context.subscriptions.push(commands.registerCommand('pluginDeep.' + id, (...args: unknown[]) => action(...args as Args)))
  }

  function post(message: unknown): void {
    view?.webview.postMessage(message)
  }

  function openSessions(): DirectSession[] {
    return directSession ? [directSession, ...background] : [...background]
  }

  function isOpen(session: DirectSession): boolean {
    return session === directSession || background.has(session)
  }

  function postTo(session: DirectSession, message: object): void {
    if (session === directSession) post(message)
  }

  function updateSession(session: DirectSession, changes: object = {}): void {
    if (session === directSession) post({ ...changes, state: directState() })
  }

  function recordActivity(session: DirectSession, step: ToolActivity | ThinkStep): void {
    (session.activities ??= new Map()).set(step.id, step)
    postTo(session, { activities: [step] })
  }

  function historyActivity(session: DirectSession): void {
    if (!session.thread || !isOpen(session)) return
    post({ historyActivity: { id: session.thread.id, busy: session.busy, pending: Boolean(session.approval) } })
  }

  function showSession(session: DirectSession): void {
    if (session !== directSession) return
    updateSession(session, {
      reset: true, connection: 'online', messages: session.rows, summaries: reviewCards(session),
      activities: Array.from(session.activities?.values() ?? []), durations: Array.from(session.durations ?? []),
      error: session.failure
    })
  }

  function reviewCards(session: DirectSession) {
    return Array.from(session.reviews ?? [], ([id, files]) => reviewSummary(id, files))
  }

  function showReview(runId: unknown, selected?: number) {
    const files = typeof runId === 'string' ? directSession?.reviews?.get(runId) : undefined
    if (!files?.length || (selected !== undefined && (!Number.isInteger(selected) || !files[selected]))) {
      return post({ error: t('Les différences ne sont pas disponibles pour cette réponse.') })
    }
    const panel = window.createWebviewPanel('pluginDeep.review', 'PluginDeep · ' + t('Modifications'),
      vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [media] })
    const web = panel.webview
    const asset = (name: string) => web.asWebviewUri(Uri.joinPath(media, name)).toString()
    web.html = reviewHtml(files, {
      locale, t, selected, style: asset('review.css'), script: asset('review.js'),
      nonce: randomBytes(18).toString('hex'), csp: web.cspSource
    })
  }

  function resetSandbox(session: DirectSession): void {
    session.sandbox?.dispose()
    session.sandbox = undefined
  }

  function closeSessions(): void {
    const sessions = openSessions()
    background.clear()
    directSession = undefined
    clearTimeout(theosTimer)
    for (const session of sessions) {
      session.abort?.abort()
      resetSandbox(session)
    }
  }

  function disconnect(): void {
    closeSessions()
    generation++
    commands.executeCommand('setContext', 'pluginDeep.open', false)
  }

  function currentFolder(): string | undefined {
    const file = window.activeTextEditor?.document.uri
    const folder = (file && workspace.getWorkspaceFolder(file)) || workspace.workspaceFolders?.[0]
    return folder?.uri.scheme === 'file' ? folder.uri.fsPath : undefined
  }

  function openRoot(cwd: string | undefined): vscode.Uri | undefined {
    if (!cwd || !workspace.isTrusted) return
    const root = Uri.file(cwd)
    return workspace.getWorkspaceFolder(root) && root
  }

  async function openReference(ref: FileReference | undefined, folder: boolean): Promise<unknown> {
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

  async function suggestFiles(query: string, request: unknown): Promise<void> {
    const cwd = currentFolder()
    const root = cwd && openRoot(cwd)
    if (!root || !cwd) return post({ request, files: [], hint: 'Ouvrez ce projet dans l’éditeur pour rechercher ses fichiers.' })
    if (typeof query !== 'string' || query.length > 2048) return
    if (!fileIndex || fileIndex.cwd !== cwd || Date.now() - fileIndex.time > 10000) {
      fileIndex = {
        cwd, time: Date.now(),
        paths: Promise.resolve(workspace.findFiles(new vscode.RelativePattern(root, '**/*'), undefined, 30000))
          .then(uris => projectFiles(cwd, uris))
      }
    }
    const index = fileIndex
    if (!index) return
    let files: Set<string>
    try { files = await index.paths }
    catch {
      fileIndex = undefined
      return post({ request, files: [], hint: 'Recherche de fichiers indisponible. Réessayez.' })
    }
    if (currentFolder() !== cwd || fileIndex !== index) return
    if (!index.folders) index.folders = new Set([...files].flatMap(path => {
      const parts = path.split('/')
      return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
    }))
    const part = query.toLowerCase().replaceAll('\\', '/').replace(/\/+$/, '')
    const rank = (path: string): number => basename(path).toLowerCase().startsWith(part) ? 0 : 1
    const matches = [...[...files].map(path => ({ path })), ...[...(index.folders || [])].map(path => ({ path, folder: true }))] 
      .filter(item => item.path.toLowerCase().includes(part))
      .sort((a, b) => rank(a.path) - rank(b.path) || a.path.length - b.path.length || a.path.localeCompare(b.path))
    post({ request, files: matches.slice(0, 40).map(item => ({ ...item, absolute: Uri.joinPath(root, item.path).fsPath })) })
  }

  function selection(): { name: string; text: string } | undefined {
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

  async function attach(): Promise<void> {
    const attachment = selection()
    if (!attachment) return
    await commands.executeCommand('pluginDeep.chat.focus')
    if (viewReady) post({ attachment })
    else queuedAttachment = attachment
  }

  async function deepaiLogin(autoOpen = true): Promise<unknown> {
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
      clearDirectAccount()
      window.showInformationMessage(
        t('Connecté directement à DeepAI') +
        (account.username ? ' : ' + account.username : '') + ' — ' + t('clé enregistrée dans le stockage sécurisé de VS Code.'))
      post({ directAccount: account.username || '' })
      if (autoOpen) void openDirectPanel()
    } catch (error: unknown) {
      const detail = error instanceof Error ? error as DirectError : undefined
      if (detail?.code !== 'DEEPAI_AUTH_CANCELLED') {
        window.showErrorMessage(t('Connexion directe à DeepAI impossible.') + (detail?.message ? ' ' + detail.message : ''))
      }
    } finally {
      if (directLogin === session) directLogin = undefined
    }
  }

  async function deepaiStatus(): Promise<unknown> {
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

  function clearDirectAccount(): void {
    closeSessions()
    directClient?.setApiKey('')
    directClient = undefined
    modelCatalog = undefined
  }

  async function deepaiLogout(): Promise<unknown> {
    directLogin?.cancel()
    directLogin = undefined
    clearDirectAccount()
    await context.secrets.delete(DEEPAI_SECRET_KEY)
    post({ directAccount: '', reset: true, connection: 'offline', error: 'Compte DeepAI direct supprimé.' })
    return window.showInformationMessage(t('Compte DeepAI direct supprimé de PluginDeep.'))
  }

  async function deepaiSwitchAccount(): Promise<unknown> {
    directLogin?.cancel()
    directLogin = undefined
    clearDirectAccount()
    await context.secrets.delete(DEEPAI_SECRET_KEY)
    post({ directAccount: '', reset: true, connection: 'connecting' })
    return deepaiLogin()
  }

  async function directAccount(): Promise<DeepAIAccount | undefined> {
    return parseAccount(await context.secrets.get(DEEPAI_SECRET_KEY))
  }

  async function ensureDirectClient(): Promise<DeepAIClient | undefined> {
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
      modelCatalog = new ModelCatalog(directClient, context.globalState, account)
      const client = directClient
      client.setMachine(await detectMachineFingerprint().catch(() => ''))
      if (client !== directClient) return
    }
    directClient.setApiKey(account.apiKey)
    return directClient
  }

  function directErrorMessage(error: unknown): string {
    const detail = error && typeof error === 'object' ? error as DirectError : undefined
    switch (detail?.code) {
      case 'social_login_required': return t('DeepAI exige un compte connecté via Google ou Apple pour l’inférence. Reconnectez-vous avec Google/Apple.')
      case 'network_bound': {
        const refresh = detail?.refreshAt
        if (refresh) return t('Quota réseau atteint. Renouvellement prévu le {date}.').replace('{date}', refresh.toLocaleString(locale))
        return t('Quota direct DeepAI atteint pour ce réseau. Réessayez plus tard.')
      }
      case 'check_in_refused': return t('Check-in DeepAI du jour épuisé. La réponse peut venir d’un backend secondaire.')
      case 'lane_version_unsupported': return t('Version DeepAI (lane) refusée. Mettez à jour PluginDeep.')
      case 'machine_required': return t('Empreinte machine introuvable. Définissez DEEPAI_MACHINE_ID puis rouvrez VS Code.')
      case 'catalog_unavailable': return t('Impossible de charger les modèles. Aucun catalogue local pour ce compte. Réessayez une fois connecté.')
      case 'empty_response': return t('Le modèle n’a renvoyé ni texte ni appel d’outil.')
      case 'invalid_stream': return t('Le flux DeepAI est illisible ou incomplet.')
      case 'unnamed_tool_call': case 'invalid_tool_arguments': return t('Appel d’outil incomplet. Aucun outil de cette réponse n’a été exécuté.')
      case 'email_unverified': return t('Vérifiez votre adresse e-mail avant de relancer DeepAI.')
      case 'auth_required': case 'invalid_api_key':
        return t('Session DeepAI directe invalide. Reconnectez-vous.')
    }
    if (detail?.status === 409 || detail?.code === 'session_busy') return t('Une requête DeepAI est déjà en cours. Réessayez après sa fin.')
    if (detail?.status === 426) return t('Version DeepAI (lane) refusée. Mettez à jour PluginDeep.')
    return detail?.message || t('Requête DeepAI directe impossible.')
  }

  async function watchTheos(): Promise<void> {
    clearTimeout(theosTimer)
    const client = directClient
    const panel = view
    if (!client || !panel?.visible || !directSession?.model) return
    await client.ensureCheckIn(AbortSignal.timeout(8000), true)
    if (client !== directClient || panel !== view || !panel.visible || !directSession?.model) return
    post({ theos: client.theosReading ?? null })
    clearTimeout(theosTimer)
    theosTimer = setTimeout(watchTheos, CHECK_IN_MIN_INTERVAL_MS)
  }

  function directState() {
    const folder = currentFolder()
    const session = directSession
    const selected = session?.nextModel ?? session
    const unavailable = Boolean(selected?.model && !session?.models.includes(selected.model))
    const model = unavailable ? undefined : selected?.model
    const levels = effortsForModel(model)
    return {
      direct: true,
      theos: directClient?.theosReading,
      ready: Boolean(session?.model), loading: false,
      sending: false, running: Boolean(session?.busy), runId: session?.turnId,
      phase: session?.busy ? 'waiting' : undefined,
      pending: Boolean(session?.approval), approval: session?.approval?.request,
      compacting: session?.compacting, compactRequested: session?.compactRequested,
      model: model?.name || model?.id, provider: t('DeepAI direct'),
      project: folder ? basename(folder) : t('DeepAI direct'),
      title: t('DeepAI direct'),
      needsAccount: false, unavailable,
      modelsExpireAt: modelCatalog?.expires,
      models: (session?.models || []).map(entry => ({
        label: entry.name || entry.id, description: t('DeepAI direct'),
        cost: theosCost(entry), capabilities: modelCapabilities(entry),
        instanceId: 'deepai-direct', model: entry.id
      })),
      selected: model ? { instanceId: 'deepai-direct', model: model.id } : undefined,
      levels, effortId: selected?.effortId, switchingModel: Boolean(session?.nextModel),
      effort: levels.find(level => level.id === selected?.effortId)?.label,
      imageHint: model && !imagesSupported(model) ? t('Ce modèle ne lit pas les images.') : undefined,
      context: contextUsage(session),
      modes: DIRECT_MODES, mode: session?.mode ?? 'approval-required',
      sandboxOnly: Boolean(session?.sandboxOnly),
      queue: (session?.pendingQueue || []).map(item => ({
        id: item.id, label: (item.image ? '📎 ' : '') + item.text.split('\n')[0].slice(0, 120), editable: true, local: true
      })),
      pauseTarget: session?.busy ? session.turnId : session?.taskPaused ? 'paused' : undefined,
      taskPaused: Boolean(session?.taskPaused),
      sendShortcut: desktopSettingsCache?.client.sendShortcut || 'enter',
      followUpBehavior: desktopSettingsCache?.client.followUpBehavior || 'queue',
      submitting: undefined, failure: undefined
    }
  }

  // Remplissage du contexte pour la jauge du webview (utilisé / fenêtre du modèle).
  function contextUsage(session: DirectSession | undefined) {
    const reading = session?.lastUsage
    if (!reading?.modelId) return
    const model = session?.models.find(entry => entry.id === reading.modelId)
    if (!model?.contextWindow) return
    const limits = compactionFor(desktopSettingsCache?.pi, model.id, model.contextWindow)
    return { ...reading, total: model.contextWindow, model: model.name || model.id, triggerTokens: limits?.triggerTokens }
  }

  // Affichage lisible du coût Theos d'un modèle (theosPerRequest / theosPerSecond).
  function theosCost(model?: UpstreamModel): string | undefined {
    const perRequest = Number.parseFloat(model?.theosPerRequest || '')
    const parts = []
    if (Number.isFinite(perRequest)) {
      parts.push(perRequest === 0 ? t('Gratuit') : `${costFormat.format(perRequest)} Theos/req`)
    }
    const perSecond = model?.theosPerSecond
    if (perSecond && typeof perSecond === 'object') {
      for (const [unit, value] of Object.entries(perSecond)) {
        const number = Number.parseFloat(value)
        if (Number.isFinite(number)) parts.push(`${unit}${locale === 'fr' ? ' : ' : ': '}${costFormat.format(number)} Theos/s`)
      }
    }
    return parts.join(' · ') || undefined
  }

  function modelCapabilities(model: UpstreamModel): string {
    return [
      imagesSupported(model) && t('Vision'), model.reasoning && t('Réflexion'),
      model.contextWindow && t('Contexte') + ' ' + model.contextWindow.toLocaleString(locale),
      model.maxTokens && t('Sortie') + ' ' + model.maxTokens.toLocaleString(locale)
    ].filter(Boolean).join(' · ')
  }

  async function loadModels(force: boolean): Promise<UpstreamModel[]> {
    if (!modelCatalog) throw new Error('Catalogue DeepAI non initialisé.')
    const { models, source } = await modelCatalog.get(force)
    if (source === 'stale') window.showWarningMessage(t('Catalogue indisponible. Dernière liste connue affichée.'))
    return applyFavoriteOrder(models, await favoriteModelIds())
  }

  async function deepaiModels(panelOnly = false): Promise<unknown> {
    const clientInstance = await ensureDirectClient()
    if (!clientInstance) return
    let models
    try {
      models = await loadModels(true)
    } catch (error: unknown) {
      return window.showErrorMessage(directErrorMessage(error))
    }
    if (clientInstance !== directClient) return
    const session = directSession
    if (session?.model && !session.busy) {
      const activeModel = session.model
      const current = models.find(model => model.id === activeModel.id)
      session.models = models
      if (current) {
        session.model = current
        if (!effortsForModel(current).some(level => level.id === session.effortId)) session.effortId = defaultEffort(current)
      } else {
        window.showWarningMessage(t('Le modèle actif a été retiré du catalogue. Choisissez un autre modèle.'))
      }
      post({ state: directState() })
    }
    if (panelOnly === true) return
    if (!directOutput) {
      directOutput = window.createOutputChannel('PluginDeep Direct')
      context.subscriptions.push(directOutput)
    }
    directOutput.clear()
    directOutput.show(true)
    directOutput.appendLine(`${t('Modèles DeepAI directs')} — ${models.length} · lane ${clientInstance.lane}`)
    for (const model of models) {
      const efforts = effortsForModel(model).map(effort => effort.label).join(', ')
      directOutput.appendLine([
        model.name || model.id, model.id, modelCapabilities(model), theosCost(model),
        efforts && t('Réflexion') + ' ' + efforts
      ].filter(Boolean).join(' · '))
    }
    const picked = await window.showQuickPick(models.map(model => ({
      label: model.name || model.id, description: model.id,
      detail: [modelCapabilities(model), theosCost(model)].filter(Boolean).join(' · '),
      model
    })), { title: t('Modèles DeepAI directs'), placeHolder: t('Choisissez un modèle') })
    if (picked && session === directSession) setDirectModel({ model: picked.model.id })
  }

  function maxStepsSetting(): number {
    const value = workspace.getConfiguration('pluginDeep').get('agent.maxSteps', 0)
    const number = Math.floor(Number(value))
    return Number.isFinite(number) && number > 0 ? number : 0
  }

  function piAppendEntry(session: DirectSession, entry: PiEntry | undefined): void {
    const file = session.piFile
    if (!file || !entry) return
    session.piLastId = entry.id
    if (entry.type === 'message') (session.piMessageIds ||= []).push(entry.id)
    const line = JSON.stringify(entry) + '\n'
    session.piQueue = (session.piQueue || Promise.resolve())
      .then(() => appendFile(file, line, 'utf8'))
      .catch(() => { if (session.piFile === file) session.piFile = undefined })
  }

  async function piEnsureSession(session: DirectSession, root: string | undefined, text: string): Promise<void> {
    if (!session.model) return
    const stamp = new Date().toISOString()
    if (session.thread) {
      session.thread.updatedAt = stamp
      historyActivity(session)
      return
    }
    // Le fil doit être accessible dès l'envoi, même avant la première écriture sur disque.
    const id = newSessionId()
    const name = stamp.replaceAll(':', '-') + '_' + id + '.jsonl'
    session.thread = { root, id: name, title: titleFromContent(text) || t('Nouvelle conversation'), updatedAt: stamp }
    historyActivity(session)
    if (!root) return
    try {
      const dir = piSessionsDir(root)
      await mkdir(dir, { recursive: true })
      if (!isOpen(session)) return
      const file = join(dir, name)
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

  function sameCwd(a: string | undefined, b: string | undefined): boolean {
    const norm = (value: string | undefined): string => String(value || '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
    return norm(a) === norm(b)
  }

  async function loadPiSessionFile(session: DirectSession, dir: string, name: string, cwd: string | undefined): Promise<boolean> {
    const parsed = parsePiSession(await readFile(join(dir, name), 'utf8'))
    if (!parsed || (cwd && !sameCwd(parsed.cwd, cwd))) return false
    const model = session.models.find(entry => entry.id === parsed.modelId)
    if (model) session.model = model
    if (!session.model) return false
    session.effortId = selectModel(session.model, parsed.thinkingLevel).effortId
    session.history = parsed.messages
    session.rows = []
    session.attachments = parsed.attachments
    for (const message of parsed.messages) {
      if (message.role !== 'user' && message.role !== 'assistant') continue
      if (!message.content && !message.images?.length) continue
      // Le résumé de compaction est un artefact interne : il reste dans l’historique
      // envoyé au modèle mais ne s’affiche pas comme un message de l’utilisateur.
      if (message.role === 'user' && String(message.content || '').startsWith(SUMMARY_PREFIX)) continue
      const id = randomBytes(16).toString('hex')
      const images = (message.images || []).map(image => imagePreview(id, parsed.attachments.indexOf(image) + 1))
      const text = typeof message.displayText === 'string' ? message.displayText :
        typeof message.content === 'string' ? message.content : ''
      session.rows.push({
        id, role: message.role, text,
        markdownHtml: renderMarkdown(text, session.blocks, id, false),
        model: message.role === 'assistant' ? (session.models.find(item => item.id === message.modelId)?.name ||
          message.modelId || session.model.name || session.model.id) : undefined,
        ...(images.length ? { images } : {})
      })
    }
    session.piFile = join(dir, name)
    const first = session.rows.find(row => row.role === 'user')
    session.thread = { root: cwd, id: name, title: titleFromContent(first?.text) || t('Nouvelle conversation'),
      updatedAt: (await stat(session.piFile)).mtime.toISOString() }
    session.piLastId = parsed.lastId
    session.piMessageIds = parsed.messageIds
    session.lastUsage = parsed.lastUsage
    return true
  }

  async function restorePiSession(session: DirectSession, cwd: string | undefined): Promise<void> {
    if (!cwd) return
    try {
      const dir = piSessionsDir(cwd)
      const names = (await readdir(dir)).filter(name => name.endsWith('.jsonl'))
      const files = await Promise.all(names.map(async name => ({
        name, mtime: await stat(join(dir, name)).then(info => info.mtimeMs, () => 0)
      })))
      for (const { name } of files.sort((a, b) => b.mtime - a.mtime)) {
        if (await loadPiSessionFile(session, dir, name, cwd).catch(() => false)) return
      }
    } catch { /* aucune session pi lisible : on repart de zéro */ }
  }

  function findThread(cwd: string | undefined, id: string): DirectSession | undefined {
    return openSessions().find(session => session.thread?.id === id && sameCwd(session.thread.root, cwd))
  }

  async function listPiSessions(cwd: string | undefined): Promise<HistoryItem[]> {
    const dir = cwd ? piSessionsDir(cwd) : undefined
    let names: string[] = []
    if (dir) names = await readdir(dir).then(files => files.filter(name => name.endsWith('.jsonl')), () => [])
    const threads = new Map<string, HistoryItem>()
    for (const name of names) {
      if (!dir || findThread(cwd, name)) continue
      try {
        const parsed = parsePiSession(await readFile(join(dir, name), 'utf8'))
        if (!parsed || !sameCwd(parsed.cwd, cwd)) continue
        const firstUser = parsed.messages.find(message => message.role === 'user')
        const file = join(dir, name)
        threads.set(name, {
          id: name,
          title: titleFromContent(firstUser?.displayText ?? firstUser?.content) || t('Nouvelle conversation'),
          updatedAt: (await stat(file)).mtime.toISOString(),
          selected: false, busy: false, pending: false
        })
      } catch { /* session illisible ignorée */ }
    }
    for (const session of openSessions()) {
      if (!session.thread || !sameCwd(session.thread.root, cwd)) continue
      const { id, title, updatedAt } = session.thread
      threads.set(id, { id, title, updatedAt, selected: session === directSession, busy: session.busy, pending: Boolean(session.approval) })
    }
    return [...threads.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  }

  type DesktopSettings = Awaited<ReturnType<typeof loadDesktopSettings>>
  let desktopSettingsPromise: Promise<DesktopSettings> | undefined
  let desktopSettingsCache: DesktopSettings | undefined
  let settingsWrite: ReturnType<typeof savePluginSettings> = Promise.resolve(null)
  function desktopSettings(): Promise<DesktopSettings> {
    desktopSettingsPromise ||= loadDesktopSettings()
      .then(settings => { desktopSettingsCache = settings; return settings })
      .catch(() => {
        desktopSettingsCache = {
          client: { favorites: [], preferredModelIds: [], showSkillsInSlashMenu: true },
          pi: { retry: { enabled: true, maxRetries: 0, baseDelayMs: 1000 }, compaction: {} }
        }
        return desktopSettingsCache
      })
    return desktopSettingsPromise
  }
  void desktopSettings()

  async function favoriteModelIds(): Promise<string[]> {
    return (await desktopSettings()).client.favorites || []
  }

  function applyFavoriteOrder(models: UpstreamModel[], ids: string[]): UpstreamModel[] {
    if (!ids.length) return models
    const rank = new Map(ids.map((id, index) => [id, index]))
    return [...models].sort((a, b) => (rank.get(a.id) ?? ids.length) - (rank.get(b.id) ?? ids.length))
  }

  function sessionSkills(session: DirectSession, root: string | undefined, profile: Profile): Promise<SkillEntry[]> {
    const key = JSON.stringify([root, profile])
    if (!session.skillsCache || session.skillsKey !== key) {
      session.skillsKey = key
      session.skillsCache = loadSkills(root, { profile }).catch(() => [])
    }
    return session.skillsCache
  }

  function ensureMcpTools(root: string | undefined, profile: Profile): Promise<McpConnection> {
    const key = JSON.stringify([root, profile, workspace.isTrusted])
    if (!mcpCatalogs.has(key)) {
      const pending = connectMcp({ cwd: root, profile, trusted: workspace.isTrusted })
        .catch(() => ({ entries: new Map<string, McpToolEntry>(), failed: ['MCP'], close: async () => [] }))
      mcpCatalogs.set(key, pending)
    }
    return mcpCatalogs.get(key)!
  }

  function closeAllMcp(): Promise<PromiseSettledResult<unknown>[]> {
    const pending = [...mcpCatalogs.values()]
    mcpCatalogs.clear()
    return Promise.allSettled(pending.map(async promise => (await promise).close()))
  }

  async function openDirectPanel(): Promise<unknown> {
    const clientInstance = await ensureDirectClient()
    if (!clientInstance) return
    if (directSession?.model) return commands.executeCommand('pluginDeep.chat.focus')
    if (!directSession?.pending) {
      directSession = { pending: true, models: [], model: undefined, history: [], rows: [], blocks: new Map(), busy: false, pendingQueue: [], taskPaused: false }
    }
    await settingsWrite
    const { mode, sandboxOnly } = await loadPermissions()
    if (clientInstance !== directClient) return
    await commands.executeCommand('pluginDeep.chat.focus')
    const id = ++generation
    post({ connection: 'connecting' })
    let models
    try {
      models = await loadModels(false)
    } catch (error) {
      if (generation !== id || clientInstance !== directClient) return
      directSession = undefined
      post({ connection: 'offline', error: directErrorMessage(error) })
      return window.showErrorMessage(directErrorMessage(error))
    }
    if (generation !== id || clientInstance !== directClient) return
    const preferredIds = (await desktopSettings()).client.preferredModelIds || []
    if (generation !== id || clientInstance !== directClient) return
    const preferred = preferredIds.map(id => models.find(entry => entry.id === id)).find(Boolean)
    const model = preferred || models.find(entry => entry.reasoning && isFreeModel(entry)) ||
      models.find(entry => entry.reasoning) || models[0]
    directSession = {
      models, model, effortId: defaultEffort(model), mode, sandboxOnly,
      history: [], rows: [], blocks: new Map(), busy: false, pendingQueue: [], taskPaused: false
    }
    await restorePiSession(directSession, currentFolder())
    if (generation !== id || clientInstance !== directClient) return
    if (!sandboxOnly) void ensureMcpTools(currentFolder(), profileForModel(directSession.model))
    commands.executeCommand('setContext', 'pluginDeep.open', true)
    showSession(directSession)
    void watchTheos()
  }

  function setDirectModel(request: { model?: string; effort?: string } | undefined): void {
    const session = directSession
    if (!session?.models || !request) return
    const model = session.models.find(entry => entry.id === request.model)
    if (!model) return
    if (request.effort !== undefined &&
      !effortsForModel(model).some(effort => effort.id === request.effort)) return
    const next = selectModel(model, request.effort ?? session.nextModel?.effortId ?? session.effortId)
    session.nextModel = model === session.model && next.effortId === session.effortId ? undefined : next
    if (!session.busy) applyModelChange(session)
    post({ state: directState() })
  }

  function applyModelChange(session: DirectSession): void {
    const next = session.nextModel
    if (!next) return
    const changed = session.model?.id !== next.model.id
    session.nextModel = undefined
    session.model = next.model
    session.effortId = next.effortId
    if (changed) piAppendEntry(session, piEntry('model_change', session.piLastId, { provider: 'deepai', modelId: next.model.id }))
    if (next.effortId) piAppendEntry(session, piEntry('thinking_level_change', session.piLastId, { thinkingLevel: next.effortId }))
  }

  function stepFor(name: string, args: ToolArguments, root: string | undefined): Omit<ToolActivity, 'id' | 'runId' | 'ordinal'> {
    const base = { type: 'dynamic_tool', label: name, toolInput: JSON.stringify(args) }
    const relPath = (value: unknown): string => {
      if (!root) return String(value || '')
      try { return resolveInside(root, value).rel } catch { return String(value || '') }
    }
    switch (name) {
      case 'view_attachment': return { ...base, toolIcon: 'read', label: 'Image jointe' }
      case 'read_file': return { ...base, type: 'read', toolIcon: 'read', readPath: relPath(args.path) }
      case 'search': return { ...base, type: 'file_search', toolIcon: 'file_search', detail: args.query }
      case 'web_search': return { ...base, type: 'web_search', toolIcon: 'web_search', label: 'Recherche web', detail: args.query }
      case 'list_files': return { ...base, type: 'file_search', toolIcon: 'list', detail: args.pattern || args.path }
      case 'write_file': return { ...base, type: 'file_change', toolIcon: 'write', detail: relPath(args.path) }
      case 'edit_file': return { ...base, type: 'file_change', toolIcon: 'edit', detail: relPath(args.path) }
      case 'run_command':
      case 'run_host_command': {
        const virtual = name === 'run_command'
        const target = virtual ? 'Sandbox' : t('Machine')
        return { ...base, type: 'command_execution', toolIcon: 'command_execution',
          command: target + ' · ' + (args.command || ''), cwd: virtual ? '/project' : root }
      }
      default: return { ...base, toolIcon: 'dynamic_tool' }
    }
  }

  async function agentSystemPrompt(root: string | undefined, guidance: string, skills: SkillEntry[], profile: Profile): Promise<string> {
    const context = await loadAgentsContext(root, { profile }).catch(() => '')
    return [
      'You are Plugin Deep, a coding agent. Answer briefly in the user’s language.',
      root ? `Workspace folder: ${root}.` : 'No workspace folder is open. File tools are unavailable.',
      guidance, context, (root || profile === 'dsh') && skillCatalog(skills, profile)
    ].filter(Boolean).join('\n\n')
  }

  function approvalDetails(session: DirectSession, name: string, args: ToolArguments) {
    const target = usesSandbox(name, Boolean(session.sandboxOnly)) ? 'Sandbox' : t('Machine')
    if (name === 'web_search') return { title: t('Envoyer cette recherche à Exa ?'), target: t('Recherche web'), detail: args.query || '' }
    if (name === 'run_command' || name === 'run_host_command') {
      const shell = name === 'run_command' ? 'Bash' : args.shell
      return { title: t('Exécuter cette commande ?'), target: [target, shell].filter(Boolean).join(' · '), detail: args.command || '' }
    }
    if (name === 'write_file' || name === 'edit_file') {
      const change = name === 'write_file' ? args.content : [args.old_text, args.new_text].join('\n→\n')
      return { title: t('Modifier ce fichier ?'), target, detail: [args.path, change].join('\n\n') }
    }
    const title = name === 'project_check' ? t('Lancer cette vérification ?') : t('Autoriser cet outil ?')
    return { title, target: validationNames.has(name) ? target : 'MCP', detail: name + '\n' + JSON.stringify(args, null, 2) }
  }

  async function approveTool(session: DirectSession, name: string, args: ToolArguments): Promise<boolean> {
    const signal = session.abort?.signal
    if (!isOpen(session) || !signal || signal.aborted || session.approval) return false
    const decision = toolPolicy(name, session.mode, session.sandboxOnly)
    if (decision !== 'ask') return decision === 'allow'
    if (!view) return false
    const request = { id: randomBytes(16).toString('hex'), ...approvalDetails(session, name, args) }
    return new Promise<boolean>(resolve => {
      const cancel = () => decide(false)
      const decide = (allow: boolean) => {
        if (session.approval?.request !== request) return
        signal.removeEventListener('abort', cancel)
        session.approval = undefined
        resolve(allow && session === directSession && !signal.aborted)
        historyActivity(session)
        updateSession(session)
      }
      session.approval = { request, decide }
      signal.addEventListener('abort', cancel, { once: true })
      historyActivity(session)
      updateSession(session)
    })
  }

  async function maybeCompact(session: DirectSession, overhead = 0): Promise<void> {
    const client = directClient
    const model = session.model
    const signal = session.abort?.signal
    if (!client || !model || !signal || signal.aborted || !isOpen(session)) return
    const manual = session.compactRequested
    session.compactRequested = false
    if (!manual && session.compactionFailed) return
    const limits = compactionFor(desktopSettingsCache?.pi, model.id, model.contextWindow ?? 131072)
    if (!limits) return
    const history = session.history
    const used = projectedUsage(history, session.lastUsage?.used, overhead)
    const plan = planCompaction(history, limits, used, manual)
    if (!plan) {
      if (manual) updateSession(session, { compactNotice: t('Aucun ancien échange à compacter.') })
      return
    }
    try {
      const { split, pinned } = plan
      const result = await summarizeHistory(client, model, history.slice(0, split), signal, step => {
        session.compacting = step
        updateSession(session)
      })
      if (!isOpen(session) || signal.aborted) return
      const { summary, readFiles, modifiedFiles } = result
      const kept = history.slice(split)
      const ids = session.piMessageIds || []
      const keptIds = ids.slice(split)
      if (pinned >= 0) kept.unshift(history[pinned])
      if (session.piFile) {
        const entry = piEntry('compaction', session.piLastId, {
          summary, firstKeptEntryId: keptIds[0], tokensBefore: used,
          details: { readFiles, modifiedFiles, preservedUserId: ids[pinned] }, fromHook: false
        })
        piAppendEntry(session, entry)
        await session.piQueue
        if (!session.piFile) throw new Error('Session unavailable')
        if (pinned >= 0) keptIds.unshift(ids[pinned])
        session.piMessageIds = [entry.id, ...keptIds]
      }
      session.history = [{ role: 'user', content: SUMMARY_PREFIX + '\n' + summary }, ...kept]
      session.lastUsage = undefined
      session.compactionFailed = false
      const id = randomBytes(16).toString('hex')
      const note = t('Contexte compacté.') + '\n\n' + summary
      const row: MessageRow = {
        id, role: 'assistant', text: note,
        markdownHtml: renderMarkdown(note, session.blocks, id, false),
        model: model.name || model.id
      }
      session.rows.push(row)
      postTo(session, { messages: [row], compactNotice: '' })
    } catch {
      if (!isOpen(session) || signal.aborted) return
      // Un seul essai automatique par tâche en cas d’échec, pour éviter les appels payants en boucle.
      session.compactionFailed = true
      postTo(session, { compactNotice: t('Échec de la compaction. Historique conservé. Réessayez avec /compact.') })
    } finally {
      session.compacting = undefined
      updateSession(session)
    }
  }

  async function requestCompaction(session: DirectSession, sent = false): Promise<void> {
    if (!session.model || !directClient || !session.models.includes(session.model)) {
      return updateSession(session, { error: t('Choisissez un modèle.') })
    }
    if (!session.compacting) session.compactRequested = true
    if (session.busy) return updateSession(session, { sent })
    const turnId = randomBytes(16).toString('hex')
    const started = Date.now()
    session.turnId = turnId
    session.busy = true
    session.abort = new AbortController()
    historyActivity(session)
    updateSession(session, { sent })
    try {
      await maybeCompact(session)
    } finally {
      if (isOpen(session)) await finishTurn(session, turnId, started)
    }
  }

  function imagePreview(rowId: string, number: number) {
    return { id: rowId + ':' + number, name: t('Image jointe') + ' #' + number }
  }

  function findSessionImage(session: DirectSession | undefined, id: string): ImageAttachment | undefined {
    if (!session?.rows.some(row => row.images?.some(image => image.id === id))) return
    return session.attachments?.[Number(id.split(':')[1]) - 1]
  }

  function imageError(model: UpstreamModel | undefined, image?: ImageAttachment): string | undefined {
    if (image && !imagesSupported(model)) return t('Ce modèle ne lit pas les images. Choisissez un modèle multimodal ou retirez l’image.')
  }

  function addUserMessage(session: DirectSession, text: string, content: string, image?: ImageAttachment): void {
    const id = randomBytes(16).toString('hex')
    const row: MessageRow = {
      id, runId: session.turnId, role: 'user', text,
      markdownHtml: renderMarkdown(text, session.blocks, id, false), sentAt: Date.now()
    }
    const message: ApiMessage = { role: 'user', content, displayText: text }
    if (image) {
      message.images = [image]
      const number = (session.attachments ??= []).push(image)
      row.images = [imagePreview(id, number)]
    }
    session.rows.push(row)
    session.history.push(message)
    if (session.piFile) piAppendEntry(session, piUserEntry(session.piLastId, content, message.images, text))
    updateSession(session, { messages: [row] })
  }

  async function sendQueued(session: DirectSession, index = 0): Promise<void> {
    const item = session.pendingQueue[index]
    if (!item || !isOpen(session)) return
    return directSend(session, item.text, item.image, index)
  }

  async function directSend(session: DirectSession, text: string, image?: ImageAttachment, queueIndex?: number): Promise<void> {
    if (!session.model || !isOpen(session) || session.busy || (!text && !image) || !directClient) return
    let model: UpstreamModel = session.model
    const client = directClient
    if (!session.models.includes(model)) return postTo(session, { error: t('Le modèle actif a été retiré du catalogue. Choisissez un autre modèle.') })
    const error = imageError(model, image)
    if (error) return updateSession(session, { error })
    if (queueIndex !== undefined) session.pendingQueue.splice(queueIndex, 1)
    const pausedPrompt = session.taskPaused ? session.rows.filter(row => row.role === 'user').at(-1)?.text : undefined
    session.busy = true
    session.failure = undefined
    session.compactionFailed = false
    session.taskPaused = false
    const abortController = new AbortController()
    session.abort = abortController
    const turnId = randomBytes(16).toString('hex')
    session.turnId = turnId
    const turnStart = Date.now()
    updateSession(session, { sent: queueIndex === undefined })
    let failure: string | undefined
    let lastRow: MessageRow | undefined
    const transientImages: ApiMessage[] = []
    let stepOrdinal = 0
    let finishThink
    const stepLimit = maxStepsSetting()
    let toolCount = 0
    let finishReason = ''
    let repeatHint = ''
    let retriedToolText = false
    const root = session.thread ? session.thread.root : currentFolder()
    const review = root ? new TaskReview(root) : undefined
    let virtualChanges = false
    try {
      let profile = profileForModel(model)
      const isolated = Boolean(session.sandboxOnly)
      await piEnsureSession(session, root, text)
      if (!isOpen(session)) return
      const checks = new ValidationCycle()
      const autoCheck = !isolated && workspace.getConfiguration('pluginDeep').get('validation.afterEdits', true)
      let progress = new ToolProgress(profile)
      let skills = await sessionSkills(session, root, profile)
      const userText = await expandSkillMentions(skills, text, profile)
      if (!isOpen(session)) return
      addUserMessage(session, text, userText, image)
      const native = root && !isolated ? await getShellContext() : undefined
      const prepareTools = async (request: string) => {
        const hasSkillTool = profile === 'dsh' && skills.some(skill => !skill.manual)
        const localDefs = isolated ? (root ? isolatedTools : []) : [
          ...(root ? [...FILE_TOOLS, ...validationTools] : []),
          ...(workspace.getConfiguration('pluginDeep').get('webSearch.enabled', true) ? [webSearchTool] : []),
          ...(native?.command ? [native.command] : []), ...(hasSkillTool ? [skillTool] : [])
        ]
        const empty = { entries: new Map<string, McpToolEntry>() }
        const catalog = isolated ? empty : await ensureMcpTools(root, profile)
        const overview = Boolean(root && isProjectOverview(profile, request) && !mentionsMcp(catalog, request))
        const available = overview ? empty : catalog
        const mcp = mcpTurn(available, request)
        const guidance = []
        if (overview) guidance.push('For this read-only overview, use list_files once, then inspect relevant files with read_file or search. Explain the structure and responsibilities in chat. Stop when you have enough evidence.')
        if (isolated) {
          guidance.push('All tools use a virtual snapshot at /project. Use relative paths. Explain that edits are virtual.')
        } else if (root && !overview) {
          guidance.push('Use run_command (virtual Bash) and sandbox_js for experiments on a shared snapshot. Use file tools for current project files and actual edits. Virtual changes stay in memory. Use project_check for real project checks.')
          if (native?.guidance) guidance.push(native.guidance)
        }
        const system = await agentSystemPrompt(root, guidance.join('\n'), isolated ? [] : skills, profile)
        return { defs: overview ? inspectionDefinitions(localDefs) : localDefs, entries: available.entries, mcp, system }
      }
      let request = pausedPrompt ? pausedPrompt + '\n' + text : text
      const renderPartial = await streamingRenderer(session.blocks)
      let turn = await prepareTools(request)
      while (isOpen(session)) {
        if (abortController.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
        // Le modèle précédent a fini son lot d'outils. On conserve le fil et la sandbox.
        const switched = Boolean(session.nextModel)
        if (switched) {
          applyModelChange(session)
          model = session.model!
          profile = profileForModel(model)
          skills = await sessionSkills(session, root, profile)
          if (!isOpen(session)) return
          if (session.nextModel || abortController.signal.aborted) continue
        }
        let steered = false
        while (session.steers?.length) {
          const steer = session.steers[0]
          if (steer.image && !imagesSupported(model)) {
            session.pendingQueue.push(steer)
          } else {
            const expanded = await expandSkillMentions(skills, steer.text, profile)
            if (!isOpen(session)) return
            if (abortController.signal.aborted) break
            steered = true
            request += '\n' + steer.text
            addUserMessage(session, steer.text, expanded, steer.image)
          }
          session.steers?.shift()
        }
        if (abortController.signal.aborted) continue
        if (switched || steered) {
          turn = await prepareTools(request)
          progress = new ToolProgress(profile)
          repeatHint = ''
          retriedToolText = false
          if (steered && (!stepLimit || toolCount < stepLimit)) finishReason = ''
          if (!isOpen(session)) return
          if (session.nextModel || session.steers?.length || abortController.signal.aborted) continue
        }
        const tools = finishReason ? [] : [...turn.defs, ...turn.mcp.defs]
        if (!finishReason && session.attachments?.length && imagesSupported(model)) {
          tools.unshift(viewAttachmentTool(session.attachments.length))
        }
        const overhead = session.lastUsage ? 0 : Buffer.byteLength(turn.system) + Buffer.byteLength(JSON.stringify(tools))
        await maybeCompact(session, overhead)
        if (!isOpen(session)) return
        if (session.nextModel || session.steers?.length || abortController.signal.aborted) continue
        const assistantId = randomBytes(16).toString('hex')
        const assistantRow: MessageRow = {
          id: assistantId, role: 'assistant', text: '', markdownHtml: '', streaming: true,
          model: model.name || model.id, runId: turnId
        }
        session.rows.push(assistantRow)
        lastRow = assistantRow
        updateSession(session, { messages: [assistantRow] })
        let output = ''
        let last = 0
        const effort = session.effortId
        const think = thinkActivity({
          id: assistantId + ':reasoning', runId: turnId,
          effort: effort !== 'off' ? effortsForModel(model).find(level => level.id === effort)?.label : undefined,
          nextOrdinal: () => stepOrdinal++,
          emit: step => recordActivity(session, step)
        })
        finishThink = think.finish
        const system = finishReason
          ? turn.system + '\n\n' + finishReason + ' Answer the current request now using the results already obtained. State any missing information. No further tools are available.'
          : turn.system + repeatHint
        repeatHint = ''
        // L'API émet le nom avant les arguments, parfois longtemps avant la fin d'une écriture.
        const preparing = new Map<number, number | undefined>()
        const result = await client.chat({
          model, effort, tools, signal: abortController.signal,
          messages: messagesForModel([{ role: 'system', content: system }, ...session.history], model, session.attachments),
          onReasoning: think.preview,
          onToolCall: ({ index, name }) => {
            think.finish()
            if (!isOpen(session) || abortController.signal.aborted) return
            if (!preparing.has(index)) preparing.set(index, undefined)
            if (!name || preparing.get(index) !== undefined || !tools.some(tool => tool.function.name === name)) return
            const ordinal = stepOrdinal++
            preparing.set(index, ordinal)
            const { type, toolIcon } = stepFor(name, {}, undefined)
            recordActivity(session, {
              id: turnId + ':' + ordinal, runId: turnId, ordinal, type, toolIcon,
              label: name, status: 'preparing', toolInput: ''
            })
          },
          onText: delta => {
            if (!isOpen(session)) return
            think.finish()
            output += delta
            const now = Date.now()
            if (now - last >= 80) {
              const visible = replyText(profile, output, true)
              if (!visible) return
              last = now
              assistantRow.text = visible
              assistantRow.markdownHtml = renderPartial(visible, assistantId)
              postTo(session, { messages: [{ ...assistantRow }] })
            }
          }
        })
        if (!isOpen(session)) return
        const visible = replyText(profile, result.text || output)
        output = visible ?? ''
        const usage = tokenUsage(result.usage || {})
        think.finish('completed', usage.reasoning)
        finishThink = undefined
        session.lastUsage = contextReading(usage, model.id)
        const incomplete = result.finish === 'length' || result.finish === 'content_filter'
        const calls = finishReason ? [] : (result.toolCalls || []).filter(call => call.name)
        const ordinals = [...preparing.values()]
        if (visible === undefined && !calls.length && !incomplete && !retriedToolText) {
          retriedToolText = true
          finishReason = t('Le modèle a renvoyé un appel d’outil en texte brut. Aucune commande n’a été exécutée à partir de ce texte.')
          assistantRow.streaming = false
          postTo(session, { messages: [{ ...assistantRow }] })
          continue
        }
        if (finishReason && !output.trim()) output = finishReason
        if (incomplete) {
          const notice = result.finish === 'length'
            ? t('Réponse interrompue à la limite de sortie du modèle.')
            : t('Réponse interrompue par le filtre du fournisseur.')
          output = [output, notice].filter(Boolean).join('\n\n')
        }
        updateSession(session)
        assistantRow.text = output
        assistantRow.markdownHtml = renderMarkdown(output, session.blocks, assistantId, false)
        assistantRow.streaming = false
        if (!calls.length) {
          if (output) {
            const reply: ApiMessage = { role: 'assistant', modelId: model.id, content: output }
            if (result.reasoning) reply.reasoning_content = result.reasoning
            session.history.push(reply)
            if (session.piFile) piAppendEntry(session, piAssistantEntry(session.piLastId, {
              text: output, reasoning: result.reasoning, toolCalls: [],
              modelId: model.id, thinkingLevel: effort, api: model.api, usage: result.usage,
              stopReason: incomplete ? (result.finish === 'length' ? 'length' : 'error') : 'stop'
            }))
          }
          postTo(session, { messages: [{ ...assistantRow }] })
          if (session.steers?.some(item => !item.image || imagesSupported(session.nextModel?.model ?? model))) continue
          break
        }
        const toolCalls = calls.map(call => ({
          id: call.id || 'call_' + randomBytes(8).toString('hex'),
          type: 'function' as const,
          function: { name: call.name, arguments: call.arguments || '{}' }
        }))
        const assistantMessage: ApiMessage = { role: 'assistant', modelId: model.id, content: output, tool_calls: toolCalls }
        if (result.reasoning) assistantMessage.reasoning_content = result.reasoning
        session.history.push(assistantMessage)
        if (session.piFile) {
          piAppendEntry(session, piAssistantEntry(session.piLastId, {
            text: output, reasoning: result.reasoning,
            toolCalls: calls.map((call, i) => ({ ...call, id: toolCalls[i].id })),
            modelId: model.id, thinkingLevel: effort, api: model.api, usage: result.usage, stopReason: 'toolUse'
          }))
        }
        for (let i = 0; i < calls.length; i++) {
          if (!isOpen(session)) return
          const call = calls[i]
          const parsed = normalizeArgs(call.name, JSON.parse(call.arguments || '{}'))
          const args: ToolArguments = call.name === 'run_host_command' && native
            ? commandArgs(parsed, native) : parsed
          const ordinal = ordinals[i] ?? stepOrdinal++
          const step: ToolActivity = {
            id: turnId + ':' + ordinal, runId: turnId, ordinal,
            ...stepFor(call.name, args, root)
          }
          if (isolated && (step.type === 'file_change' || step.readPath)) {
            step.type = 'dynamic_tool'
            step.detail = call.name + ' · ' + args.path
            step.readPath = undefined
          }
          if (step.type === 'file_change' && typeof args.path === 'string') {
            (session.stepPaths ||= {})[step.id] = step.detail || args.path
          }
          recordActivity(session, { ...step, status: 'running' })
          const toolStart = Date.now()
          let content: string
          let status = 'completed'
          const extra: Partial<ToolActivity> = {}
          const available = tools.some(tool => tool.function.name === call.name)
          if (abortController.signal.aborted) {
            content = 'Interrompu par l’utilisateur.'
            status = 'interrupted'
          } else if (finishReason) {
            content = finishReason
            status = 'cancelled'
          } else if (!available) {
            content = t('Outil indisponible pour cette demande. Utilisez les outils proposés.')
            status = 'failed'
          } else if (!await approveTool(session, call.name, args)) {
            content = abortController.signal.aborted ? 'Interrompu par l’utilisateur.' : 'Refusé par l’utilisateur.'
            status = abortController.signal.aborted ? 'interrupted' : 'cancelled'
          } else if (!isOpen(session) || abortController.signal.aborted) {
            content = 'Interrompu par l’utilisateur.'
            status = 'interrupted'
          } else {
            const remote = turn.entries.get(call.name)
            if (call.name === 'view_attachment') {
              const number = args.number === undefined ? session.attachments?.length : args.number
              const upload = typeof number === 'number' && Number.isSafeInteger(number) && number > 0
                ? session.attachments?.[number - 1] : undefined
              if (upload) {
                extra.image = upload
                content = t('Image jointe') + ' #' + number + ' (' + upload.mimeType + ')'
              } else {
                status = 'failed'
                content = t('Image jointe introuvable dans ce fil.')
              }
            } else if (isolated || validationNames.has(call.name)) {
              if (!root) throw new Error('Workspace unavailable')
              const box = usesSandbox(call.name, isolated) ? session.sandbox ??= new Sandbox(root) : undefined
              if (box && ['run_command', 'write_file', 'edit_file'].includes(call.name)) virtualChanges = true
              const report = await validate(call.name, args, root, abortController.signal, box)
              content = report.output
              if (report.failed) status = 'failed'
              if (report.image) extra.image = report.image
              else if (report.screenshot) extra.image = { data: report.screenshot, mimeType: 'image/jpeg' }
            } else if (call.name === 'web_search') {
              const result = await searchWeb(args.query, abortController.signal)
              if (result.error) {
                status = abortController.signal.aborted ? 'interrupted' : 'failed'
                content = t(result.error)
              } else if (result.sources.length) {
                extra.sources = result.sources
                content = JSON.stringify({ sources: result.sources })
              } else {
                content = t('Aucun résultat pour cette recherche web.')
              }
            } else if (call.name === 'tool_search') {
              content = turn.mcp.search(args?.query)
            } else if (call.name === 'skill') {
              const skill = skills.find(item => !item.manual && item.name === args?.name)
              content = await loadSkillBlock(skill, profile) || 'Erreur (skill) : skill indisponible.'
            } else if (remote) {
              try { content = await remote.run(args, session.abort.signal) }
              catch { content = 'Erreur MCP : appel impossible sur ' + call.name }
            } else {
              if (call.name === 'edit_file' || call.name === 'write_file') await review?.watchFile(args.path)
              if (call.name === 'run_host_command') await review?.watchCommand(abortController.signal)
              abortController.signal.throwIfAborted()
              content = root ? await executeTool(call.name, args, root, abortController.signal, skills, image => { extra.image = image }) : 'Erreur : aucun workspace ouvert.'
            }
            if (call.name === 'run_command' || call.name === 'run_host_command') {
              const match = content.match(/^\[code (\S+)\]/)
              if (match && /^\d+$/.test(match[1])) extra.exitCode = Number(match[1])
              extra.output = content.replace(/^\[code [^\]]*\]\n?/, '')
              if (extra.exitCode !== 0) status = 'failed'
            } else if (!isolated && call.name === 'read_file' && !content.startsWith('Erreur (')) {
              extra.readOutput = content
            } else {
              extra.output = content
              if (/^Erreur (?:\(|MCP)/.test(content)) status = 'failed'
            }
          }
          if (!isOpen(session)) return
          if (extra.output === undefined && extra.readOutput === undefined) extra.output = content
          recordActivity(session, { ...step, status, ...extra })
          if (autoCheck && root && !finishReason && !abortController.signal.aborted) {
            if (status === 'completed' && ['write_file', 'edit_file'].includes(call.name)) checks.changed()
            if (call.name === 'project_check') checks.checked()
            if (checks.due && i === calls.length - 1 && (!stepLimit || toolCount + 1 < stepLimit)) {
              const plan = await inspectProject(root).catch(() => undefined)
              if (plan?.report.automatic.length) {
                const options = { check: 'auto', tasks: plan.report.automatic }
                const ordinal = stepOrdinal++
                const check = { id: turnId + ':' + ordinal, runId: turnId, ordinal, ...stepFor('project_check', options, root) }
                recordActivity(session, { ...check, status: 'running' })
                toolCount++
                if (await approveTool(session, 'project_check', options)) {
                  checks.start()
                  const report = await validate('project_check', options, root, abortController.signal)
                  recordActivity(session, { ...check, status: report.failed ? 'failed' : 'completed', output: report.output })
                  content += '\nAutomatic project_check:\n' + report.output
                  if (report.failed && checks.exhausted) finishReason = t('Limite de validation automatique atteinte. Signalez les problèmes restants.')
                  else if (report.failed) content += '\nFix relevant failures and verify again.'
                } else if (abortController.signal.aborted) {
                  if (!isOpen(session)) return
                  recordActivity(session, { ...check, status: 'interrupted' })
                } else {
                  checks.stop()
                  content += '\nAutomatic validation declined. Do not retry.'
                  recordActivity(session, { ...check, status: 'cancelled' })
                }
              } else checks.checked()
            }
          }
          const toolMessage: ApiMessage = { role: 'tool', tool_call_id: toolCalls[i].id, content }
          if (extra.image && call.name === 'read_file') toolMessage.images = [extra.image]
          if (session.piFile) {
            piAppendEntry(session, piToolResultEntry(session.piLastId, toolCalls[i].id, call.name, content,
              status !== 'completed', Date.now() - toolStart, toolMessage.images))
          }
          session.history.push(toolMessage)
          // Les captures sont temporaires. Une pièce jointe est déjà enregistrée avec son message.
          if (extra.image && !toolMessage.images) {
            toolMessage.images = [extra.image]
            transientImages.push(toolMessage)
          }
          if (!finishReason) {
            toolCount++
            if (stepLimit && toolCount >= stepLimit) {
              finishReason = t('Limite d’étapes atteinte ({n}).').replace('{n}', String(stepLimit))
            } else if (progress.repeated(call.name, available ? call.arguments : '', content, status !== 'completed')) {
              if (profile === 'dsh') finishReason = t('Résultats répétés. Fin des appels d’outils.')
              else repeatHint = '\n\nYou repeated a tool call. Use another approach to complete the current user request.'
            }
          }
        }
        postTo(session, { messages: [{ ...assistantRow }] })
      }
      if (session.compactRequested) await maybeCompact(session)
    } catch (error) {
      if (!isOpen(session)) return
      const aborted = error && typeof error === 'object' && (error as { name?: unknown }).name === 'AbortError'
      if (session.abort?.signal.aborted || aborted) {
        finishThink?.('interrupted')
        if (lastRow) {
          lastRow.streaming = false
          if (!lastRow.text && !session.taskPaused) lastRow.text = t('Génération interrompue.')
          lastRow.markdownHtml = renderMarkdown(lastRow.text, session.blocks, lastRow.id, false)
          postTo(session, { messages: [{ ...lastRow }] })
        }
      } else {
        finishThink?.('failed')
        failure = directErrorMessage(error)
        if (lastRow?.streaming) session.rows.pop()
      }
    } finally {
      for (const message of transientImages) delete message.images
    }
    if (!isOpen(session)) return
    const files: FileReview[] = []
    try {
      if (review) files.push(...await review.finish())
      if (virtualChanges && session.sandbox) {
        const report = await session.sandbox.execute('__review__', {}, AbortSignal.timeout(10000))
        for (const change of report.changes ?? []) {
          const file = reviewFile(change, true)
          if (file) files.push(file)
        }
      }
    } catch {
      if (!abortController.signal.aborted) postTo(session, { error: t('Impossible de mémoriser les modifications.') })
    }
    if (files.length) (session.reviews ??= new Map()).set(turnId, files)
    return finishTurn(session, turnId, turnStart, failure)
  }

  async function finishTurn(session: DirectSession, turnId: string, turnStart: number, failure?: string): Promise<void> {
    await session.piQueue
    if (!isOpen(session) || session.turnId !== turnId) return
    for (const step of session.activities?.values() ?? []) {
      if (step.runId === turnId && (step.status === 'preparing' || step.status === 'running')) {
        recordActivity(session, { ...step, status: failure ? 'failed' : 'interrupted' })
      }
    }
    session.compactRequested = false
    applyModelChange(session)
    if (session.steers?.length) session.pendingQueue.unshift(...session.steers)
    session.steers = undefined
    session.busy = false
    session.abort = undefined
    const resume = session.resumeAfterPause
    session.resumeAfterPause = undefined
    session.failure = failure
    const duration = Date.now() - turnStart
    session.durations ??= new Map()
    session.durations.set(turnId, duration)
    if (session.thread) session.thread.updatedAt = new Date().toISOString()
    const files = session.reviews?.get(turnId)
    if (failure) showSession(session)
    else updateSession(session, { durations: [[turnId, duration]],
      summaries: files ? [reviewSummary(turnId, files)] : undefined })
    historyActivity(session)
    trimBackground()
    if (session.taskPaused && resume) {
      session.pendingQueue.unshift(resume)
      return sendQueued(session)
    }
    if (!failure && !session.taskPaused && session.pendingQueue.length) return sendQueued(session)
  }

  function newSession(session: DirectSession): DirectSession {
    return {
      models: session.models, model: session.nextModel?.model ?? session.model,
      effortId: session.nextModel ? session.nextModel.effortId : session.effortId,
      mode: session.mode, sandboxOnly: session.sandboxOnly, history: [], rows: [],
      blocks: new Map(), busy: false, pendingQueue: [], taskPaused: false
    }
  }

  function trimBackground(): void {
    // Garder les étapes et les revues récentes sans accumuler de workers inactifs.
    const idle = [...background].filter(session =>
      !session.busy && !session.taskPaused && !session.pendingQueue.length && session.piFile)
    idle.sort((a, b) => (b.thread?.updatedAt ?? '').localeCompare(a.thread?.updatedAt ?? ''))
    for (const session of idle.slice(3)) {
      background.delete(session)
      resetSandbox(session)
    }
  }

  function replaceSession(session: DirectSession): void {
    const previous = directSession
    if (previous === session) return
    if (previous?.thread && previous.turnId) background.add(previous)
    else if (previous) resetSandbox(previous)
    background.delete(session)
    directSession = session
    trimBackground()
    showSession(session)
  }

  async function receive(data: WebviewMessage): Promise<unknown> {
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
          void watchTheos()
          return showSession(directSession)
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
      case 'refreshModels': return deepaiModels(true)
      case 'checkModels':
        if (directSession?.model && !directSession.busy && modelCatalog && modelCatalog.expires <= Date.now()) return deepaiModels(true)
        return
      case 'reconnect':
        if (directSession?.model) {
          return showSession(directSession)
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
      case 'model': {
        if (!data.text || typeof data.text !== 'object' || Array.isArray(data.text)) return
        return setDirectModel(data.text as { model?: string; effort?: string })
      }
      case 'mode':
      case 'sandboxOnly': {
        const session = directSession
        if (!session?.model || session.busy) return
        if (data.type === 'mode') {
          const mode = permissionMode(data.text)
          if (!mode) return
          session.mode = mode
        } else {
          if (typeof data.text !== 'boolean') return
          session.sandboxOnly = data.text
          if (session.sandboxOnly && ![...background].some(other => other.busy && !other.sandboxOnly)) void closeAllMcp()
        }
        const prefs = { permissionMode: session.mode, sandboxOnly: Boolean(session.sandboxOnly) }
        const write = settingsWrite.then(() => savePluginSettings(prefs))
        settingsWrite = write
        const saved = await write
        if (session !== directSession || write !== settingsWrite) return
        if (!saved) void window.showWarningMessage(t('Mode appliqué pour cette session. Impossible de sauvegarder les autorisations pour le prochain démarrage.'))
        return post({ state: directState() })
      }
      case 'files': {
        if (typeof data.text !== 'string') return
        return suggestFiles(data.text, data.request)
      }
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
        const values = data.text.filter((value): value is string => typeof value === 'string')
        const paths = await Promise.all(values.map(async (value: string) => {
          const folder = /[\\/]$/.test(value)
          const ref = folder ? folderReference(cwd, value) : fileReference(cwd, value)
          if (!ref) return
          try {
            if (!folder) {
              const file = await resolveMention(cwd, ref.path)
              if (file) return { value, path: ref.path, absolute: file, line: ref.line }
            }
            const absolute = !ref.line && await resolveFolderMention(cwd, ref.path)
            if (absolute) return { value, path: ref.path, absolute, folder: true }
          } catch { /* Une référence absente reste du texte. */ }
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
        const text = typeof data.id === 'string' && typeof data.index === 'number'
          ? directSession?.blocks.get(data.id)?.[data.index] : undefined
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
      case 'viewChanges': return showReview(data.text)
      case 'openChange': return showReview(data.text, data.index)
      case 'openStep': {
        const rel = typeof data.id === 'string' ? directSession?.stepPaths?.[data.id] : undefined
        const cwd = currentFolder()
        const ref = cwd && rel && fileReference(cwd, rel)
        if (ref) return openReference(ref, Boolean('folder' in ref && ref.folder))
        return post({ error: 'Ce fichier est introuvable ou inaccessible dans ce projet.' })
      }
      case 'commands': {
        const session = directSession
        if (!session) return post({ request: data.request, catalog: { skills: [], commands: [], tools: [] }, editor: [] })
        const root = currentFolder()
        const showSkills = (await desktopSettings()).client.showSkillsInSlashMenu !== false
        const profile = profileForModel(session.nextModel?.model ?? session.model)
        const skills = showSkills ? (await sessionSkills(session, root, profile)).filter(skill => skill.userInvocable) : []
        const catalog = session.sandboxOnly ? { entries: new Map(), failed: [] } : await ensureMcpTools(root, profile)
        const hint = catalog.failed.length ? 'MCP indisponible · ' + catalog.failed.join(', ') : undefined
        return post({ request: data.request, catalog: { skills, commands: [], tools: [...catalog.entries.keys()] }, hint, editor: [] })
      }
      case 'link': {
        if (typeof data.text !== 'string' || data.text.length > 4096) return
        if (/^[a-z]:(?:\/(?!\/)|%5c)/i.test(data.text)) {
          let path
          try { path = decodeURIComponent(data.text) } catch { return }
          return openReference(fileReference(currentFolder(), path), false)
        }
        const ref = markdownFileLink(data.text)
        if (ref) return openReference(ref, Boolean('folder' in ref && ref.folder))
        let target
        try { target = Uri.parse(data.text) } catch { return }
        if (!['http', 'https', 'mailto'].includes(target.scheme)) return
        return env.openExternal(target)
      }
      case 'compact':
        if (directSession) return requestCompaction(directSession)
        return
      case 'toolApproval': {
        const session = directSession
        const approval = session?.approval
        if (approval && data.target === session?.turnId && data.id === approval.request.id && typeof data.allow === 'boolean') {
          approval.decide(data.allow)
        }
        return
      }
      case 'stop': {
        const session = directSession
        if (!session) return
        session.pendingQueue = []
        session.steers = undefined
        session.resumeAfterPause = undefined
        session.taskPaused = false
        session.abort?.abort()
        return post({ state: directState() })
      }
      case 'pause': {
        const session = directSession
        if (!session) return
        if (data.resume) {
          if (!session.taskPaused || session.busy) return
          if (session.pendingQueue.length) return sendQueued(session)
          return directSend(session, t('Reprends la tâche interrompue là où tu en étais. Vérifie l’état actuel avant de poursuivre.'))
        }
        if (session.busy && data.target === session.turnId) {
          session.taskPaused = true
          session.abort?.abort()
        }
        return
      }
      case 'queueAction': {
        const session = directSession
        if (!session) return
        const index = session.pendingQueue.findIndex(item => item.id === data.id)
        if (index < 0) return post({ state: directState() })
        const item = session.pendingQueue[index]
        if (data.action === 'steer' || data.action === 'release') {
          if (!session.busy) return sendQueued(session, index)
          if (data.action !== 'steer') return post({ state: directState() })
          const error = imageError(session.nextModel?.model ?? session.model, item.image)
          if (error) return post({ error, state: directState() })
          ;(session.steers ||= []).push(item)
        } else if (data.action !== 'edit' && data.action !== 'cancel') return
        session.pendingQueue.splice(index, 1)
        if (data.action === 'edit') {
          const image = item.image && 'data:' + item.image.mimeType + ';base64,' + item.image.data
          return post({ queueDraft: { text: item.text, image, mentions: [] }, state: directState() })
        }
        return post({ state: directState() })
      }
      case 'newThread': {
        if (directSession?.model) replaceSession(newSession(directSession))
        return
      }
      case 'history': {
        const session = directSession
        const threads = await listPiSessions(currentFolder())
        if (session === directSession) post({ history: threads, fromClock: true })
        return
      }
      case 'selectThread': {
        const session = directSession
        const cwd = currentFolder()
        if (!session || typeof data.text !== 'string' || !/^[\w.-]+\.jsonl$/.test(data.text)) return
        const live = findThread(cwd, data.text)
        if (live) return replaceSession(live)
        if (!cwd) return
        const next = newSession(session)
        const loaded = await loadPiSessionFile(next, piSessionsDir(cwd), data.text, cwd).catch(() => false)
        if (session !== directSession) return
        if (!loaded) return post({ error: t('Impossible de rouvrir cette conversation.') })
        replaceSession(next)
        return
      }
      case 'confirmDelete': {
        const session = directSession
        const cwd = currentFolder()
        if (typeof data.text !== 'string' || !/^[\w.-]+\.jsonl$/.test(data.text)) return
        const target = findThread(cwd, data.text)
        if (target?.busy) return historyActivity(target)
        const file = target ? target.piFile : cwd && join(piSessionsDir(cwd), data.text)
        if (file) {
          try { await unlink(file) } catch { return }
        }
        if (target) {
          background.delete(target)
          resetSandbox(target)
          target.thread = undefined
          if (target === directSession) return replaceSession(newSession(target))
        }
        if (session !== directSession) return
        return post({ state: directState() })
      }
      case 'send': case 'queue': case 'steer': {
        if (!directSession || typeof data.text !== 'string') return
        if (data.text.length > 100000) return post({ error: 'Le message dépasse 100 000 caractères.' })
        const text = data.text.trimEnd()
        if (!text && !data.image) return
        if (text === '/compact' && !data.image) return requestCompaction(directSession, true)
        const image = parseImage(data.image)
        if (data.image && !image) return post({ error: t('Image invalide. Formats acceptés : PNG, JPEG, WebP ou GIF, 10 Mo maximum.'), state: directState() })
        if (directSession.busy) {
          const error = imageError(directSession.nextModel?.model ?? directSession.model, image)
          if (error) return post({ error, state: directState() })
          const item = { id: randomBytes(16).toString('hex'), text, image }
          if (directSession.taskPaused && !directSession.resumeAfterPause) {
            directSession.resumeAfterPause = item
            return post({ sent: true, state: directState() })
          }
          if (data.type === 'steer') (directSession.steers ||= []).push(item)
          else directSession.pendingQueue.push(item)
          return post({ sent: true, state: directState() })
        }
        return directSend(directSession, text, image)
      }
    }
  }

  let viewReady = false
  let queuedAttachment: { name: string; text: string } | undefined
  context.subscriptions.push({ dispose: disconnect }, window.registerWebviewViewProvider('pluginDeep.chat', {
    resolveWebviewView(current) {
      view = current
      viewReady = false
      const web = current.webview
      web.options = { enableScripts: true, localResourceRoots: [media, webviewAssets] }
      const nonce = randomBytes(18).toString('base64')
      const asset = (name: string): string => web.asWebviewUri(Uri.joinPath(media, name)).toString()
      const listener = web.onDidReceiveMessage((data: WebviewMessage) => {
        const session = directSession
        return receive(data).catch(() => {
          if (session === directSession) post({ error: 'Action refusée ou interrompue. Vérifiez la conversation avant de réessayer.' })
        })
      })
      const visibility = current.onDidChangeVisibility(() => { void watchTheos() })
      current.onDidDispose(() => {
        listener.dispose()
        visibility.dispose()
        if (view === current) {
          view = undefined
          viewReady = false
          disconnect()
        }
      })
      web.html = readFileSync(Uri.joinPath(media, 'chat.html').fsPath, 'utf8')
        .replaceAll('NONCE', nonce).replace('STYLE_URI', asset('chat.css'))
        .replace('DRAFT_URI', web.asWebviewUri(Uri.joinPath(webviewAssets, 'draft.js')).toString())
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
  register('resetSandbox', () => {
    if (directSession?.busy || !directSession?.sandbox) return
    resetSandbox(directSession)
    return window.showInformationMessage(t('Copie en mémoire réinitialisée.'))
  })
  register('sandboxDiff', async () => {
    const box = directSession?.sandbox
    if (!box || directSession?.busy) return window.showInformationMessage(t('Aucune sandbox disponible ou tâche en cours.'))
    const report = await box.execute('sandbox_diff', {}, new AbortController().signal)
    return window.showTextDocument(await workspace.openTextDocument({ language: 'diff', content: report.output }))
  })
  register('testModels', async () => {
    const client = await ensureDirectClient()
    if (!client || directSession?.busy) return
    const models = await loadModels(false)
    const picks = await window.showQuickPick(models.map(model => ({ label: model.name || model.id, model, description: theosCost(model) })), {
      canPickMany: true, placeHolder: t('Tester les modèles sélectionnés · jusqu’à deux requêtes facturables par modèle')
    })
    if (!picks?.length) return
    const labels = { pass: t('Réussi'), tool: t('Appel d’outil absent ou incorrect'), arguments: t('Arguments incorrects'), answer: t('Résultat mal interprété') }
    const results: string[] = []
    await window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'PluginDeep', cancellable: true }, async (progress, token) => {
      const controller = new AbortController()
      const listener = token.onCancellationRequested(() => controller.abort())
      try {
        for (const { model, label } of picks) {
          if (token.isCancellationRequested || client !== directClient) break
          progress.report({ message: label })
          try {
            const status = await checkModel((messages, tools) => client.chat({ model, messages, tools, signal: controller.signal }))
            results.push(label + ' · ' + labels[status])
          } catch (error) {
            if (!token.isCancellationRequested) results.push(label + ' · ' + directErrorMessage(error))
          }
        }
      } finally { listener.dispose() }
    })
    if (results.length) await window.showInformationMessage(t('Diagnostic des modèles'), { modal: true, detail: results.join('\n') })
  })
  register('chatOpen', () => commands.executeCommand('pluginDeep.chat.focus'))
}

