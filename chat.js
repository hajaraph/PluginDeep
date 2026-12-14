const { randomUUID } = require('node:crypto')
const { basename, normalize } = require('node:path')
const { renderMarkdown } = require('./markdown')
const { compose, displayText, catalog, mcpTool, piSkills, fileReference } = require('./composer')
const english = require('./media/en.json')
const { recordChange, changeSummary, localChange } = require('./changes')

const imageHint = 'Lis directement l’image jointe, sans chercher de fichier ni lancer de script ou d’outil pour la lire. Si tu ne vois pas l’image, signale-le.'
const imageHints = [imageHint, english[imageHint]]
const continuation = 'Reprends la tâche interrompue là où tu en étais. Vérifie l’état actuel avant de poursuivre.'
const rootKey = path => normalize(path).replace(/[\\/]$/, '').toLowerCase()
const active = new Set(['queued', 'preparing', 'starting', 'running', 'waiting'])
// Le statut du fil suit le dernier message, même lorsque celui-ci est en file ou annulé.
function phaseOf(thread) {
  if (thread?.activityRunStatus) return thread.activityRunStatus
  if (thread?.activeRunId && (!active.has(thread.status) || thread.status === 'queued')) return 'running'
  return thread?.status
}
const accessModes = ['approval-required', 'auto', 'auto-accept-edits', 'full-access']
const approvals = { command: 'Commande', 'file-read': 'Lecture de fichier', 'file-change': 'Modification de fichier' }
const user = { createdBy: 'user', creationSource: 'web' }
const sameModel = (a, b) => a.instanceId === b?.instanceId && a.model === b.model
const optionsOf = selection => Array.isArray(selection.options) ? selection.options :
  Object.entries(selection.options || {}).map(([id, value]) => ({ id, value }))
const missingPi = provider => provider?.driver === 'pi' && provider.installed === false
const unavailable = provider => missingPi(provider) || provider?.auth?.status === 'unauthenticated'

function failure(thread, provider) {
  if (provider?.auth?.status === 'unauthenticated') return 'Connectez le compte du fournisseur ou choisissez un autre modèle.'
  if (missingPi(provider)) {
    return 'Pi est introuvable. Fermez complètement l’éditeur puis rouvrez-le pour relancer le serveur.'
  }
  if (phaseOf(thread) !== 'failed') return
  if (/open pi provider session/i.test(thread.lastError)) {
    return provider?.driver === 'pi' && provider.installed ?
      'La dernière session Pi a échoué. Pi est détecté. Vous pouvez reprendre le message.' :
      'Impossible de démarrer la dernière session Pi. Vérifiez le modèle choisi.'
  }
  return {
    usage_limit: 'La limite d’utilisation du fournisseur est atteinte.',
    permission_error: 'Le fournisseur a refusé l’accès. Vérifiez les autorisations du compte.',
    transport_error: 'La connexion au fournisseur a été interrompue.',
    validation_error: 'Le fournisseur a refusé les paramètres du message ou du modèle.',
    provider_error: 'Le fournisseur n’a pas pu traiter la demande. Vérifiez le modèle et votre compte.'
  }[thread.lastErrorClass] || 'La tâche a échoué. Consultez le détail dans DeepAI.'
}

function activityInput(value) {
  if (value == null) return
  const text = typeof value === 'string' ? value.trim() : JSON.stringify(value, (key, entry) =>
    /(?:token|secret|password|authorization|credential|api[-_]?key|private[-_]?key)/i.test(key) ? '[masqué]' : entry, 2)
  return maskedText(text, 4000)
}

function maskedText(text, limit) {
  const safe = text?.replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [masqué]')
    .replace(/(?<![\w.-])(["']?[\w.-]*(?:token|secret|password|authorization|credential|api[-_]?key|private[-_]?key)[\w.-]*["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,}]+)/gi, '$1"[masqué]"')
    .replace(/((?:^|\s)--?[\w-]*(?:token|secret|password|authorization|credential|api[-_]?key)[\w-]*(?:=|\s+))(?:"[^"]*"|'[^']*'|[^\s]+)/gi, '$1[masqué]')
  return safe?.length > limit ? safe.slice(0, limit) + '…' : safe
}

function readText(value, depth = 0) {
  if (depth > 4 || value == null) return
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    const parts = value.map(part => readText(part, depth + 1)).filter(part => typeof part === 'string')
    if (parts.length) return parts.join('\n')
    return
  }
  if (value.type === 'resource') return value.resource?.text
  if (value.type === 'text') return value.text
  return readText(value.result ?? value.content, depth + 1)
}

