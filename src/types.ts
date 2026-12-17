export interface UpstreamModel {
  id: string
  name: string
  reasoning: boolean
  input: string[]
  contextWindow?: number
  maxTokens: number
  premier: boolean
  harness?: string
  api?: string
  theosPerRequest?: string
  theosPerSecond?: Record<string, string>
}

export interface ImageAttachment {
  data: string
  mimeType: string
}

export interface FunctionCall {
  id?: string
  name: string
  arguments: string
}

export interface ToolDefinition {
  type?: 'function'
  function: {
    name: string
    description?: string
    parameters: Record<string, unknown>
  }
}

export interface ApiMessage {
  role: 'system' | 'developer' | 'user' | 'assistant' | 'tool'
  modelId?: string
  content?: string | unknown[]
  images?: ImageAttachment[]
  reasoning_content?: string
  tool_calls?: Array<{
    id: string
    type: 'function'
    function: { name: string; arguments: string }
  }>
  tool_call_id?: string
  displayText?: string
}

export interface UsageRecord {
  prompt_tokens?: number
  completion_tokens?: number
  input_tokens?: number
  output_tokens?: number
  total_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number }
  input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number }
  completion_tokens_details?: { reasoning_tokens?: number }
  output_tokens_details?: { reasoning_tokens?: number }
  cache_read_input_tokens?: number
  cache_write_input_tokens?: number
  cache_creation_input_tokens?: number
  prompt_cache_hit_tokens?: number
}

export interface ChatResult {
  text: string
  reasoning?: string
  usage?: UsageRecord
  finish: string
  toolCalls: FunctionCall[]
}

export interface JsonRecord {
  [key: string]: unknown
}
