import { lstatSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  isValidScreenCaptureId,
  SCREEN_CAPTURE_DIR_NAME,
  SCREEN_CAPTURE_INLINE_LIMIT_BYTES,
  SCREEN_CAPTURE_MAX_PER_MESSAGE,
} from '#shared/protocol/screen-dictation.ts'

const MAX_METADATA_READ_BYTES = 256 * 1024

export interface ResolvedScreenCapture {
  id: string
  metadataPath: string
  frames: number
  inlineText: string | null
}

function ownedRealDirectory(path: string, uid: number | undefined): boolean {
  try {
    const stat = lstatSync(path)
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false
    if (uid !== undefined && stat.uid !== uid) return false
    return true
  } catch {
    return false
  }
}

function ownedRealFile(path: string, uid: number | undefined): { size: number } | null {
  try {
    const stat = lstatSync(path)
    if (!stat.isFile() || stat.isSymbolicLink()) return null
    if (uid !== undefined && stat.uid !== uid) return null
    if (stat.size > MAX_METADATA_READ_BYTES) return null
    return { size: stat.size }
  } catch {
    return null
  }
}

function frameCountFromMetadata(content: string): number {
  const header = /^frames:\s*(\d+)\s*$/m.exec(content)
  if (header) {
    const parsed = Number.parseInt(header[1]!, 10)
    if (Number.isFinite(parsed) && parsed >= 0) return parsed
  }
  return (content.match(/\.webp\s*$/gm) ?? []).length
}

/**
 * Validates capture IDs strictly under `<baseDir>/hobkin-screen-dictation/<id>/metadata.txt`
 * and resolves their metadata for injection into agent payloads.
 */
export function resolveScreenCaptures(
  captureIds: readonly string[],
  baseTempDir = tmpdir(),
): ResolvedScreenCapture[] {
  if (!captureIds.length) return []
  const uid = process.getuid?.()
  const root = join(baseTempDir, SCREEN_CAPTURE_DIR_NAME)
  if (!ownedRealDirectory(root, uid)) return []

  const seen = new Set<string>()
  const resolved: ResolvedScreenCapture[] = []
  for (const id of captureIds) {
    if (resolved.length >= SCREEN_CAPTURE_MAX_PER_MESSAGE) break
    if (!isValidScreenCaptureId(id) || seen.has(id)) continue
    seen.add(id)
    const sessionDir = join(root, id)
    if (!ownedRealDirectory(sessionDir, uid)) continue
    const metadataPath = join(sessionDir, 'metadata.txt')
    const file = ownedRealFile(metadataPath, uid)
    if (!file) continue
    let content: string
    try {
      content = readFileSync(metadataPath, 'utf8')
    } catch {
      continue
    }
    const frames = frameCountFromMetadata(content)
    const inlineText = Buffer.byteLength(content, 'utf8') <= SCREEN_CAPTURE_INLINE_LIMIT_BYTES
      ? content.trimEnd()
      : null
    resolved.push({ id, metadataPath, frames, inlineText })
  }
  return resolved
}

export function formatScreenCaptureBlock(capture: ResolvedScreenCapture): string {
  const safePath = capture.metadataPath.replace(/["\r\n]/g, '')
  if (capture.inlineText !== null) {
    return [
      `<screen-dictation metadata="${safePath}" frames="${capture.frames}">`,
      'The user captured screenshots while dictating. Match timestamps, mouse positions, and spoken phrases below, then read only the .webp images you need.',
      '',
      capture.inlineText,
      '</screen-dictation>',
    ].join('\n')
  }
  return [
    `<screen-dictation metadata="${safePath}" frames="${capture.frames}">`,
    'The user captured screenshots while dictating. Read metadata.txt at the path above to match timestamps, mouse positions, and spoken phrases to the screenshots, then inspect only the .webp images you need.',
    '</screen-dictation>',
  ].join('\n')
}

export interface ScreenDictationBudget {
  maxChars?: number
  maxBytes?: number
}

function fitsBudget(text: string, budget?: ScreenDictationBudget): boolean {
  if (!budget) return true
  if (budget.maxChars !== undefined && text.length > budget.maxChars) return false
  if (budget.maxBytes !== undefined && Buffer.byteLength(text, 'utf8') > budget.maxBytes) return false
  return true
}

export function appendScreenDictationContext(
  words: string,
  captureIds: readonly string[] | undefined,
  baseTempDir = tmpdir(),
  budget?: ScreenDictationBudget,
): { text: string; attachedCount: number } {
  if (!captureIds?.length) return { text: words, attachedCount: 0 }
  const resolved = resolveScreenCaptures(captureIds, baseTempDir)
  if (!resolved.length) return { text: words, attachedCount: 0 }
  const trimmed = words.trim()
  const base = trimmed || 'See the attached screen capture.'
  const inlined = `${base}\n\n${resolved.map(formatScreenCaptureBlock).join('\n\n')}`
  if (fitsBudget(inlined, budget)) {
    return {
      text: inlined,
      attachedCount: resolved.length,
    }
  }
  const compact = `${base}\n\n${resolved.map((capture) => formatScreenCaptureBlock({ ...capture, inlineText: null })).join('\n\n')}`
  return {
    text: compact,
    attachedCount: resolved.length,
  }
}