function activity(item, root, deferredReads) {
  const { id, runId, ordinal, status, type } = item
  if (!id || !runId) return
  let label, detail, command, toolInput, cwd, exitCode, readPath, readOutput, deferredRead
  switch (type) {
    case 'reasoning':
      label = 'Réflexion'
      // Le texte brut ne distingue pas toujours un résumé public du raisonnement interne.
      if (typeof item.summary === 'string') detail = item.summary.slice(0, 600)
      break
    case 'command_execution':
      label = 'Commande'
      command = activityInput(item.input ?? item.command)
      cwd = typeof item.cwd === 'string' ? item.cwd : undefined
      exitCode = Number.isInteger(item.exitCode) ? item.exitCode : undefined
      detail = typeof item.input === 'string' ? item.input.trim().match(/^(?:npm|pnpm|yarn|node|python3?|pytest|cargo|git|go|dotnet|rg|pwsh|powershell|cmd|bash|sh)\b(?: (?:install|run|test|build|lint|check|status|diff|log|show)\b)?/i)?.[0] : undefined
      if (Number.isInteger(item.exitCode)) detail = [detail, 'code ' + item.exitCode].filter(Boolean).join(' · ')
      break
    case 'file_change':
      label = 'Modification de fichier'
      detail = [basename(item.fileName), item.additions != null && '+' + item.additions,
        item.deletions != null && '−' + item.deletions].filter(Boolean).join(' ')
      break
    case 'file_search':
      label = 'Recherche de fichiers'
      detail = [...new Set((item.results || []).map(r => basename(r.fileName)))].slice(0, 3).join(', ')
      break
    case 'web_search': label = 'Recherche web'; break
    case 'dynamic_tool':
      if (status === 'completed' && /^(?:[\w.:-]+[.:_])?(?:deepai_|t3_)?thread_read$/i.test(item.toolName)) {
        label = 'Historique consulté'
        break
      }
      label = mcpTool(item) ? 'Outil MCP' : 'Outil'
      if (/^[\w.:-]{1,160}$/.test(item.toolName || '')) detail = item.toolName
      toolInput = activityInput(item.input ?? item.arguments)
      if (/^read(?:_file)?$/i.test(detail) && toolInput) {
        try {
          const args = JSON.parse(toolInput)
          const path = args?.file_path || args?.path || args?.filePath
          if (typeof path === 'string' && path.trim()) readPath = path
        } catch { /* Les arguments peuvent être du texte ou du JSON tronqué. */ }
        if (status === 'completed' && label === 'Outil' && fileReference(root, readPath)) {
          if (item.outputOmitted) deferredRead = true
          else {
            const text = readText(item.output)
            if (typeof text === 'string') readOutput = maskedText(text, 65536)
          }
        }
      }
      break
    case 'todo_list':
      label = 'Plan · ' + item.steps.filter(s => s.status === 'completed').length + '/' + item.steps.length
      detail = item.steps.find(s => s.status === 'running')?.text.slice(0, 200)
      break
    case 'proposed_plan': label = 'Préparation du plan'; break
    case 'approval_request': label = 'Demande d’approbation'; detail = approvals[item.requestKind]; break
    case 'user_input_request': label = 'Question pour vous'; break
    case 'compaction': label = 'Résumé du contexte'; break
    case 'subagent': label = 'Sous-agent'; break
    case 'checkpoint': label = 'Point de restauration'; break
    case 'system_notice':
      if (item.title !== 'Model capacity') return
      label = status === 'running' ? 'Modèle occupé · en attente de disponibilité' : 'Attente de disponibilité'
      break
    default: return
  }
  if (deferredReads) {
    const pending = deferredReads.get(id)
    if (!deferredRead) deferredReads.delete(id)
    else if (pending?.runId !== runId || pending.readPath !== readPath) deferredReads.set(id, { runId, readPath })
  }
  return { id, runId, ordinal, type, status, label, detail, command, toolInput, cwd, exitCode, readPath, readOutput,
    deferredRead, updatedAt: item.updatedAt }
}

class Chat {
  projects = new Map()
  threads = new Map()
  models = []
  providers = []
  tools = new Set()
  files = new Set()
  folders = new Set()
  mentions = new Map()
  deferredReads = new Map()
  blocks = new Map()
  replies = new Map()
  prompts = new Map()
  runs = new Map()
  checkpoints = new Map()
  mainScopes = new Set()
  changes = new Map()
  requests = new Map()
  drafts = new Map()
  queued = new Map()
  removedRuns = new Set()
  deferred = []
  images = new Map()
  loaded = false
  sending = false

  constructor(client, folder, workspaceState, notify, origin, locale, capture) {
    this.capture = capture
    this.client = client
    this.origin = origin
    this.imageHint = locale === 'en-US' ? english[imageHint] : imageHint
    this.continuation = locale === 'en-US' ? english[continuation] : continuation
    this.folder = folder
    this.workspaceState = workspaceState
    this.resume = workspaceState.get('conversation')
    this.notify = notify
  }

  start() {
    const report = error => this.notify({ error: error.message })
    this.client.subscribe('subscribeServerConfig', {}, item => {
      const config = item.config || item.payload
      if (config?.settings) {
        const { defaultModelSelection, defaultRuntimeMode, projectSettingsOverrides, projectSettingsFolded } = config.settings
        this.desktop = { defaultModelSelection, defaultRuntimeMode, projectSettingsOverrides, projectSettingsFolded }
      }
      if (config?.providers) {
        this.configured = true
        this.providers = config.providers
        this.models = this.providers.filter(p => p.enabled && p.auth?.status !== 'unauthenticated')
          .flatMap(p => p.models.map(m => ({
            label: (m.name || m.slug).replace(/^(GPT-\d+(?:\.\d+)?)-(Astra|Sol|Terra|Luna)$/, '$1 $2'),
            description: p.displayName || p.instanceId,
            selection: { instanceId: p.instanceId, model: m.slug },
            effort: m.capabilities?.optionDescriptors?.find(d => d.type === 'select' && d.options?.length &&
              (['thinking', 'reasoningEffort', 'reasoning_effort', 'effort'].includes(d.id) ||
                d.id === 'variant' && d.options.some(o => ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(o.id))))
          })))
      }
      this.update()
    }, report)
    this.client.subscribe('orchestration.subscribeShell', {}, item => this.shell(item), report)
  }

  shell(item) {
    if (item.kind === 'snapshot') {
      // Les enrichissements de dépôts peuvent omettre les fils créés entre-temps.
      if (this.loaded && item.resolvedRepositoryIdentityRoots) return
      this.projects = new Map(item.snapshot.projects.map(p => [p.id, p]))
      const previous = this.threads
      this.threads = new Map(item.snapshot.threads.map(t => [t.id, t]))
      if (this.loaded) for (const thread of this.threads.values()) this.notifyActivity(previous.get(thread.id), thread)
    } else if (item.kind === 'project.updated') this.projects.set(item.project.id, item.project)
    else if (item.kind === 'project.removed') this.projects.delete(item.projectId)
    else if (item.kind === 'thread.updated' && item.location === 'active') {
      const previous = this.threads.get(item.thread.id)
      this.threads.set(item.thread.id, item.thread)
      this.notifyActivity(previous, item.thread)
    }
    else if (item.kind === 'thread.removed' || item.kind === 'thread.updated') this.threads.delete(item.threadId || item.thread.id)
    else return

    if (!this.loaded) {
      this.loaded = true
      if (!this.folder) this.folder = this.projects.get(this.resume?.projectId)?.workspaceRoot
      const history = this.history()
      const selected = this.resume?.projectId === this.project?.id ? this.resume?.threadId : undefined
      return this.select(selected === null ? null : history.find(t => t.id === selected)?.id || history[0]?.id)
    }
    if (item.kind.startsWith('thread.')) {
      if ((item.threadId || item.thread?.id) !== this.threadId) return
      if (!this.thread) return this.select(null)
    }
    this.update()
    this.flushQueue()
  }

  get project() {
    if (this.folder) return [...this.projects.values()].find(p => rootKey(p.workspaceRoot) === rootKey(this.folder))
  }

  get thread() { return this.threads.get(this.threadId) }

