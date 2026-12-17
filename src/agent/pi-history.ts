import { randomBytes, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ApiMessage, FunctionCall, ImageAttachment, JsonRecord, UsageRecord } from '../types.ts'

type PiContentBlock =
  | { type: 'text'; text: string }
  | { type: 'thinking'; thinking: string }
  | { type: 'toolCall'; id: string; name: string; arguments: unknown }
  | ({ type: 'image' } & ImageAttachment)
interface PiMessage extends JsonRecord {
  role: string
  content?: string | PiContentBlock[]
  usage?: PiUsage
  timestamp?: number
  toolCallId?: string
  toolName?: string
  isError?: boolean
  durationMs?: number
  thinkingLevel?: string
}
interface PiUsage extends UsageRecord {
  input?: number
  output?: number
  totalTokens?: number
  cacheRead?: number
  cacheWrite?: number
  cost?: { input: number; output: number; cacheRead: number; cacheWrite: number; total: number }
}
export interface ContextReading {
  modelId?: string
  input: number
  output: number
  used: number
}
export interface PiEntry extends JsonRecord {
  type: string
  id: string
  parentId?: string | null
  timestamp?: string
  cwd?: string
  version?: string
  modelId?: string
  thinkingLevel?: string
  firstKeptEntryId?: string
  details?: { preservedUserId?: string }
  summary?: string
  displayText?: string
  message?: PiMessage
}
export interface PiSession {
  id: string
  cwd?: string
  modelId?: string
  thinkingLevel?: string
  lastId?: string
  messages: ApiMessage[]
  attachments: ImageAttachment[]
  messageIds: string[]
  lastUsageInput?: number
  lastUsage?: ContextReading
}
interface PiAssistantOptions {
  text?: string
  reasoning?: string
  toolCalls?: FunctionCall[]
  modelId?: string
  thinkingLevel?: string
  usage?: UsageRecord
  stopReason?: string
  api?: string
}

// Alignement avec DeepAI Code Desktop : les sessions pi vivent dans
// ~/.deepai-code/userdata/deepai/pi/deepai/sessions/<slug-du-cwd>/<ts>_<uuid>.jsonl
// au format JSONL pi v3 (en-tête session, model_change, thinking_level_change, messages).

const SUMMARY_PREFIX = '[Résumé de la conversation précédente]'

function slugForCwd(cwd: string): string {
  return '--' + String(cwd).replace(/[^a-zA-Z0-9]/g, '-') + '--'
}

function piHomeDir() {
  return join(homedir(), '.deepai-code', 'userdata', 'deepai', 'pi', 'deepai')
}

function piSessionsDir(cwd: string): string {
  return join(piHomeDir(), 'sessions', slugForCwd(cwd))
}

function newSessionId() {
  return randomUUID()
}

function newEntryId() {
  return randomBytes(4).toString('hex')
}

function sessionHeader(id: string, cwd: string, timestamp = new Date().toISOString()): PiEntry {
  return { type: 'session', version: '3', id, timestamp, cwd }
}

function piEntry(type: string, parentId: string | null | undefined, fields: JsonRecord = {}, timestamp = new Date().toISOString()): PiEntry {
  return { type, id: newEntryId(), parentId: parentId || null, timestamp, ...fields }
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter((block): block is { type: 'text'; text: string } => Boolean(block && typeof block === 'object' &&
    (block as { type?: unknown }).type === 'text' && typeof (block as { text?: unknown }).text === 'string'))
    .map(block => block.text).join('')
}

// Blocs image de pi : { type: 'image', data: base64, mimeType }.
function imageBlocks(content: unknown): Extract<PiContentBlock, { type: 'image' }>[] {
  if (!Array.isArray(content)) return []
  return content
    .filter((block): block is { type: 'image'; data: string; mimeType: string } => Boolean(block && typeof block === 'object' &&
      (block as { type?: unknown }).type === 'image' && typeof (block as { data?: unknown }).data === 'string' &&
      (block as { data: string }).data && typeof (block as { mimeType?: unknown }).mimeType === 'string'))
    .map(block => ({ type: 'image', data: block.data, mimeType: block.mimeType }))
}

