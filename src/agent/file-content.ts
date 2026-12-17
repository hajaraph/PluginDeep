import type { ImageAttachment } from '../types.ts'

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_TEXT_BYTES = 2 * 1024 * 1024
const MAX_CHARS = 12000

export function imageType(bytes: Buffer): string | undefined {
  const prefix = bytes.toString('hex', 0, 8)
  if (prefix === '89504e470d0a1a0a') return 'image/png'
  if (prefix.startsWith('ffd8ff')) return 'image/jpeg'
  if (prefix.startsWith('474946383761') || prefix.startsWith('474946383961')) return 'image/gif'
  if (prefix.startsWith('52494646') && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
}

export function parseImage(value: unknown): ImageAttachment | undefined {
  if (typeof value !== 'string' || value.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3) + 32) return
  const match = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+={0,2})$/.exec(value)
  if (!match || match[2].length % 4) return
  const bytes = Buffer.from(match[2], 'base64')
  if (bytes.length > MAX_IMAGE_BYTES || imageType(bytes) !== match[1]) return
  return { mimeType: match[1], data: match[2] }
}

export function decodeText(bytes: Buffer): string | undefined {
  const bom = bytes.length >= 2 ? bytes.readUInt16LE() : 0
  const encoding = bom === 0xfeff ? 'utf-16le' : bom === 0xfffe ? 'utf-16be' : 'utf-8'
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
    if (!text.includes('\0')) return text
  } catch { /* données binaires ou encodage non reconnu */ }
}

export function encodeText(text: string, original: Buffer): Buffer {
  const bom = original.length >= 2 ? original.readUInt16LE() : 0
  if (bom === 0xfeff || bom === 0xfffe) {
    const data = Buffer.from('\ufeff' + text, 'utf16le')
    return bom === 0xfffe ? data.swap16() : data
  }
  return Buffer.from(original.toString('hex', 0, 3) === 'efbbbf' ? '\ufeff' + text : text)
}

export type FileRead = { output: string; image?: ImageAttachment }

export function readContent(path: string, bytes: Buffer, args: Record<string, unknown>): FileRead {
  const mimeType = imageType(bytes)
  if (bytes.length > (mimeType ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES)) throw Error('Fichier trop volumineux : ' + path)
  if (mimeType) {
    return { output: '[' + path + '] ' + mimeType, image: { mimeType, data: bytes.toString('base64') } }
  }
  const text = decodeText(bytes)
  if (text === undefined) throw Error('Fichier binaire ou encodage non pris en charge : ' + path)
  const lines = text.split(/\r\n?|\n/)
  const offset = Math.max(1, Math.floor(Number(args.offset)) || 1)
  const limit = Math.min(500, Math.max(1, Math.floor(Number(args.limit)) || 200))
  const column = Math.max(1, Math.floor(Number(args.column)) || 1)
  if (offset > lines.length) return { output: '[' + path + '] Fin du fichier (' + lines.length + ' lignes).' }

  let output = '[' + path + ']\n'
  let line = offset
  for (; line <= lines.length && line < offset + limit; line++) {
    const start = line === offset ? column - 1 : 0
    const value = lines[line - 1].slice(start)
    const label = line + '| '
    let room = MAX_CHARS - output.length - label.length - 1
    if (value.length > room) {
      if (line !== offset) break
      if (/[\uD800-\uDBFF]/.test(value[room - 1])) room--
      return { output: output + label + value.slice(0, room) + '\n…[read_file offset=' + line + ', column=' + (column + room) + ']' }
    }
    output += label + value + '\n'
  }
  if (line <= lines.length) {
    output += '…[' + path + ' : lignes ' + offset + '-' + (line - 1) + ' sur ' + lines.length + ', read_file offset=' + line + ']'
  }
  return { output: output.replace(/\n$/, '') }
}