  history() {
    const projectId = this.project?.id
    return [...this.threads.values()].filter(t => t.projectId === projectId && t.lineage?.relationshipToParent !== 'subagent')
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  }

  isBusy(thread) {
    return active.has(phaseOf(thread)) || Boolean(thread.pendingRuntimeRequest)
  }

  notifyActivity(previous, thread) {
    if (!previous || this.isBusy(previous) === this.isBusy(thread) || thread.projectId !== this.project?.id) return
    this.notify({ historyActivity: { id: thread.id, busy: this.isBusy(thread) } })
  }

  canDelete(thread) {
    return !this.sending && !this.isBusy(thread)
  }

  async deleteThread(id) {
    const thread = this.history().find(t => t.id === id)
    if (!thread || !this.canDelete(thread)) return
    await this.dispatch('thread.delete', { threadId: id })
    this.drafts.delete(id)
    this.deferred = this.deferred.filter(entry => entry.threadId !== id)
    if (this.threads.has(id)) this.shell({ kind: 'thread.removed', threadId: id })
    await this.workspaceState.update('pause:' + id, undefined)
    await this.workspaceState.update('reviews', (this.workspaceState.get('reviews') || []).filter(r => r.threadId !== id))
  }

  get projectDefaults() {
    const project = this.project
    return project && this.desktop?.projectSettingsOverrides?.[project.id]
  }

  get model() {
    const chosen = this.drafts.get(this.threadId)?.modelSelection
    if (this.thread && (chosen || this.thread.modelSelection)) return chosen || this.thread.modelSelection
    const local = this.fallback?.modelSelection
    const override = this.projectDefaults?.defaultModelSelection
    // Une valeur nulle explicite désactive le modèle par défaut pour ce projet.
    const project = override === undefined && !this.desktop?.projectSettingsFolded ? this.project?.defaultModelSelection : override
    const global = override === null ? undefined : this.desktop?.defaultModelSelection
    const candidates = this.desktop && !this.threadId
      ? [chosen, project, global, local]
      : [chosen, local, project, global]
    return candidates.find(s => s && (!this.configured || this.models.some(m => sameModel(m.selection, s)))) ||
      this.models.find(m => m.selection.instanceId.startsWith('deepai'))?.selection ||
      this.models[0]?.selection
  }

  get provider() {
    const instanceId = this.model?.instanceId
    return this.providers.find(p => p.instanceId === instanceId)
  }
  get cwd() { return this.thread?.worktreePath || this.folder }
  get modes() {
    const provider = this.provider
    const supported = provider?.supportedRuntimeModes
    return provider ? accessModes.filter(mode => !supported || supported.includes(mode)) : []
  }
  get mode() {
    const draft = this.drafts.get(this.threadId)
    if (this.thread) return draft?.runtimeMode ?? this.thread.runtimeMode ?? 'approval-required'
    const saved = this.fallback?.modelSelection
    const inherited = saved && sameModel(saved, this.model) ? this.fallback.runtimeMode : undefined
    const desktop = this.threadId ? undefined : this.projectDefaults?.defaultRuntimeMode ?? this.desktop?.defaultRuntimeMode
    const mode = draft?.runtimeMode ?? desktop ?? inherited
    return this.modes.includes(mode) ? mode : 'approval-required'
  }
  get canConfigure() { return this.loaded && !this.loading && !this.sending }
  get phase() {
    const phase = phaseOf(this.thread)
    if (phase === 'cancelled' && this.removedRuns.has(this.thread.latestRunId) &&
        ['completed', 'interrupted'].includes(this.lastWork?.status)) return this.lastWork.status
    return phase
  }
  get runId() {
    const thread = this.thread
    if (thread?.activeRunId) return thread.activeRunId
    if (this.removedRuns.has(thread?.latestRunId) && this.lastWork) return this.lastWork.id
    if (this.phase === 'waiting' && this.lastWork?.status === 'waiting') return this.lastWork.id
    return thread?.latestRunId
  }
  get activeModel() { return this.runs.get(this.runId)?.modelSelection || this.thread?.modelSelection || this.project?.defaultModelSelection || this.model }
  get running() { return active.has(this.phase) }

  get approval() {
    const pending = this.thread?.pendingRuntimeRequest
    const item = this.requests.get(pending?.id)
    if (item && pending?.kind === item.requestKind) return item
  }

  trackApproval(item) {
    if (item.type !== 'approval_request') return
    const { requestId, requestKind, options, status, prompt } = item
    const supported = !options?.length || ['accept', 'decline'].every(d => options.some(o => o.decision === d))
    if (approvals[requestKind] && ['pending', 'running', 'waiting'].includes(status) && supported && prompt?.trim() && prompt.length <= 2000) {
      this.requests.set(requestId, item)
    } else this.requests.delete(requestId)
  }

  async respond(item, decision) {
    if (!item || item !== this.approval || !['accept', 'decline'].includes(decision)) return
    this.requests.delete(item.requestId)
    try {
      await this.dispatch('runtime-request.respond', { threadId: this.threadId, requestId: item.requestId, decision })
    } catch {
      this.notify({ error: 'Réponse non confirmée. Vérifiez la demande dans DeepAI.' })
    }
    this.update()
  }

  catalog() {
    const { skills, commands } = catalog(this.provider, this.cwd, this.localSkills)
    return { skills: [...skills.values()], commands: [...commands.values()], tools: [...this.tools] }
  }

  skillPath(name) {
    const { available } = catalog(this.provider, this.cwd, this.localSkills)
    return available.find(item => item.name === name && item.enabled && item.userInvocable !== false)?.path
  }

  async refreshCatalog() {
    const { provider, cwd } = this
    if (!provider || !cwd) return
    const { instanceId } = provider
    const cached = this.refreshed
    if (cached?.instanceId === instanceId && cached.cwd === cwd && Date.now() - cached.time < 60000) return cached.pending
    const pending = provider.driver === 'pi' ? piSkills(cwd) : this.client.call('server.refreshProviders', { instanceId, cwd })
    this.refreshed = { instanceId, cwd, time: Date.now(), pending }
    const result = await pending
    if (this.refreshed?.pending !== pending || this.provider?.instanceId !== instanceId || this.cwd !== cwd) return
    if (provider.driver === 'pi') this.localSkills = result
    else {
      const fresh = result.providers.find(p => p.instanceId === instanceId)
      if (fresh) this.providers = this.providers.map(p => p.instanceId === instanceId ?
        { ...p, skills: fresh.skills, slashCommands: fresh.slashCommands, workspaceSnapshots: fresh.workspaceSnapshots } : p)
    }
  }