// Instructions ajoutées aux anciennes versions dans le texte utilisateur (FR/EN) :
// elles ne doivent ni s'afficher dans le fil ni polluer les titres.
const LEGACY_IMAGE_INSTRUCTIONS = [
  /\n*\s*Lis directement l[’']image jointe, sans chercher de fichier ni lancer de script ou d[’']outil pour la lire\. Si tu ne vois pas l[’']image, signale-le\.?/gi,
  /\n*\s*Read the attached image directly\. Do not search for a file or run a script or tool to read it\. If you cannot see the image, say so\.?/gi,
  /\n*\s*L[’']image est bien jointe à ce message sous forme de data URL \(bloc image\)\. Regarde-la directement : décris ce qu[’']elle montre et réponds à la demande, sans dire que tu ne la vois pas\.?/gi
]

function stripLegacyImageInstructions(text: string): string {
  let out = String(text || '')
  for (const pattern of LEGACY_IMAGE_INSTRUCTIONS) out = out.replace(pattern, '')
  return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim()
}

// Le premier message utilisateur porte parfois un marqueur d'image (« [Image: {uuid}.png; ref=image_…] »)
// et l'enveloppe <t3_context> du Desktop : ce n'est pas un titre lisible.
function cleanUserText(content: unknown): string {
  let text = contentText(content)
  text = text.replace(/<t3_context\b[^>]*>[\s\S]*?<\/t3_context>/gi, '')
  return stripLegacyImageInstructions(text).replace(/\[Image:[^\]\n]*\]/g, '').replace(/[ \t]+\n/g, '\n').trim()
}

function titleFromContent(content: unknown): string {
  for (const line of cleanUserText(content).split(/\r?\n/)) {
    const title = line.trim()
    if (title) return title.slice(0, 90)
  }
  return ''
}

function parsePiSession(text: string): PiSession | undefined {
  let header: PiEntry | undefined
  let modelId: string | undefined
  let thinkingLevel: string | undefined
  let lastId: string | undefined
  let lastUsage: ContextReading | undefined
  const messages: ApiMessage[] = []
  // Les numéros de pièces jointes restent stables après compaction et réouverture.
  const attachments: ImageAttachment[] = []
  const messageIds: string[] = []
  for (const line of String(text).split(/\r?\n/)) {
    if (!line.trim()) continue
    let entry
    try { entry = JSON.parse(line) as PiEntry } catch { continue }
    if (entry.id) lastId = entry.id
    if (entry.type === 'session') { header = entry; continue }
    if (entry.type === 'model_change') {
      if (entry.modelId !== modelId) thinkingLevel = undefined
      modelId = entry.modelId
      continue
    }
    if (entry.type === 'thinking_level_change') { thinkingLevel = entry.thinkingLevel; continue }
    if (entry.type === 'compaction') {
      if (typeof entry.summary === 'string' && entry.summary) {
        const at: number = entry.firstKeptEntryId ? messageIds.indexOf(entry.firstKeptEntryId) : -1
        const keptIds: string[] = at >= 0 ? messageIds.slice(at) : []
        const kept: ApiMessage[] = at >= 0 ? messages.slice(at) : []
        const pinned = entry.details?.preservedUserId ? messageIds.indexOf(entry.details.preservedUserId) : -1
        if (pinned >= 0 && pinned < at && messages[pinned].role === 'user') {
          kept.unshift(messages[pinned])
          keptIds.unshift(messageIds[pinned])
        }
        messages.length = 0
        messageIds.length = 0
        messages.push({ role: 'user', content: SUMMARY_PREFIX + '\n' + entry.summary }, ...kept)
        lastUsage = undefined
        messageIds.push(entry.id || '', ...keptIds)
      }
      continue
    }
    if (entry.type !== 'message') continue
    const message: PiMessage = entry.message || { role: '', content: [] }
    const entryId = entry.id || ''
    if (message.role === 'user') {
      const content = stripLegacyImageInstructions(contentText(message.content))
      const images = imageBlocks(message.content)
      if (!content && !images.length) continue
      if (content.startsWith(SUMMARY_PREFIX)) { messages.length = 0; messageIds.length = 0 }
      // Les images restent hors du texte : jamais dans le titre, la compaction ou l'affichage.
      const parsed: ApiMessage = { role: 'user', content }
      if (typeof entry.displayText === 'string') parsed.displayText = entry.displayText
      if (images.length) {
        parsed.images = images
        attachments.push(...images)
      }
      messages.push(parsed)
      messageIds.push(entryId)
    } else if (message.role === 'assistant') {
      if (typeof message.model === 'string' && message.model && message.model !== modelId) {
        modelId = message.model
        thinkingLevel = undefined
      }
      if (message.thinkingLevel) thinkingLevel = message.thinkingLevel
      let content = typeof message.content === 'string' ? message.content : ''
      let reasoning = ''
      const toolCalls: NonNullable<ApiMessage['tool_calls']> = []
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
      lastUsage = contextReading(message.usage, modelId)
      const parsed: ApiMessage = { role: 'assistant', content }
      if (modelId) parsed.modelId = modelId
      if (reasoning) parsed.reasoning_content = reasoning
      if (toolCalls.length) parsed.tool_calls = toolCalls
      messages.push(parsed)
      messageIds.push(entryId)
    } else if (message.role === 'toolResult') {
      const images = imageBlocks(message.content)
      const parsed: ApiMessage = { role: 'tool', tool_call_id: message.toolCallId, content: contentText(message.content) }
      if (images.length) parsed.images = images
      messages.push(parsed)
      messageIds.push(entryId)
    }
  }
  if (!header || typeof header.id !== 'string') return undefined
  return { id: header.id, cwd: header.cwd, modelId, thinkingLevel, lastId, messages, attachments, messageIds, lastUsage, lastUsageInput: lastUsage?.input }
}

