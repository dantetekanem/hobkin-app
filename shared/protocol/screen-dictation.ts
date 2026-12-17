export const SCREEN_CAPTURE_DIR_NAME = 'hobkin-screen-dictation'
export const SCREEN_CAPTURE_ID_PATTERN = '^[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$'
export const SCREEN_CAPTURE_ID_RE = /^[0-9]{8}-[0-9]{6}-[0-9a-f]{8}$/
export const SCREEN_CAPTURE_INLINE_LIMIT_BYTES = 6144
export const SCREEN_CAPTURE_MAX_PER_MESSAGE = 4

export function isValidScreenCaptureId(value: unknown): value is string {
  return typeof value === 'string' && SCREEN_CAPTURE_ID_RE.test(value)
}

export interface ParsedScreenDictationBlock {
  metadata: string
  frames: number
}

const SCREEN_DICTATION_BLOCK_RE = /\n*<screen-dictation metadata="([^"\n]+)" frames="(\d+)">[\s\S]*?<\/screen-dictation>\s*/g

/**
 * Splits appended `<screen-dictation>` payload blocks away from user-authored prose
 * so chat bubbles stay clean while agents receive the full metadata block.
 */
export function splitScreenDictationBlocks(input: string): {
  text: string
  captures: ParsedScreenDictationBlock[]
} {
  if (!input.includes('<screen-dictation ')) return { text: input, captures: [] }
  const captures: ParsedScreenDictationBlock[] = []
  const cleaned = input.replace(SCREEN_DICTATION_BLOCK_RE, (_match, metadata: string, framesRaw: string) => {
    const frames = Number.parseInt(framesRaw, 10)
    captures.push({ metadata, frames: Number.isFinite(frames) && frames >= 0 ? frames : 0 })
    return ''
  })
  return { text: cleaned.trim(), captures }
}