  async setModel(request) {
    if (!this.canConfigure) return
    const target = this.models.find(m => sameModel(m.selection, request))
    if (!target) return this.notify({ error: 'Ce modèle n’est plus disponible.' })
    const current = this.model
    const same = sameModel(target.selection, current)
    let modelSelection = target.selection
    if (request.effort !== undefined) {
      const d = target.effort
      if (!same || !d?.options.some(o => o.id === request.effort)) return this.notify({ error: 'Niveau de réflexion indisponible.' })
      const options = optionsOf(current).filter(o => o.id !== d.id)
      modelSelection = { ...target.selection, options: [...options, { id: d.id, value: request.effort }] }
    } else if (same) return
    const original = this.thread?.modelSelection
    if (original?.instanceId === modelSelection.instanceId && !sameModel(modelSelection, original) &&
        this.providers.find(p => p.instanceId === original.instanceId)?.requiresNewThreadForModelChange) {
      return this.notify({ error: 'Ce fournisseur exige une nouvelle conversation pour changer de modèle.' })
    }
    if (current?.instanceId !== modelSelection.instanceId) this.localSkills = this.refreshed = undefined
    this.setDraft({ modelSelection })
  }

  async setMode(runtimeMode) {
    if (!this.canConfigure || runtimeMode === this.mode) return
    if (!this.modes.includes(runtimeMode)) return this.notify({ error: 'Accès indisponible pour ce fournisseur.' })
    this.setDraft({ runtimeMode })
  }

  setDraft(change) {
    const draft = { ...this.drafts.get(this.threadId), ...change }
    this.drafts.set(this.threadId, draft)
    if (this.threadId && !this.modes.includes(this.mode)) draft.runtimeMode = 'approval-required'
    this.saveDefaults()
    this.update()
  }

  modelInfo(selection) {
    const model = this.models.find(m => sameModel(m.selection, selection))
    const d = model?.effort
    const value = d && (optionsOf(selection).find(o => o.id === d.id)?.value ?? d.currentValue)
    const effort = d?.options.find(o => o.id === value) || d?.options.find(o => o.isDefault)
    return { model, d, effort }
  }

  update(changedRuns) {
    const thread = this.thread
    const runId = this.runId
    const selection = this.model
    const { model, d, effort } = this.modelInfo(selection)
    const running = this.running
    const current = running ? this.modelInfo(this.activeModel) : undefined
    const queue = [...this.queued.values()].sort((a, b) => a.position - b.position)
    queue.push(...this.deferred.filter(q => q.threadId === this.threadId))
    const durations = changedRuns?.flatMap(run => {
      const ms = Date.parse(run.completedAt) - Date.parse(run.startedAt)
      return run.status === 'completed' && ms >= 0 ? [[run.id, ms]] : []
    })
    this.notify({ durations, state: {
      project: this.folder && basename(this.folder), title: thread?.title,
      model: model?.label || selection?.model, provider: model?.description || selection?.instanceId,
      models: this.models.map(({ label, description, selection }) => ({ label, description, ...selection })),
      selected: model?.selection, effort: effort?.label, effortId: effort?.id,
      levels: d?.options.map(({ id, label }) => ({ id, label })),
      needsAccount: this.configured && !this.models.length && !selection, ready: this.loaded && !this.loading,
      running, runId, sending: this.sending,
      activeModel: current?.model?.label || this.activeModel?.model, activeEffort: current?.effort?.label,
      queue: queue.map(({ id, label, local, held, runtimeMode, message }) => ({
        id, label, local, held, runtimeMode, editable: !!message && !message.delegatedCompletion && !message.notification
      })),
      submitting: this.submitting, imageHint: this.imageHint,
      phase: this.phase, startedAt: thread?.activityRunStartedAt || thread?.latestRunStartedAt || thread?.latestRunRequestedAt,
      pending: Boolean(thread?.pendingRuntimeRequest), approval: approvals[this.approval?.requestKind],
      goalStatus: this.goalStatus, pauseTarget: this.goalStatus ? thread.appGoal.id : runId,
      taskPaused: this.phase === 'interrupted' && !!runId && this.workspaceState.get('pause:' + thread.id) === runId,
      mode: this.mode, modes: this.modes,
      failed: this.phase === 'failed', failure: failure(thread, this.provider),
      unavailable: unavailable(this.provider)
    } })
  }

  get defaultsKey() { return this.folder && 'defaults:' + rootKey(this.folder) }

  saveDefaults() {
    const defaults = { modelSelection: this.model, runtimeMode: this.mode }
    if (this.defaultsKey) this.workspaceState.update(this.defaultsKey, defaults).then(undefined, () =>
      this.notify({ error: 'Impossible de mémoriser les réglages de ce projet.' }))
    return defaults
  }

  newThread() {
    if (!this.loaded || this.sending) return
    this.select(null, this.saveDefaults())
  }

