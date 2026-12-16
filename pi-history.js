const { randomBytes, randomUUID } = require('node:crypto')
const { homedir } = require('node:os')
const { join } = require('node:path')

// Alignement avec DeepAI Code Desktop : les sessions pi vivent dans
// ~/.deepai-code/userdata/deepai/pi/deepai/sessions/<slug-du-cwd>/<ts>_<uuid>.jsonl
// au format JSONL pi v3 (en-tête session, model_change, thinking_level_change, messages).

const SUMMARY_PREFIX = '[Résumé de la conversation précédente]'

function slugForCwd(cwd) {
  return '--' + String(cwd).replace(/[^a-zA-Z0-9]/g, '-') + '--'
}

function piHomeDir() {
  return join(homedir(), '.deepai-code', 'userdata', 'deepai', 'pi', 'deepai')
}

function piSessionsDir(cwd) {
  return join(piHomeDir(), 'sessions', slugForCwd(cwd))
}

function newSessionId() {
  return randomUUID()
}

function newEntryId() {
  return randomBytes(4).toString('hex')
}

function sessionHeader(id, cwd, timestamp = new Date().toISOString()) {
  return { type: 'session', version: '3', id, timestamp, cwd }
}

function piEntry(type, parentId, fields = {}, timestamp = new Date().toISOString()) {
  return { type, id: newEntryId(), parentId: parentId || null, timestamp, ...fields }
}

function contentText(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text).join('')
}

// Blocs image de pi : { type: 'image', data: base64, mimeType }.
function imageBlocks(content) {
  if (!Array.isArray(content)) return []
  return content
    .filter(block => block?.type === 'image' && typeof block.data === 'string' && block.data &&
      typeof block.mimeType === 'string')
    .map(block => ({ type: 'image', data: block.data, mimeType: block.mimeType }))
}

// Instructions ajoutées aux anciennes versions dans le texte utilisateur (FR/EN) :
// elles ne doivent ni s'afficher dans le fil ni polluer les titres.
const LEGACY_IMAGE_INSTRUCTIONS = [
  /\n*\s*Lis directement l[’']image jointe, sans chercher de fichier ni lancer de script ou d[’']outil pour la lire\. Si tu ne vois pas l[’']image, signale-le\.?/gi,
  /\n*\s*Read the attached image directly\. Do not search for a file or run a script or tool to read it\. If you cannot see the image, say so\.?/gi,
  /\n*\s*L[’']image est bien jointe à ce message sous forme de data URL \(bloc image\)\. Regarde-la directement : décris ce qu[’']elle montre et réponds à la demande, sans dire que tu ne la vois pas\.?/gi
]

function stripLegacyImageInstructions(text) {
  let out = String(text || '')
  for (const pattern of LEGACY_IMAGE_INSTRUCTIONS) out = out.replace(pattern, '')
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

// Le premier message utilisateur porte parfois un marqueur d'image (« [Image: {uuid}.png; ref=image_…] »)
// et l'enveloppe <t3_context> du Desktop : ce n'est pas un titre lisible.
function cleanUserText(content) {
  let text = contentText(content)
  text = text.replace(/<t3_context\b[^>]*>[\s\S]*?<\/t3_context>/gi, '')
  return stripLegacyImageInstructions(text).replace(/\[Image:[^\]\n]*\]/g, '').replace(/[ \t]+\n/g, '\n').trim()
}

function titleFromContent(content) {
  for (const line of cleanUserText(content).split(/\r?\n/)) {
    const title = line.trim()
    if (title) return title.slice(0, 90)
  }
  return ''
}

function parsePiSession(text) {
  let header
  let modelId
  let thinkingLevel
  let lastId
  let lastUsageInput
  const messages = []
  const messageIds = []
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue
    let entry
    try { entry = JSON.parse(line) } catch { continue }
    if (entry.id) lastId = entry.id
    if (entry.type === 'session') { header = entry; continue }
    if (entry.type === 'model_change') { modelId = entry.modelId; continue }
    if (entry.type === 'thinking_level_change') { thinkingLevel = entry.thinkingLevel; continue }
    if (entry.type === 'compaction') {
      if (typeof entry.summary === 'string' && entry.summary) {
        const at = entry.firstKeptEntryId ? messageIds.indexOf(entry.firstKeptEntryId) : -1
        const keptIds = at >= 0 ? messageIds.slice(at) : []
        const kept = at >= 0 ? messages.slice(at) : []
        messages.length = 0
        messageIds.length = 0
        messages.push({ role: 'user', content: SUMMARY_PREFIX + '\n' + entry.summary }, ...kept)
        messageIds.push(entry.id, ...keptIds)
      }
      continue
    }
    if (entry.type !== 'message') continue
    const message = entry.message || {}
    if (message.role === 'user') {
      const content = stripLegacyImageInstructions(contentText(message.content))
      const images = imageBlocks(message.content)
      if (!content && !images.length) continue
      if (content.startsWith(SUMMARY_PREFIX)) { messages.length = 0; messageIds.length = 0 }
      // Les images restent hors du texte : jamais dans le titre, la compaction ou l'affichage.
      const parsed = { role: 'user', content }
      if (typeof entry.displayText === 'string') parsed.displayText = entry.displayText
      if (images.length) parsed.images = images
      messages.push(parsed)
      messageIds.push(entry.id)
    } else if (message.role === 'assistant') {
      let content = ''
      let reasoning = ''
      const toolCalls = []
      for (const block of Array.isArray(message.content) ? message.content : []) {
        if (block?.type === 'text') content += block.text || ''
        else if (block?.type === 'thinking') reasoning += block.thinking || ''
        else if (block?.type === 'toolCall') {
          toolCalls.push({
            id: block.id, type: 'function',
            function: {
              name: block.name,
              arguments: typeof block.arguments === 'string' ? block.arguments : JSON.stringify(block.arguments ?? {})
            }
          })
        }
      }
      if (!content && !toolCalls.length) continue
      if (message.usage) lastUsageInput = contextTokens(message.usage) || lastUsageInput
      const parsed = { role: 'assistant', content }
      if (reasoning) parsed.reasoning_content = reasoning
      if (toolCalls.length) parsed.tool_calls = toolCalls
      messages.push(parsed)
      messageIds.push(entry.id)
    } else if (message.role === 'toolResult') {
      messages.push({ role: 'tool', tool_call_id: message.toolCallId, content: contentText(message.content) })
      messageIds.push(entry.id)
    }
  }
  if (!header) return undefined
  return { id: header.id, cwd: header.cwd, modelId, thinkingLevel, lastId, messages, messageIds, lastUsageInput }
}

