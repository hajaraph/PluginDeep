const vscode = require('vscode')
const { basename, dirname, isAbsolute, normalize } = require('node:path')
const { randomBytes } = require('node:crypto')
const { readFileSync } = require('node:fs')
const server = require('./server')
const { Chat } = require('./chat')
const { reverseEdits, captureFiles } = require('./changes')
const { reviewHtml } = require('./review')
const { markdownFileLink } = require('./markdown')
const { projectFiles, fileReference, folderReference, resolveFolderMention, resolveMention } = require('./composer')
const { rpc } = require('./rpc')
const { localOrigin, formatSelection } = require('./helpers')
const english = require('./media/en.json')

function activate(context) {
  const { window, workspace, commands, env, Uri } = vscode
  const media = Uri.joinPath(context.extensionUri, 'media')
  const locale = /^fr(?:-|$)/i.test(env.language) ? 'fr' : 'en-US'
  const translations = locale === 'fr' ? {} : english
  const t = text => translations[text] ?? text
  let view, chat, client, origin, retry, timer
  let generation = 0
  const previews = new Map()
  context.subscriptions.push(workspace.registerTextDocumentContentProvider('plugindeep-diff', {
    provideTextDocumentContent: uri => previews.get(uri.path)
  }))
  const mcpCommands = { mcpList: 'workbench.mcp.listServer', mcpResources: 'workbench.mcp.browseResources' }

  function register(id, action) {
    context.subscriptions.push(commands.registerCommand('pluginDeep.' + id, action))
  }

  function post(message) {
    view?.webview.postMessage(message)
  }

  function disconnect() {
    generation++
    clearTimeout(retry)
    clearTimeout(timer)
    client?.close()
    client = chat = undefined
    commands.executeCommand('setContext', 'pluginDeep.open', false)
  }

  function currentFolder() {
    const file = window.activeTextEditor?.document.uri
    const folder = (file && workspace.getWorkspaceFolder(file)) || workspace.workspaceFolders?.[0]
    return folder?.uri.scheme === 'file' ? folder.uri.fsPath : undefined
  }

  async function open(reconnect = true) {
    disconnect()
    if (!view) return commands.executeCommand('pluginDeep.chat.focus')
    const id = generation
    post({ connection: 'connecting' })
    if (env.remoteName || process.platform !== 'win32' || !workspace.isTrusted) {
      return post({ connection: 'offline', error: 'Ouvrez un projet de confiance dans une fenêtre Windows locale.' })
    }
    function offline(error, again) {
      if (generation !== id) return
      disconnect()
      post({ connection: 'offline', error })
      if (again && reconnect) retry = setTimeout(() => open(false), 1800)
    }
    try {
      const url = await server.connect(context.globalState.get('lastPort'))
      if (generation !== id) return
      origin = url
      const socket = await server.chatSocket(url)
      if (generation !== id) return socket.close()
      client = rpc(socket, code => offline('Connexion au serveur interrompue.', code === 1006))
      timer = setTimeout(() => offline('Le serveur ne répond pas.'), 22000)
      socket.onopen = () => {
        if (generation !== id) return
        let ready = false
        chat = new Chat(client, currentFolder(), context.workspaceState, message => {
          if (generation !== id) return
          if (!ready && message.state?.ready) {
            ready = true
            clearTimeout(timer)
            commands.executeCommand('setContext', 'pluginDeep.open', true)
            context.globalState.update('lastPort', Number(new URL(origin).port))
            post({ connection: 'online' })
          }
          post(message)
        }, origin, locale, async (cwd, paths) => {
          const root = openRoot(cwd)
          if (!root) return
          if (paths) {
            const selected = paths.flatMap(path => path.endsWith('/') ? [...chat.files].filter(file => file.startsWith(path)) : path)
            return captureFiles(cwd, [...new Set(selected)].map(path => Uri.joinPath(root, path)))
          }
          const source = '**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts,vue,svelte,astro,html,css,scss,less,md,mdx,txt,json,jsonc,xml,yaml,yml,toml,py,php,rb,java,kt,cs,go,rs,c,cpp,h,hpp,swift,sql,sh,ps1,dart,ex,exs,lua}'
          const files = await workspace.findFiles(new vscode.RelativePattern(root, source), undefined, 1000)
          return captureFiles(cwd, files)
        })
        chat.start()
      }
    } catch {
      offline('Démarrage impossible. Vérifiez l’installation de DeepAI Code Desktop et le CLI local.')
    }
  }

  function historyMenu(fromClock = false) {
    if (!chat?.loaded || chat.sending) return
    post({ fromClock, history: chat.history().map(thread => ({
      id: thread.id, title: thread.title || t('Sans titre'), updatedAt: thread.updatedAt,
      selected: thread.id === chat.threadId, busy: chat.isBusy(thread)
    })) })
  }

  async function chooseProject() {
    const current = chat
    if (!current?.loaded || current.sending) return
    const title = t('Choisir un projet')
    const roots = [...(workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file').map(f => f.uri.fsPath),
      ...[...current.projects.values()].map(p => p.workspaceRoot)]
    const items = [...new Set(roots.map(p => normalize(p)))].map(folder => ({ label: basename(folder), description: folder, folder }))
    if (!items.length) return commands.executeCommand('vscode.openFolder')
    const item = await window.showQuickPick(items, { title, matchOnDescription: true })
    if (!item || chat !== current || chat.sending) return
    if (chat.folder !== item.folder) post({ clearAttachment: true })
    chat.folder = item.folder
    chat.select(chat.history()[0]?.id)
  }

  function openRoot(cwd) {
    if (!cwd || !workspace.isTrusted) return
    const root = Uri.file(cwd)
    return workspace.getWorkspaceFolder(root) && root
  }

  async function openReference(lookup) {
    const current = chat
    const cwd = current?.cwd
    const ref = lookup()
    if (!ref || !openRoot(cwd)) return post({ error: 'Ouvrez ce projet dans l’éditeur pour lire ce fichier.' })
    try {
      let file
      if (ref.name) {
        if (!current.skillPath(ref.name)) await current.refreshCatalog()
        const skill = current.skillPath(ref.name)
        if (skill && isAbsolute(skill) && basename(skill).toLowerCase() === 'skill.md') {
          file = await resolveMention(dirname(skill), basename(skill))
        }
      } else if (ref.folder) file = await resolveFolderMention(cwd, ref.path)
      else file = await resolveMention(cwd, ref.path)
      if (chat !== current || current.cwd !== cwd || lookup() !== ref || !workspace.isTrusted) return
      if (file && (ref.name || openRoot(file))) {
        if (ref.folder) return await commands.executeCommand('revealInExplorer', Uri.file(file))
        const selection = ref.line ? new vscode.Range(ref.line - 1, 0, ref.line - 1, 0) : undefined
        return await window.showTextDocument(Uri.file(file), { preview: true, selection })
      }
    } catch {
      // Le fichier peut avoir été déplacé depuis l’envoi.
    }
    post({ error: 'Ce fichier est introuvable ou inaccessible dans ce projet.' })
  }

  async function reviewChanges(runId, undo) {
    const current = chat
    const run = current?.changes.get(runId)
    if (!run?.filesShown?.length) return
    if (!openRoot(current.cwd)) return post({ error: 'Ouvrez ce projet dans l’éditeur pour lire ce fichier.' })
    const { cwd } = current
    const files = run.filesShown
    const valid = () => current === chat && current.cwd === cwd && current.changes.get(runId)?.filesShown === files &&
      workspace.isTrusted && (!undo || (run.to || run.verified) && current.canConfigure && !current.running && current.thread?.latestRunId === runId)
    if (!valid()) return
    try {
      const content = await current.diff(runId).catch(() => undo ? undefined : run.patch)
      if (!valid()) return
      if (!content) throw new Error()
      if (!undo) {
        const html = reviewHtml(content, files, locale, t)
        if (html) {
          const panel = window.createWebviewPanel('pluginDeep.review', 'PluginDeep · ' + t('Modifications'),
            vscode.ViewColumn.Active, { enableScripts: true, localResourceRoots: [] })
          panel.webview.html = html
          return
        }
        const uri = Uri.from({ scheme: 'plugindeep-diff', path: '/' + randomBytes(8).toString('hex') + '/DeepAI.diff' })
        previews.set(uri.path, content)
        try { return await window.showTextDocument(uri, { preview: true }) }
        finally { previews.delete(uri.path) }
      }
      const edits = reverseEdits(content, files)
      if (!edits) throw new Error()
      const action = t('Annuler les modifications')
      const answer = await window.showWarningMessage(t('Annuler les modifications de cette réponse dans l’éditeur ?'), {
        modal: true, detail: files.map(file => file.path).join('\n')
      }, action)
      if (answer !== action || !valid()) return
      const edit = new vscode.WorkspaceEdit()
      const documents = new Map()
      for (const { path, restore } of edits) {
        const file = await resolveMention(cwd, path)
        if (!file || !openRoot(file)) throw new Error()
        const doc = await workspace.openTextDocument(Uri.file(file))
        const text = doc.getText()
        const original = restore(text)
        if (doc.isDirty || original === undefined || documents.has(doc)) throw new Error()
        documents.set(doc, doc.version)
        edit.replace(doc.uri, new vscode.Range(doc.positionAt(0), doc.positionAt(text.length)), original)
      }
      if (!valid() || [...documents].some(([doc, version]) => doc.isClosed || doc.version !== version || doc.isDirty)) throw new Error()
      if (!await workspace.applyEdit(edit)) throw new Error()
      post({ undone: runId })
    } catch {
      post({ error: undo ? 'Annulation impossible. Fichiers modifiés depuis ou différences non vérifiables.' :
        'Les différences ne sont pas disponibles pour cette réponse.' })
    }
  }

  async function suggestFiles(query, request) {
    const current = chat
    const cwd = current?.cwd
    const root = openRoot(cwd)
    if (!root) return post({ request, files: [], hint: 'Ouvrez ce projet dans l’éditeur pour rechercher ses fichiers.' })
    if (typeof query !== 'string' || query.length > 2048) return
    if (!current.fileIndex || current.fileIndex.cwd !== cwd || Date.now() - current.fileIndex.time > 10000) {
      const paths = workspace.findFiles(new vscode.RelativePattern(root, '**/*'), undefined, 30000)
        .then(uris => projectFiles(cwd, uris))
      current.fileIndex = { cwd, time: Date.now(), paths }
    }
    const index = current.fileIndex
    let files
    try { files = await index.paths }
    catch {
      if (current !== chat || index !== current.fileIndex) return
      current.fileIndex = undefined
      return post({ request, files: [], hint: 'Recherche de fichiers indisponible. Réessayez.' })
    }
    if (current !== chat || current.cwd !== cwd || index !== current.fileIndex) return
    current.files = files
    if (!index.folders) index.folders = new Set([...files].flatMap(path => {
      const parts = path.split('/')
      return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'))
    }))
    current.folders = index.folders
    const part = query.toLowerCase().replaceAll('\\', '/').replace(/\/+$/, '')
    const rank = path => basename(path).toLowerCase().startsWith(part) ? 0 : 1
    const matches = [...[...files].map(path => ({ path })), ...[...index.folders].map(path => ({ path, folder: true }))]
      .filter(item => item.path.toLowerCase().includes(part))
      .sort((a, b) => rank(a.path) - rank(b.path) || a.path.length - b.path.length || a.path.localeCompare(b.path))
    post({ request, files: matches.slice(0, 40).map(item => ({ ...item, absolute: Uri.joinPath(root, item.path).fsPath })) })
  }

  async function suggestCommands(request, query) {
    const current = chat
    if (!current?.loaded) return
    const available = query === 'mcp' ? await commands.getCommands(true) : []
    const editor = Object.keys(mcpCommands).filter(id => available.includes(mcpCommands[id]))
    if (chat !== current) return
    post({ request, catalog: current.catalog(), editor })
    if (!openRoot(current.cwd)) return
    try {
      await current.refreshCatalog()
      if (chat === current) post({ request, catalog: current.catalog(), editor })
    } catch {
      if (chat === current) post({ request, catalog: current.catalog(), editor, hint: 'Actualisation indisponible.' })
    }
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

  async function official(pair, url = origin) {
    try {
      if (!url) return
      const target = pair ? await server.pair(url) : url
      if ((await commands.getCommands(true)).includes('workbench.action.browser.open')) {
        await commands.executeCommand('workbench.action.browser.open', { url: target, openToSide: true })
      } else await env.openExternal(Uri.parse(target))
    } catch {
      window.showErrorMessage(t('Ouverture du client officiel impossible. Reconnectez PluginDeep.'))
    }
  }

  async function receive(data) {
    if (!data || typeof data.type !== 'string') return
    switch (data.type) {
      case 'ready':
        if (viewReady) return
        viewReady = true
        post({ locale, translations })
        if (queuedAttachment) post({ attachment: queuedAttachment })
        queuedAttachment = undefined
        return open()
      case 'reconnect': return open()
      case 'attach': return attach()
      case 'previewImage': return chat?.previewImage(data.text)
      case 'loadRead': return chat?.loadRead(data.text)
      case 'project': return chooseProject()
      case 'history': return historyMenu()
      case 'selectThread': case 'confirmDelete': {
        const current = chat
        const thread = current?.history().find(t => t.id === data.text)
        if (!thread || current.sending || !workspace.isTrusted) return
        if (data.type === 'selectThread') return current.select(thread.id)
        return current.deleteThread(thread.id)
      }
      case 'model': return chat?.setModel(data.text)
      case 'mode': {
        const current = chat
        if (!workspace.isTrusted || !current?.canConfigure || !current.modes.includes(data.text) || current.mode === data.text) return
        if (data.text === 'full-access') {
          const { threadId, folder, model } = current
          const action = t('Activer l’accès complet')
          const answer = await window.showWarningMessage(t('Accorder l’accès complet à ce fil et aux nouveaux fils du projet ?'), {
            modal: true, detail: t('L’agent pourra exécuter des commandes, modifier les fichiers de votre ordinateur et accéder au réseau sans approbation.')
          }, action)
          if (answer !== action || current !== chat || threadId !== chat.threadId || folder !== chat.folder ||
            model?.instanceId !== chat.model?.instanceId) return
        }
        return current.setMode(data.text)
      }
      case 'refresh':
        if (chat?.threadId && !chat.sending && !chat.loading && data.text === chat.runId) {
          chat.select(chat.threadId)
        }
        return
      case 'files': return suggestFiles(data.text, data.request)
      case 'openMention': return openReference(() => chat?.mentions.get(data.text))
      case 'openStep': {
        const item = chat?.changes.get(data.text)?.items.get(data.id)
        const ref = fileReference(chat?.cwd, item?.fileName)
        if (ref) return openReference(() => ref)
        return
      }
      case 'openPath': {
        const ref = (data.folder ? folderReference : fileReference)(chat?.cwd, data.text)
        if (ref) return openReference(() => ref)
        return
      }
      case 'resolvePaths': {
        const cwd = chat?.cwd
        if (!Array.isArray(data.text) || data.text.length > 100 || !Number.isInteger(data.requestId)) return
        if (!openRoot(cwd)) return post({ paths: [], requestId: data.requestId })
        const paths = await Promise.all(data.text.map(async value => {
          if (/[\\/]$/.test(value)) {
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
        if (chat?.cwd === cwd) post({ paths: paths.filter(Boolean), requestId: data.requestId })
        return
      }
      case 'revertMessage': {
        const current = chat
        if (!current || !workspace.isTrusted) return
        return current.revertMessage(data.text, async ready => {
          const keep = t('Conserver les fichiers')
          const restore = t('Restaurer aussi les fichiers')
          const canRestore = () => ready && openRoot(current.cwd) && !workspace.textDocuments.some(doc => doc.isDirty && doc.uri.scheme === 'file')
          const files = canRestore()
          const answer = await window.showWarningMessage(t('Revenir avant ce message ?'), {
            modal: true, detail: t('Ce message et la suite seront retirés du fil. Le message reviendra dans la saisie.') +
              (files ? '\n' + t('Restaurer les fichiers peut écraser les modifications effectuées depuis.') : '')
          }, keep, ...(files ? [restore] : []))
          if (current !== chat || !workspace.isTrusted) return
          if (answer === keep) return false
          if (answer === restore && files && canRestore()) return true
        })
      }
      case 'copyReply': {
        const text = chat?.replies.get(data.id)
        if (!text || !workspace.isTrusted) return
        await env.clipboard.writeText(text)
        return post({ blockDone: data.type, id: data.id })
      }
      case 'copyBlock': case 'insertBlock': {
        if (!workspace.isTrusted || !Number.isInteger(data.index)) return
        const text = chat?.blocks.get(data.id)?.[data.index]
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
      case 'openChange': return openReference(() => chat?.changes.get(data.text)?.filesShown?.[data.index])
      case 'viewChanges': case 'undoChanges': return reviewChanges(data.text, data.type === 'undoChanges')
      case 'commands': return suggestCommands(data.request, data.text)
      case 'mcpList': case 'mcpResources':
        if (chat?.loaded && workspace.isTrusted) return commands.executeCommand(mcpCommands[data.type])
        return
      case 'new': return chat?.newThread()
      case 'official': return official(true)
      case 'link': {
        if (typeof data.text !== 'string' || data.text.length > 4096) return
        const ref = markdownFileLink(data.text)
        if (ref) return openReference(() => ref)
        let target
        try { target = Uri.parse(data.text) } catch { return }
        if (!['http', 'https', 'mailto'].includes(target.scheme)) return
        return env.openExternal(target)
      }
      case 'review': {
        const current = chat
        const item = current?.approval
        if (!item || !workspace.isTrusted) return
        const warning = item.options?.find(o => o.decision === 'accept')?.warning
        const accept = t('Autoriser une fois')
        const answer = await window.showWarningMessage(t('Demande de DeepAI · ') + basename(current.folder), {
          modal: true, detail: [item.prompt, warning].filter(Boolean).join('\n\n')
        }, t('Refuser'), accept)
        if (current === chat && answer) return current.respond(item, answer === accept ? 'accept' : 'decline')
        return
      }
      case 'pause':
        if (workspace.isTrusted) return chat?.togglePause(data.target, data.resume)
        return
      case 'queueAction':
        if (workspace.isTrusted) return chat?.queueAction(data.action, data.id, data.target)
        return
      case 'send': case 'queue': case 'steer': {
        if (!chat || !workspace.isTrusted || typeof data.text !== 'string') return
        if (data.text.length > 100000) return post({ error: 'Le message dépasse 100 000 caractères.' })
        return chat.send(data.text.trim(), data.image, data.type, data.target)
      }
    }
  }

  let viewReady = false, queuedAttachment
  context.subscriptions.push(workspace.onDidSaveTextDocument(doc => {
    const base = chat?.baseline
    if (!base) return
    for (const path of projectFiles(base.cwd, [doc.uri])) {
      base.files.delete(path.toLowerCase())
      base.pending.delete(path.toLowerCase())
    }
  }))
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

  register('connect', () => open())
  register('new', () => receive({ type: 'new' }))
  register('history', () => historyMenu(true))
  register('attach', attach)
  register('copy', async () => {
    const snippet = selection()
    if (snippet) await env.clipboard.writeText(snippet.text)
  })
  register('close', () => {
    disconnect()
    post({ connection: 'offline' })
  })
  register('pair', () => official(true))
  register('chatOpen', () => commands.executeCommand('pluginDeep.chat.focus'))
  register('browser', () => official(false))
  register('manual', async () => {
    const value = await window.showInputBox({
      title: t('Ouvrir le client officiel sur un port local'), value: origin,
      validateInput: input => localOrigin(input) ? undefined : t('Port de 1 à 65535 ou adresse HTTP locale sans chemin')
    })
    if (value && localOrigin(value)) await official(false, localOrigin(value))
  })
}

module.exports = { activate }