  select(id, defaults) {
    this.rewind?.finish(false)
    this.unsubscribe?.()
    if (this.threadId !== id) this.baseline = undefined
    this.images.clear()
    this.lastImage = undefined
    this.threadId = id || null
    this.drafts.delete(null)
    this.fallback = defaults ?? (!id && this.defaultsKey ? this.workspaceState.get(this.defaultsKey) : undefined)
    this.tools.clear()
    this.files = new Set()
    this.folders = new Set()
    this.draftRefs = undefined
    this.mentions.clear()
    this.deferredReads.clear()
    this.blocks.clear()
    this.replies.clear()
    this.changes.clear()
    this.queued.clear()
    this.lastWork = undefined
    this.removedRuns.clear()
    this.requests.clear()
    this.runs.clear()
    this.prompts.clear()
    this.checkpoints.clear()
    this.mainScopes.clear()
    this.localSkills = this.refreshed = undefined
    this.loading = Boolean(id)
    this.workspaceState.update('conversation', { projectId: this.project?.id, threadId: this.threadId })
    this.notify({ reset: true })
    this.update()
    if (!id) return
    this.unsubscribe = this.client.subscribe('orchestration.subscribeThread',
      { threadId: id, acceptBoundedSnapshot: true }, item => {
        if (this.threadId !== id) return
        const failure = (item.projection?.thread || item.event?.payload)?.rollbackFailure
        if (this.rewind && failure?.requestId === this.rewind.commandId) this.rewind.finish(false)
        if (item.kind === 'snapshot') {
          this.loading = false
          const { visibleTurnItems, turnItems, messages } = item.projection
          if (this.baseline) this.bindRun(messages.find(m => m.id === this.baseline.messageId))
          this.runs.clear()
          this.prompts.clear()
          this.mainScopes = new Set((item.projection.checkpointScopes || []).filter(s => s.advancesAppRunCount).map(s => s.id))
          this.checkpoints.clear()
          this.queued.clear()
          this.lastWork = undefined
          this.removedRuns.clear()
          for (const run of item.projection.runs || []) this.trackRun(run)
          const visible = item => this.runs.get(item.runId)?.status !== 'rolled_back'
          const visibleMessages = messages.filter(message => visible(message) && !this.trackQueuedMessage(message))
          const items = (visibleTurnItems?.map(row => row.item) || turnItems || []).filter(visible)
          this.mentions.clear()
          this.deferredReads.clear()
          this.blocks.clear()
          this.replies.clear()
          this.tools = new Set(items.map(mcpTool).filter(Boolean))
          this.requests.clear()
          items.forEach(i => this.trackApproval(i))
          this.changes.clear()
          for (const step of items) recordChange(this.changes, step)
          for (const checkpoint of item.projection.checkpoints || []) {
            if (!visible(checkpoint)) continue
            this.checkpoints.set(checkpoint.id, checkpoint)
            recordChange(this.changes, { ...checkpoint, type: 'checkpoint' })
          }
          const summaries = [...this.changes.keys()].map(runId => this.summary(runId))
          this.notify({ reset: true, earlier: item.hasMoreHistory, messages: this.rows(visibleMessages),
            activities: items.map(item => activity(item, this.cwd, this.deferredReads)).filter(Boolean), summaries })
          this.update(item.projection.runs)
          this.flushQueue()
        } else if (['run.created', 'run.updated'].includes(item.event?.type)) {
          this.trackRun(item.event.payload)
          this.update([item.event.payload])
          this.flushQueue()
        } else if (item.event?.type === 'checkpoint-scope.created') {
          if (item.event.payload.advancesAppRunCount) this.mainScopes.add(item.event.payload.id)
        } else if (item.event?.type === 'checkpoint.captured') {
          const checkpoint = item.event.payload
          this.checkpoints.set(checkpoint.id, checkpoint)
          if (recordChange(this.changes, { ...checkpoint, type: 'checkpoint' })) {
            this.notify({ summaries: [this.summary(checkpoint.runId)] })
          }
        } else if (item.event?.type === 'turn-item.updated') {
          if (item.event.payload.type === 'approval_request') {
            this.trackApproval(item.event.payload)
            this.update()
          }
          const tool = mcpTool(item.event.payload)
          if (tool) this.tools.add(tool)
          const step = activity(item.event.payload, this.cwd, this.deferredReads)
          if (step) {
            const changed = recordChange(this.changes, item.event.payload)
            this.notify({ activities: [step], ...(changed && { summaries: [this.summary(step.runId)] }) })
            if (changed && step.type === 'file_change' && step.status === 'completed') {
              this.rememberChange(item.event.payload).catch(() => this.notify({ error: 'Impossible de mémoriser les modifications.' }))
            }
          }
        } else if (item.event?.type === 'message.updated') {
          const message = item.event.payload
          this.bindRun(message, item.event.runId)
          if (this.trackQueuedMessage(message)) this.update()
          else this.notify({ messages: this.rows([message]) })
        }
      }, error => this.notify({ error: error.message }))
  }

  async loadRead(id) {
    const pending = this.deferredReads.get(id)
    if (!pending || pending.loading) return
    pending.loading = true
    const threadId = this.threadId
    let output
    try {
      const { item } = await this.client.call('orchestration.getTurnItem', { threadId, itemId: id })
      if (item?.id === id && item.threadId === threadId && item.runId === pending.runId) {
        const step = activity(item, this.cwd)
        if (step?.readPath === pending.readPath) output = step.readOutput
      }
    } catch { /* Garder les arguments si le résultat n’est plus disponible. */ }
    if (this.deferredReads.get(id) !== pending) return
    this.deferredReads.delete(id)
    this.notify({ readResult: { id, runId: pending.runId, output } })
  }

  bindRun(message, runId = message?.runId) {
    if (this.baseline && message?.id === this.baseline.messageId && runId) this.baseline.runId = runId
  }

  async rememberChange({ runId, fileName, changes }) {
    const base = this.baseline
    if (!base || base.cwd !== this.cwd || base.runId !== runId) return
    for (const name of changes?.length ? changes.map(c => c.path) : [fileName]) {
      const path = fileReference(base.cwd, name)?.path
      const key = path?.toLowerCase()
      const before = base.files.get(key)
      if (before === undefined) continue
      const pending = localChange(base.cwd, path, before)
      base.pending.set(key, pending)
      const file = await pending
      if (this.baseline !== base || base.pending.get(key) !== pending || !this.changes.has(runId)) continue
      const threadId = this.threadId
      const reviews = (this.workspaceState.get('reviews') || []).filter(r =>
        r.threadId !== threadId || r.runId !== runId || r.path.toLowerCase() !== key)
      if (file) reviews.unshift({ threadId, runId, ...file })
      let bytes = 0
      const recent = reviews.slice(0, 200).filter(r => (bytes += Buffer.byteLength(r.patch)) <= 2 * 1024 * 1024)
      await this.workspaceState.update('reviews', recent)
      if (this.baseline === base && this.changes.has(runId)) this.notify({ summaries: [this.summary(runId)] })
    }
  }

  summary(runId) {
    const run = this.changes.get(runId)
    const local = (this.workspaceState.get('reviews') || []).filter(r => r.threadId === this.threadId && r.runId === runId)
    const summary = changeSummary(this.cwd, runId, run, local)
    run.filesShown = summary.files
    return summary
  }

  async diff(runId) {
    const run = this.changes.get(runId)
    if (!run?.to || run.verified) return run?.patch
    const result = await this.client.call('orchestration.getTurnDiff', {
      threadId: this.threadId, fromTurnCount: run.to - 1, toTurnCount: run.to, ignoreWhitespace: false
    })
    return result.diff
  }

