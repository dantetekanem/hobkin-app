import { createInterface } from 'node:readline'
import type { Readable } from 'node:stream'
import type { Questions } from './questions.ts'
import type { WorkStartTarget } from './work-control.ts'

export type ConfirmationPrompt = (prompt: string, signal: AbortSignal) => Promise<boolean>

export interface SheetConfirmation {
  from: string
  question: string
  detail: string
  approveLabel?: string
  cancelLabel?: string
}

export interface SheetWindow {
  send(data: string, callback: (error?: Error) => void): void
  once(event: 'close', listener: () => void): unknown
  off(event: 'close', listener: () => void): unknown
}

const MAX_HEADING = 120
const DISALLOWED_CHARS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu
const BOILERPLATE_LINES = [
  /^Choose Approve only (?:if you intend this exact change|to request cancellation)\.$/i,
  /^Approve only if you intend this exact (?:action|change)\.$/i,
  /^Approve only if this is your own choice\.$/i,
]
const METADATA_PREFIX = /^(?:Exact ID|Home|Recipient|Project|Repository|Item|Review|Commit|Base):/i

function cleanText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, ' ')
    .split('\n')
    .map(line => line.replace(DISALLOWED_CHARS, ''))
    .join('\n')
}

function cleanSingleLine(text: string): string {
  return text.replace(DISALLOWED_CHARS, ' ').replace(/\s+/g, ' ').trim()
}

function capitalize(text: string): string {
  return /^[a-z]/.test(text) ? text[0]!.toUpperCase() + text.slice(1) : text
}

function labelForKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .trim()
  return capitalize(spaced || key)
}

function formatJsonValue(value: unknown, depth = 0): string {
  if (value === null || value === undefined) return 'none'
  if (typeof value === 'string') return cleanSingleLine(value)
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (Array.isArray(value)) {
    if (!value.length) return 'none'
    return value.map(item => formatJsonValue(item, depth + 1)).join(', ')
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined)
    if (!entries.length) return 'none'
    if (depth >= 2) return entries.map(([k, v]) => `${labelForKey(k)}: ${String(v)}`).join(', ')
    return entries.map(([k, v]) => `${labelForKey(k)}: ${formatJsonValue(v, depth + 1)}`).join(', ')
  }
  return String(value)
}

function formatJsonObjectLines(record: Record<string, unknown>): string[] {
  const lines: string[] = []
  for (const [key, value] of Object.entries(record)) {
    if (value === undefined || value === null) continue
    if (Array.isArray(value) && value.length === 0) continue
    lines.push(`${labelForKey(key)}: ${formatJsonValue(value, 1)}`)
  }
  return lines
}

function tryParseObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim()
  if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null
  try {
    const parsed: unknown = JSON.parse(trimmed)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function readableBlocks(text: string): string[] {
  const paragraphs = text.split(/\n{2,}/)
  const result: string[] = []
  for (const paragraph of paragraphs) {
    const parsed = tryParseObject(paragraph)
    if (parsed) {
      const formatted = formatJsonObjectLines(parsed)
      if (formatted.length) result.push(formatted.join('\n'))
      continue
    }
    const kept: string[] = []
    for (const rawLine of paragraph.split('\n')) {
      const line = rawLine.trimEnd()
      const trimmed = line.trim()
      if (!trimmed) continue
      if (BOILERPLATE_LINES.some(pattern => pattern.test(trimmed))) continue
      const inlineObject = tryParseObject(trimmed)
      if (inlineObject) {
        kept.push(...formatJsonObjectLines(inlineObject))
        continue
      }
      // Replace inline JSON objects after a label (e.g. "Changes: {...}") with readable pairs.
      const labelled = /^([^:]{1,40}:)\s*(\{.*\})$/.exec(trimmed)
      const labelledObject = labelled ? tryParseObject(labelled[2]!) : null
      if (labelled && labelledObject) {
        const inline = formatJsonValue(labelledObject, 1)
        kept.push(`${labelled[1]} ${inline}`)
        continue
      }
      kept.push(line)
    }
    if (kept.length) result.push(kept.join('\n'))
  }
  return result
}

/**
 * Turns a plain-text host confirmation prompt into a clean Fincol-style QuestionSheet spec:
 * a single-line heading <= 120 chars and readable detail without raw JSON dumps or OS dialog boilerplate.
 */
export function formatConfirmationPrompt(
  from: string,
  prompt: string,
  options: { approveLabel?: string; cancelLabel?: string } = {},
): SheetConfirmation {
  const source = cleanSingleLine(from) || 'Hobkin'
  const sanitized = cleanText(prompt).trim()
  const base = {
    from: source,
    ...(options.approveLabel ? { approveLabel: cleanSingleLine(options.approveLabel) } : {}),
    ...(options.cancelLabel ? { cancelLabel: cleanSingleLine(options.cancelLabel) } : {}),
  }

  const wholeJson = tryParseObject(sanitized)
  if (wholeJson) {
    const heading = wholeJson.verdict === 'remove-review'
      ? 'Remove this review from Hobkin?'
      : `Confirm ${source} change?`
    const detail = formatJsonObjectLines(wholeJson).join('\n')
    return { ...base, question: heading, detail }
  }

  const blocks = readableBlocks(sanitized)
  if (!blocks.length) {
    return { ...base, question: `Confirm ${source} change?`, detail: '' }
  }

  const [firstBlock, ...restBlocks] = blocks
  const firstLines = firstBlock!.split('\n')
  const firstLine = firstLines[0]!.trim()
  const restOfFirst = firstLines.slice(1).join('\n')
  const tail = [restOfFirst, ...restBlocks].filter(Boolean).join('\n\n')

  if (METADATA_PREFIX.test(firstLine)) {
    const question = sanitized.includes('Dismiss without answering.')
      ? 'Dismiss this Action Item?'
      : `Confirm ${source} change?`
    return { ...base, question, detail: blocks.join('\n\n') }
  }

  const questionSplit = /^(.+?\?)\s+(.+)$/.exec(firstLine)
  if (questionSplit && questionSplit[1]!.length <= MAX_HEADING) {
    const question = capitalize(questionSplit[1]!)
    const detail = [questionSplit[2]!, tail].filter(Boolean).join('\n\n')
    return { ...base, question, detail }
  }

  if (firstLine.length <= MAX_HEADING) {
    return { ...base, question: capitalize(firstLine), detail: tail }
  }

  return { ...base, question: `Confirm ${source} change?`, detail: blocks.join('\n\n') }
}

function validConfirmation(request: SheetConfirmation): boolean {
  const from = request.from.trim()
  const question = request.question.trim()
  if (!from || !question || question.includes('\n') || question.length > 140) return false
  if (DISALLOWED_CHARS.test(from) || DISALLOWED_CHARS.test(question)) return false
  if (request.detail.split('\n').some(line => DISALLOWED_CHARS.test(line))) return false
  return true
}

/**
 * The single shared trusted in-app confirmation channel for the live Mac desktop.
 * The host token also belongs to the CLI; only the parent Tauri app can write to `parent` (stdin)
 * from the focused main webview (`approve_work_start`). Never falls back to any OS dialog.
 */
export function confirmationSheet(questions: Questions, window: () => SheetWindow | null, parent: Readable, native?: (line: string, signal: AbortSignal) => void) {
  const pipe = createInterface({ input: parent, terminal: false })
  const closed = new AbortController()
  let pending: { socket: SheetWindow; cancel: () => void } | undefined
  const close = () => {
    closed.abort()
    pipe.close()
  }
  pipe.once('error', close)
  pipe.once('close', () => closed.abort())
  pipe.on('line', line => {
    if (closed.signal.aborted) return
    if (!line.startsWith('start:')) return native?.(line, closed.signal)
    if (!pending) return
    if (window() !== pending.socket) return pending.cancel()
    const [, id, revision, extra] = line.split(':')
    if (id && revision && extra === undefined) questions.approveConfirmation(id, revision)
  })

  const confirm = async (request: SheetConfirmation, signal: AbortSignal): Promise<boolean> => {
    if (signal.aborted) return false
    if (!validConfirmation(request)) throw Error('Confirmation details invalid.')
    const socket = window()
    if (!socket || pending || closed.signal.aborted) throw Error('No single Hobkin window available.')
    const disconnected = new AbortController()
    const cancel = () => disconnected.abort()
    pending = { socket, cancel }
    socket.once('close', cancel)
    const lifetime = AbortSignal.any([signal, closed.signal, disconnected.signal])
    try {
      const answer = await questions.askConfirmation(
        request,
        question => {
          try { socket.send(JSON.stringify({ type: 'ask', question }), error => { if (error) cancel() }) }
          catch { cancel() }
        },
        lifetime,
      )
      if (answer === undefined) throw Error('Confirmation unavailable.')
      return answer === 'start' && !lifetime.aborted && window() === socket
    } finally {
      socket.off('close', cancel)
      pending = undefined
    }
  }

  return {
    close,
    windowChanged() {
      if (pending && window() !== pending.socket) pending.cancel()
    },
    confirm,
    confirmWorkStart(target: WorkStartTarget, signal: AbortSignal): Promise<boolean> {
      return confirm({
        from: 'Work',
        question: 'Start this task now?',
        detail: `“${target.title}” in ${target.project}.\nThis may start an extra worker.`,
        approveLabel: 'Start',
      }, signal)
    },
    promptFor(from: string, options: { approveLabel?: string; cancelLabel?: string } = {}): ConfirmationPrompt {
      return (prompt: string, signal: AbortSignal) => confirm(formatConfirmationPrompt(from, prompt, options), signal)
    },
  }
}