function userContent(text: string, images: ImageAttachment[] = []): Array<{ type: 'text'; text: string } | ({ type: 'image' } & ImageAttachment)> {
  const content: Array<{ type: 'text'; text: string } | ({ type: 'image' } & ImageAttachment)> = text ? [{ type: 'text', text }] : []
  for (const image of images) {
    if (image?.data && image.mimeType) content.push({ type: 'image', data: image.data, mimeType: image.mimeType })
  }
  return content
}

function piUserEntry(parentId: string | null | undefined, text: string, images: ImageAttachment[] = [], displayText?: string): PiEntry {
  return piEntry('message', parentId, {
    ...(displayText && displayText !== text ? { displayText } : {}),
    message: { role: 'user', content: userContent(text, images), timestamp: Date.now() }
  })
}

function tokenUsage(usage: UsageRecord = {}): { input: number; output: number; cacheRead: number; cacheWrite: number; reasoning: number; totalTokens: number } {
  const count = (n: unknown): number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 ? n : 0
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

export function contextReading(usage: PiUsage | undefined, modelId?: string): ContextReading | undefined {
  if (!usage) return
  const measured = usage.input === undefined ? tokenUsage(usage) : usage
  // Pi sépare le cache de l'entrée. Les jetons de réflexion sont déjà inclus dans la sortie.
  const input = (measured.input ?? 0) + (measured.cacheRead ?? 0) + (measured.cacheWrite ?? 0)
  const output = measured.output ?? 0
  if (!Number.isSafeInteger(input) || input <= 0 || !Number.isSafeInteger(output) || output < 0) return
  const total = measured.totalTokens ?? 0
  const used = Number.isSafeInteger(total) && total >= input + output ? total : input + output
  return { input, output, used, modelId }
}

function piAssistantEntry(parentId: string | null | undefined, {
  text = '', reasoning = '', toolCalls = [], modelId, thinkingLevel, usage, stopReason, api = 'openai-completions'
}: PiAssistantOptions): PiEntry {
  const content: PiContentBlock[] = []
  if (reasoning) content.push({ type: 'thinking', thinking: reasoning })
  if (text) content.push({ type: 'text', text })
  for (const call of toolCalls) {
    let args: unknown = {}
    try { args = JSON.parse(call.arguments || '{}') as unknown } catch { args = {} }
    content.push({
      type: 'toolCall', id: call.id || 'call_' + newEntryId() + newEntryId(),
      name: call.name, arguments: args
    })
  }
  const message: PiMessage = {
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

function piToolResultEntry(parentId: string | null | undefined, toolCallId: string, toolName: string, text: string, isError: boolean, durationMs: number, images: ImageAttachment[] = []): PiEntry {
  return piEntry('message', parentId, {
    message: {
      role: 'toolResult', toolCallId, toolName,
      content: userContent(text, images),
      isError: Boolean(isError), durationMs: durationMs || 0,
      timestamp: Date.now()
    }
  })
}

export {
  tokenUsage,
  SUMMARY_PREFIX, slugForCwd, piHomeDir, piSessionsDir, newSessionId, newEntryId,
  contentText, imageBlocks, cleanUserText, titleFromContent, stripLegacyImageInstructions,
  sessionHeader, piEntry, parsePiSession, userContent, piUserEntry, piAssistantEntry, piToolResultEntry
}