  rows(messages) {
    return messages.map(message => {
      const { id, role, text, context, streaming, runId, createdAt, updatedAt, attachments } = message
      const images = attachments?.filter(a => a.type === 'image').map(image => {
        this.images.set(image.id, image)
        return { id: image.id, name: image.name }
      })
      const hint = role === 'user' && images?.length && imageHints.find(h => text === h || text.endsWith('\n\n' + h))
      const source = hint ? text.slice(0, -hint.length).trimEnd() : text
      const mentions = []
      let body = role === 'user' ? displayText(source, context, mentions, this.cwd) : displayText(source, context)
      // Les Skills réservés aux commandes doivent rester en /nom sur le serveur.
      if (role === 'user' && body.startsWith('/')) {
        const name = body.split(/\s/, 1)[0].slice(1)
        const command = catalog(this.provider, this.cwd, this.localSkills).commands.get(name)
        if (command?.skill) {
          const key = 'command-' + id
          mentions.push({ id: key, name, displayName: command.displayName })
          body = '[ref](t3-context://v1/skill/' + key + ')' + body.slice(name.length + 1)
        }
      }
      for (const mention of mentions) this.mentions.set(mention.id, mention)
      const content = mentions.length ? displayText(source, context, undefined, this.cwd) : body
      if (id && !streaming && (role === 'assistant' || role === 'user')) this.replies.set(id, content)
      else this.replies.delete(id)
      const prompt = role === 'user' && id && runId && !message.notification && !message.delegatedCompletion &&
        (!message.inputIntent || ['turn_start', 'queued_turn'].includes(message.inputIntent))
      if (prompt) this.prompts.set(id, message)
      else this.prompts.delete(id)
      const model = this.modelInfo(this.runs.get(runId)?.modelSelection || this.thread?.modelSelection || this.model).model?.label
      return { id, role, text: content, streaming,
        ...(role === 'user' && { sentAt: createdAt || updatedAt, canRevert: Boolean(prompt) }),
        ...(images?.length && { images }),
        ...(hint && { imageHint: hint }),
        ...(mentions.length && { mentions }),
        ...(['assistant', 'user'].includes(role) && { markdownHtml: renderMarkdown(body, this.blocks, id, streaming) }),
        ...(role === 'assistant' && model && { model }),
        ...(runId && { runId, updatedAt }) }
    })
  }

  async previewImage(id) {
    const dataUrl = await this.imageData(id)
    if (dataUrl) this.notify({ preview: { id, dataUrl } })
  }

