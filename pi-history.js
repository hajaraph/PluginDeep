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
      const content = contentText(message.content)
      if (!content) continue
      if (content.startsWith(SUMMARY_PREFIX)) { messages.length = 0; messageIds.length = 0 }
      messages.push({ role: 'user', content })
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
      if (message.usage?.input) lastUsageInput = message.usage.input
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

function piUserEntry(parentId, text) {
  return piEntry('message', parentId, {
    message: { role: 'user', content: [{ type: 'text', text }], timestamp: Date.now() }
  })
}

function piAssistantEntry(parentId, {
  text = '', reasoning = '', toolCalls = [], modelId, thinkingLevel, usage, stopReason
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
    api: 'openai-completions', provider: 'deepai', model: modelId,
    usage: {
      input: usage?.prompt_tokens || 0, output: usage?.completion_tokens || 0,
      cacheRead: 0, cacheWrite: 0, reasoning: 0,
      totalTokens: usage?.total_tokens || ((usage?.prompt_tokens || 0) + (usage?.completion_tokens || 0)),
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
  SUMMARY_PREFIX, slugForCwd, piHomeDir, piSessionsDir, newSessionId, newEntryId,
  sessionHeader, piEntry, parsePiSession, piUserEntry, piAssistantEntry, piToolResultEntry
}
