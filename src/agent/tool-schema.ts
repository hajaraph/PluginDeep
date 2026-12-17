import type { ToolDefinition } from '../types.ts'

export function tool(name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): ToolDefinition {
  return { type: 'function', function: {
    name, description, parameters: { type: 'object', properties, required, additionalProperties: false }
  } }
}

export function viewAttachmentTool(count: number) {
  return tool('view_attachment',
    'Reopen a screenshot or image uploaded by the user in this thread. These attachments are separate from workspace files. Omit number for the latest upload (#' + count + ').', {
      number: { type: 'integer', minimum: 1, maximum: count, description: 'User attachment number in upload order' }
    })
}

export function fileTools(virtual = false) {
  return [
    tool('read_file', virtual
      ? 'Read text with line numbers or a PNG, JPEG, WebP or GIF image from the in-memory project. Follow offset and column for long files.'
      : 'Read text with line numbers or a PNG, JPEG, WebP or GIF image. Accepts workspace paths and absolute paths to discovered skills and their references. Follow offset and column for long files.', {
      path: { type: 'string', description: 'Workspace-relative file path' },
      offset: { type: 'integer', minimum: 1, description: 'First line to read, 1-based (default 1)' },
      column: { type: 'integer', minimum: 1, description: '1-based continuation column of the first line, if truncated' },
      limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Maximum lines to return (default 200, max 500)' }
    }, ['path']),
    tool('edit_file', 'Replace one exact match in an existing file. Use read_file to identify a unique old_text, including whitespace and enough surrounding lines.', {
      path: { type: 'string', description: 'Workspace-relative path of the existing file to modify' },
      old_text: { type: 'string', description: 'Exact text to replace; must occur exactly once in the file' },
      new_text: { type: 'string', description: 'Replacement text' }
    }, ['path', 'old_text', 'new_text']),
    tool('write_file', 'Create or replace an entire workspace file, creating parent directories if needed. Use edit_file for targeted changes.', {
      path: { type: 'string', description: 'Workspace-relative path of the file to create or overwrite' },
      content: { type: 'string', description: 'Complete file content to write' }
    }, ['path', 'content']),
    tool('list_files', 'Start here for project structure. Call with {} to list workspace files recursively, or filter by name or glob within a subfolder. Returns up to 200 paths.', {
      path: { type: 'string', description: 'Optional subfolder to list' },
      pattern: { type: 'string', description: 'Optional glob pattern to filter paths, e.g. "src/**/*.js"' }
    }),
    tool('search', 'Search workspace file contents for text or a JavaScript regular expression. Returns up to 30 matches as path:line:text.', {
      query: { type: 'string', description: 'Literal text to find, or a JavaScript regular expression' },
      path: { type: 'string', description: 'Optional subfolder or file path to search in' }
    }, ['query'])
  ]
}

export const FILE_TOOLS = fileTools()