  async imageData(id) {
    const image = this.images.get(id)
    if (!image || typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) return
    if (this.lastImage?.id === id) return this.lastImage.dataUrl
    const { mimeType, sizeBytes, name } = image
    if (!/^image\/(png|jpeg|webp|gif)$/.test(mimeType) || !Number.isInteger(sizeBytes) || sizeBytes < 1 || sizeBytes > 10485760) return
    try {
      const { relativeUrl } = await this.client.call('assets.createUrl', {
        resource: { _tag: 'attachment', attachmentId: id, fileName: name, mimeType, disposition: 'inline' }
      })
      const url = new URL(relativeUrl, this.origin)
      if (url.origin !== this.origin || this.images.get(id) !== image) return
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15000) })
      if (!response.ok || Number(response.headers.get('content-length')) > sizeBytes) return
      const chunks = []
      let length = 0
      for await (const chunk of response.body) {
        length += chunk.length
        if (length > sizeBytes || this.images.get(id) !== image) return
        chunks.push(chunk)
      }
      if (length === sizeBytes && this.images.get(id) === image) {
        return 'data:' + mimeType + ';base64,' + Buffer.concat(chunks).toString('base64')
      }
    } catch {
      // Une pièce jointe indisponible conserve son nom dans le fil.
    }
  }

  dispatch(type, data) {
    return this.client.call('orchestration.dispatchCommand', { type, commandId: randomUUID(), ...data })
  }

  trackRun(run) {
    this.runs.set(run.id, run)
    if (run.status === 'rolled_back') {
      if (this.rewind?.runId === run.id) this.rewind.finish(true)
      return
    }
    if (run.status === 'cancelled' && !run.startedAt && run.userMessageId) this.removedRuns.add(run.id)
    else if (run.status !== 'queued' && (!this.lastWork || run.id === this.lastWork.id || run.ordinal >= this.lastWork.ordinal)) {
      this.lastWork = { id: run.id, ordinal: run.ordinal, status: run.status }
    }
    const previous = this.queued.get(run.id)
    if (run.status !== 'queued') {
      this.queued.delete(run.id)
      if (previous?.message && run.status !== 'cancelled') this.notify({ messages: this.rows([previous.message]) })
    } else if (run.userMessageId) this.queued.set(run.id, {
      ...previous, id: run.id, messageId: run.userMessageId,
      held: run.queueHeld, position: run.queuePosition
    })
  }

  trackQueuedMessage(message) {
    if (message.role === 'user' && this.removedRuns.has(message.runId)) return true
    const item = this.queued.get(message.runId)
    if (!item || item.messageId !== message.id || message.role !== 'user') return
    item.message = message
    item.label = displayText(message.text, message.context, undefined, this.cwd).slice(0, 180)
    return true
  }

  async messageDraft(message, attachments = message.attachments || []) {
    let image
    if (attachments.length === 1 && attachments[0].type === 'image') {
      const file = attachments[0]
      this.images.set(file.id, file)
      image = await this.imageData(file.id)
    }
    if (attachments.length && !image) return
    const hint = image && imageHints.find(h => message.text === h || message.text.endsWith('\n\n' + h))
    const source = hint ? message.text.slice(0, -hint.length).trimEnd() : message.text
    const mentions = []
    return { text: displayText(source, message.context, mentions, this.cwd), mentions, image }
  }

  revertTarget(message) {
    const run = this.runs.get(message?.runId)
    if (!run || run.userMessageId !== message.id || !Number.isInteger(run.ordinal) || run.ordinal < 1 ||
        run.status === 'rolled_back' || this.isBusy(this.thread) ||
        this.queued.size || this.deferred.some(q => q.threadId === this.threadId)) return
    const before = run.ordinal - 1
    const runs = [...this.runs.values()]
    if (runs.some(r => active.has(r.status))) return
    const previous = runs.find(r => r.ordinal === before && r.status !== 'rolled_back')
    const checkpoints = [...this.checkpoints.values()]
    if (checkpoints.some(c => c.runId === run.id && c.status === 'stale')) return
    return checkpoints.findLast(c => c.id && c.scopeId && c.status !== 'stale' && (before === 0
      ? c.ordinalWithinScope === 0 && c.appRunOrdinal === null && this.mainScopes.has(c.scopeId)
      : c.appRunOrdinal === before || previous?.checkpointId === c.id))
  }

  async revertMessage(id, confirm) {
    if (!this.canConfigure || !this.thread) return
    const message = this.prompts.get(id)
    const target = this.revertTarget(message)
    if (!target) return this.notify({ error: 'Aucun point de restauration disponible avant ce message.' })
    const { threadId, runId } = this
    this.sending = true
    this.update()
    let timer
    try {
      const draft = await this.messageDraft(message)
      if (!draft) return this.notify({ error: 'Pièce jointe indisponible. La conversation reste inchangée.' })
      if (this.threadId !== threadId || this.prompts.get(id) !== message) return
      const restoreFiles = await confirm(target.status === 'ready')
      if (typeof restoreFiles !== 'boolean') return
      if (this.threadId !== threadId || this.runId !== runId || this.prompts.get(id) !== message ||
          this.revertTarget(message) !== target || (restoreFiles && target.status !== 'ready')) {
        return this.notify({ error: 'La tâche a changé. Vérifiez votre message.' })
      }
      // L’accusé de réception de la commande précède la restauration effective du fil.
      const commandId = randomUUID()
      const completed = new Promise(finish => {
        this.rewind = { commandId, runId: message.runId, finish }
        timer = setTimeout(() => finish(false), 120000)
      })
      await this.dispatch('checkpoint.rollback', { commandId, threadId, checkpointId: target.id, scopeId: target.scopeId, restoreFiles })
      if (!(await completed) || this.threadId !== threadId) throw new Error()
      this.baseline = undefined
      this.select(threadId)
      this.draftRefs = draft.mentions
      this.notify({ queueDraft: draft })
    } catch {
      if (this.threadId === threadId) this.notify({ error: 'Retour non confirmé. Vérifiez le fil dans DeepAI avant de réessayer.' })
    } finally {
      clearTimeout(timer)
      this.rewind = undefined
      this.sending = false
      this.update()
    }
  }

  async queueAction(action, id, target) {
    if (!this.canConfigure || !id) return
    const local = this.deferred.find(q => q.threadId === this.threadId && q.id === id)
    const native = this.queued.get(id)
    if (!local && (!native || (this.running && this.phase !== 'queued' && id === this.runId))) {
      if (action === 'edit') this.notify({ error: 'Ce message a quitté la file.' })
      return
    }
    const threadId = this.threadId
    if (action === 'release' && local && this.justSent?.threadId === threadId && this.justSent.runId === target) return
    if (action === 'steer' && (!this.running || this.phase === 'queued' || !target || target !== this.runId || target === id)) return
    this.sending = true
    this.update()
    try {
      let draft
      if (action === 'edit') {
        const item = local || native
        const { message } = item
        if (!message || message.delegatedCompletion || message.notification) return
        draft = await this.messageDraft(message, item.attachments)
        if (!draft) return this.notify({ error: 'Impossible de récupérer la pièce jointe. Le message reste en file.' })
        if (threadId !== this.threadId || (native && this.queued.get(id)?.message !== message) || id === this.thread?.activeRunId) {
          return this.notify({ error: 'La tâche a changé. Vérifiez votre message.' })
        }
      }
      if (action === 'cancel' || action === 'edit') {
        if (native) await this.dispatch('queued-run.cancel', { threadId, runId: id })
      } else if (action === 'steer') {
        if (native) await this.dispatch('queued-message.promote-to-steer', { threadId, queuedRunId: id, targetRunId: target })
        else await this.deliver({ ...local, modelSelection: this.activeModel }, { type: 'steer_active', targetRunId: target })
      } else if (action === 'release' && !this.running && this.runId === target) {
        if (native?.held) return await this.dispatch('queue.resume', { threadId })
        if (!local || this.queued.size || this.deferred.find(q => q.threadId === threadId) !== local) return
        await this.deliver(local, { type: 'start_immediately' })
        this.justSent = { threadId, runId: target }
      } else return
      if (local) this.deferred = this.deferred.filter(entry => entry !== local)
      else this.queued.delete(id)
      if (draft) {
        this.draftRefs = draft.mentions
        this.notify({ queueDraft: draft })
      }
    } catch {
      if (local) local.blocked = true
      this.notify({ error: 'Action non confirmée. Vérifiez la file avant de réessayer.' })
    } finally {
      this.sending = false
      this.update()
      if (action === 'cancel' || action === 'edit') this.flushQueue()
    }
  }

  flushQueue() {
    if (!this.canConfigure || this.queued.size || !['completed', 'idle'].includes(this.phase)) return
    const next = this.deferred.find(q => q.threadId === this.threadId)
    if (next && !next.blocked) return this.queueAction('release', next.id, this.runId)
  }

  async deliver(packet, dispatchMode) {
    const { threadId, id: messageId, message, modelSelection, runtimeMode, attachments } = packet
    if (threadId !== this.threadId || packet.cwd !== this.cwd) throw new Error()
    if (dispatchMode.type === 'start_immediately') {
      const cwd = this.cwd
      const previous = this.runId
      const paths = attachments.length ? undefined : packet.paths
      const files = await this.capture?.(cwd, paths).catch(() => undefined)
      if (this.threadId !== threadId || this.cwd !== cwd || this.running || previous !== this.runId) throw new Error()
      if (this.thread && runtimeMode !== (this.thread.runtimeMode || 'approval-required')) {
        await this.dispatch('thread.runtime-mode.set', { threadId, runtimeMode })
        if (this.threadId !== threadId || !this.thread || this.running || previous !== this.runId) throw new Error()
        this.threads.set(threadId, { ...this.thread, runtimeMode })
      }
      this.baseline = files?.size ? { files, cwd, messageId, pending: new Map() } : undefined
    }
    await this.dispatch('message.dispatch', {
      ...user, threadId, messageId, ...message, modelSelection, attachments, dispatchMode
    })
  }

  async send(text, image, delivery = 'send', target) {
    if (!this.canConfigure) return
    const steer = delivery === 'steer'
    const queue = delivery === 'queue'
    if (steer || queue) {
      if (!this.running || !target || this.runId !== target || (steer && this.phase === 'queued')) {
        return this.notify({ error: 'La tâche a changé. Vérifiez votre message.' })
      }
    } else if (this.running) return
    if (!text && !image) return
    let upload
    if (image !== undefined) {
      const prefix = typeof image === 'string' && image.length <= 14000000 && /^data:(image\/(png|jpeg|webp|gif));base64,/.exec(image)
      const bytes = prefix && Buffer.from(image.slice(prefix[0].length), 'base64')
      if (!bytes?.length || bytes.length > 10485760 || bytes.toString('base64') !== image.slice(prefix[0].length)) {
        return this.notify({ error: 'Image invalide. Formats acceptés : PNG, JPEG, WebP ou GIF, 10 Mo maximum.' })
      }
      upload = { type: 'image', name: 'image.' + prefix[2], mimeType: prefix[1], sizeBytes: bytes.length, dataUrl: image }
    }
    if (!this.folder || !this.model) throw new Error('Sélectionnez un projet et un modèle.')
    const modelSelection = steer ? this.activeModel : this.model
    const runtimeMode = this.mode
    const provider = this.providers.find(p => p.instanceId === modelSelection.instanceId)
    if (unavailable(provider)) return this.update()
    if (!steer && provider && !this.modes.includes(runtimeMode)) return this.notify({ error: 'Sélectionnez un accès compatible avec ce fournisseur.' })
    const prompt = upload ? [text, this.imageHint].filter(Boolean).join('\n\n') : text
    const { skills } = catalog(provider, this.cwd, this.localSkills)
    const files = this.draftRefs?.length ? new Set(this.files) : this.files
    const folders = this.draftRefs?.length ? new Set(this.folders) : this.folders
    for (const ref of this.draftRefs || []) {
      if (ref.path) (ref.folder ? folders : files).add(ref.path)
      if (ref.name && !skills.has(ref.name)) skills.set(ref.name, ref)
    }
    const composed = compose(prompt, files, skills, this.cwd, folders)
    if (!composed) return this.notify({ error: 'Limitez le message à 200 références et 100 000 caractères.' })
    const { paths, ...message } = composed
    this.sending = true
    this.submitting = upload ? 'Envoi de l’image…' : 'Envoi du message…'
    this.update()
    const title = text.split('\n')[0].slice(0, 80).trim() || 'Discussion'
    try {
      if (!this.threadId) {
        let project = this.project
        if (!project) {
          project = await this.client.call('projects.mutate', {
            type: 'project.create', commandId: randomUUID(), projectId: randomUUID(),
            title: basename(this.folder), workspaceRoot: this.folder
          })
          this.projects.set(project.id, project)
        }
        const threadId = randomUUID()
        await this.dispatch('thread.create', {
          ...user, threadId, projectId: project.id, title, modelSelection,
          runtimeMode, interactionMode: 'default', branch: null, worktreePath: null
        })
        this.select(threadId, { modelSelection, runtimeMode })
      }
      const threadId = this.threadId
      const messageId = randomUUID()
      let attachments = []
      if (upload) {
        const result = await this.client.call('assets.persistChatAttachments', { threadId, messageId, attachments: [upload] })
        const saved = result?.attachments?.[0]
        if (threadId !== this.threadId || result?.attachments?.length !== 1 || saved?.type !== 'image' ||
            !saved.id || saved.mimeType !== upload.mimeType || saved.sizeBytes !== upload.sizeBytes) {
          return this.notify({ error: 'Impossible de joindre l’image.' })
        }
        attachments = result.attachments
        this.lastImage = { id: attachments[0].id, dataUrl: upload.dataUrl }
      }
      if ((steer || queue) && (!this.running || this.runId !== target)) return this.notify({ error: 'La tâche a changé. Vérifiez votre message.' })
      const packet = { threadId, id: messageId, message, paths, modelSelection, runtimeMode, attachments, cwd: this.cwd }
      // DeepAI stocke les droits sur le fil, pas sur les messages en attente.
      if (queue && (runtimeMode !== (this.thread.runtimeMode || 'approval-required') || this.deferred.some(q => q.threadId === threadId))) {
        this.deferred.push({ ...packet, label: text.slice(0, 180), local: true })
      } else {
        await this.deliver(packet, steer ? { type: 'steer_active', targetRunId: target } :
          { type: queue ? 'queue_after_active' : 'start_immediately' })
      }
      if (delivery !== 'resume') this.draftRefs = undefined
      this.notify(delivery === 'resume' ? { resumed: true } : { sent: true })
      if (this.workspaceState.get('pause:' + threadId)) await this.workspaceState.update('pause:' + threadId, undefined)
    } finally {
      this.submitting = undefined
      this.sending = false
      this.update()
    }
  }

  get goalStatus() {
    const goal = this.thread?.appGoal
    if (goal?.id && ['active', 'paused'].includes(goal.status)) return goal.status
  }

  async togglePause(target, resume) {
    const threadId = this.threadId
    if (!this.loaded || this.loading || this.sending || !threadId || !target || typeof resume !== 'boolean') return
    const goal = this.thread?.appGoal
    const goalStatus = this.goalStatus
    if (goalStatus) {
      if (target !== goal.id || resume !== (goalStatus === 'paused')) return
    } else {
      if (target !== this.runId) return
      if (resume) {
        if (this.phase !== 'interrupted' || this.workspaceState.get('pause:' + threadId) !== target) return
        return this.send(this.continuation, undefined, 'resume')
      }
      if (!this.running || this.workspaceState.get('pause:' + threadId) === target) return
    }
    this.sending = true
    this.update()
    try {
      if (!goalStatus) {
        await this.dispatch('run.interrupt', { threadId, runId: target })
        await this.workspaceState.update('pause:' + threadId, target)
        return
      }
      await this.dispatch(resume ? 'app-goal.resume' : 'app-goal.pause', { threadId, goalId: goal.id })
      const thread = this.threads.get(threadId)
      if (thread?.appGoal?.id === goal.id && thread.appGoal.status === goalStatus) {
        this.threads.set(threadId, { ...thread, appGoal: { ...thread.appGoal, status: resume ? 'active' : 'paused' } })
      }
    } catch {
      this.notify({ error: goalStatus ? 'Impossible de modifier l’objectif. Vérifiez son état dans DeepAI.' :
        'Pause non confirmée. Vérifiez la tâche dans DeepAI.' })
    } finally {
      this.sending = false
      this.update()
    }
  }
}

module.exports = { Chat }
