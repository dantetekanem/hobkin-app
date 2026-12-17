import { closeSync, constants, fstatSync, lstatSync, openSync, readSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ImageContent } from 'hobkin/src/cli/application.mjs'

const MiB = 1024 * 1024
export const INLINE_MEDIA_LIMIT = 24 * MiB
// Start below the observed provider ceiling to leave room for more tool results in the next turn.
export const INLINE_MEDIA_CHECKPOINT_AT = 12 * MiB
const LOG_TAIL_BYTES = 8 * MiB
const MEDIA_READ_LIMIT = 1024

export const MEDIA_HISTORY_FULL = 'Antigravity’s earlier images fill this conversation’s media budget. Try bare /compact once. If it fails, send /recover-media followed by your new request. This keeps the chat transcript and starts a clean Antigravity context without replaying the failed request.'
export const INLINE_ATTACHMENTS_FULL = 'These attachments alone exceed Antigravity’s inline media budget. Send fewer or smaller attachments; none were sent.'

export function attachmentBytes(images: readonly ImageContent[] = []): number {
  return images.reduce((bytes, image) => bytes + image.data.length, 0)
}

/** agy can emit this executor failure as assistant text and still return end_turn. Match the native envelope, not prose. */
export function isInlineMediaError(text: string): boolean {
  const error = 'resolving message\\[\\d+\\] media: mediaresolve: request inline media budget exceeded: request media exceeds limit \\d+\\.?$'
  const trimmed = text.trim()
  return new RegExp(`^${error}`).test(trimmed)
    || new RegExp(`(?:^|\\n)[ \\t]*⚠\\s+agent executor error:\\s+generating and executing:\\s+${error}`).test(trimmed)
}

function transcriptTail(file: string): string {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) return ''
    const size = info.size
    const start = Math.max(0, size - LOG_TAIL_BYTES)
    const buffer = Buffer.alloc(size - start)
    let read = 0
    while (read < buffer.length) {
      const n = readSync(fd, buffer, read, buffer.length - read, start + read)
      if (n === 0) break
      read += n
    }
    const text = buffer.toString('utf8', 0, read)
    if (start === 0) return text
    const lineEnd = text.indexOf('\n')
    return lineEnd === -1 ? '' : text.slice(lineEnd + 1)
  } finally {
    closeSync(fd)
  }
}

/** A best-effort lower bound from agy's own observed log format; never load media bodies or modify native history. */
export function retainedInlineMedia(file: string): { bytes: number; checkpoint: number } {
  let text: string
  try { text = transcriptTail(file) } catch { return { bytes: 0, checkpoint: -1 } }
  const dir = join(dirname(file), 'media')
  let canReadMedia = false
  try { canReadMedia = lstatSync(dir).isDirectory() } catch { /* No native media directory yet. */ }
  const media = new Map<string, number>()
  let bytes = 0
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? ''
    if (!line.includes('"media"') && !line.includes('"CHECKPOINT"')) continue
    let row: unknown
    try { row = JSON.parse(line) } catch { continue }
    if (!row || typeof row !== 'object') continue
    const checkpoint = 'type' in row && row.type === 'CHECKPOINT' && 'status' in row && row.status === 'DONE'
      && 'step_index' in row && typeof row.step_index === 'number' ? row.step_index : null
    const parts: readonly unknown[] = canReadMedia && bytes <= INLINE_MEDIA_LIMIT && 'media' in row && Array.isArray(row.media) ? row.media : []
    for (const part of parts) {
      if (!part || typeof part !== 'object' || !('uri' in part) || typeof part.uri !== 'string' || !part.uri.startsWith('file:')) continue
      const uri = part.uri
      let size = media.get(uri)
      if (size === undefined) {
        if (media.size >= MEDIA_READ_LIMIT) continue
        size = 0
        try {
          const path = fileURLToPath(uri)
          if (dirname(path) === dir) {
            const stat = lstatSync(path)
            if (stat.isFile()) size = 4 * Math.ceil(stat.size / 3)
          }
        } catch { /* Native media is not available locally. */ }
        media.set(uri, size)
      }
      bytes += size
      if (bytes > INLINE_MEDIA_LIMIT) break
    }
    if (checkpoint !== null) return { bytes, checkpoint }
  }
  return { bytes, checkpoint: -1 }
}