function userContent(text, images = []) {
  const content = text ? [{ type: 'text', text }] : []
  for (const image of images) {
    if (image?.data && image.mimeType) content.push({ type: 'image', data: image.data, mimeType: image.mimeType })
  }
  return content
}

function piUserEntry(parentId, text, images = [], displayText) {
  return piEntry('message', parentId, {
    ...(displayText && displayText !== text ? { displayText } : {}),
    message: { role: 'user', content: userContent(text, images), timestamp: Date.now() }
  })
}

function tokenUsage(usage = {}) {
  const count = n => Number.isSafeInteger(n) && n > 0 ? n : 0
  const input = count(usage.prompt_tokens ?? usage.input_tokens)
  const output = count(usage.completion_tokens ?? usage.output_tokens)
  const details = usage.prompt_tokens_details ?? usage.input_tokens_details
  const cacheRead = Math.min(input, count(details?.cached_tokens ?? usage.cache_read_input_tokens ?? usage.prompt_cache_hit_tokens))
  const cacheWrite = Math.min(input - cacheRead, count(details?.cache_write_tokens ?? usage.cache_creation_input_tokens))
  const reasoning = count(usage.completion_tokens_details?.reasoning_tokens ?? usage.output_tokens_details?.reasoning_tokens)
  return {
    input: input - cacheRead - cacheWrite, output, cacheRead, cacheWrite, reasoning,
    totalTokens: count(usage.total_tokens) || input + output
  }
}

function contextTokens(usage) {
  return (usage.input || 0) + (usage.cacheRead || 0) + (usage.cacheWrite || 0)
}

function piAssistantEntry(parentId, {
  text = '', reasoning = '', toolCalls = [], modelId, thinkingLevel, usage, stopReason, api = 'openai-completions'
}) {
  const content = []
  if (reasoning) content.push({ type: 'thinking', thinking: reasoning })
  if (text) content.push({ type: 'text', text })
  for (const call of toolCalls) {
    let args = {}
    try { args = JSON.parse(call.arguments || '{}') } catch { args = {} }
    content.push({
      type: 'toolCall', id: call.id || 'call_' + newEntryId() + newEntryId(),
      name: call.name, arguments: args
    })
  }
  const message = {
    role: 'assistant', content,
    api, provider: 'deepai', model: modelId,
    usage: {
      ...tokenUsage(usage || {}),
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }
    },
    stopReason: stopReason || (toolCalls.length ? 'toolUse' : 'stop'),
    timestamp: Date.now()
  }
  if (thinkingLevel) message.thinkingLevel = thinkingLevel
  return piEntry('message', parentId, { message })
}

function piToolResultEntry(parentId, toolCallId, toolName, text, isError, durationMs) {
  return piEntry('message', parentId, {
    message: {
      role: 'toolResult', toolCallId, toolName,
      content: [{ type: 'text', text }],
      isError: Boolean(isError), durationMs: durationMs || 0,
      timestamp: Date.now()
    }
  })
}

module.exports = {
  tokenUsage, contextTokens,
  SUMMARY_PREFIX, slugForCwd, piHomeDir, piSessionsDir, newSessionId, newEntryId,
  contentText, imageBlocks, cleanUserText, titleFromContent, stripLegacyImageInstructions,
  sessionHeader, piEntry, parsePiSession, userContent, piUserEntry, piAssistantEntry, piToolResultEntry
}
