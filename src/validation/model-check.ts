import { randomBytes } from 'node:crypto'
import type { ApiMessage, ChatResult } from '../types.ts'
import { FILE_TOOLS } from '../agent/tool-schema.ts'

// Aucune commande fournie par le modèle n'est exécutée dans ce diagnostic.
export async function checkModel(chat: (messages: ApiMessage[], tools: typeof FILE_TOOLS) => Promise<ChatResult>) {
  const messages: ApiMessage[] = [{ role: 'user', content: 'Call read_file once with path probe.txt. Then reply only with the value in that file.' }]
  const first = await chat(messages, FILE_TOOLS.filter(t => t.function.name === 'read_file'))
  const call = first.toolCalls[0]
  if (first.toolCalls.length !== 1 || call.name !== 'read_file') return 'tool'
  let args
  try { args = JSON.parse(call.arguments) } catch { return 'arguments' }
  if (args?.path !== 'probe.txt') return 'arguments'
  const id = call.id || 'probe'
  const value = randomBytes(6).toString('hex')
  const reply = await chat([...messages,
    { role: 'assistant', content: first.text, reasoning_content: first.reasoning,
      tool_calls: [{ type: 'function', id, function: { name: call.name, arguments: call.arguments } }] },
    { role: 'tool', tool_call_id: id, content: value }
  ], [])
  return !reply.toolCalls.length && reply.text.trim() === value ? 'pass' : 'answer'
}
