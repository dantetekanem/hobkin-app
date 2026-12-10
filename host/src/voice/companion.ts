import { scrubText } from '#shared/integrations/redact.ts'
import { redactSecret } from './credentials.ts'

export const VOICE_MODE_MESSAGE_PREFIX = '[voice mode]: '

export interface ObservedMainMessage {
  id?: string
  role?: string
  content?: string
  text?: string
  at?: string | number
  cleared?: boolean
  dismissed?: boolean
}

export interface MainChatBaseline {
  knownIds: ReadonlySet<string>
  anchorId: string | null
  priorMatchingUsers: number
}

export interface MainChatReplyMatch {
  foundUser: boolean
  reply: string | null
  followedByUser: boolean
}

function scrub(text: string): string {
  // Also cover quoted JSON fields and quoted assignments (including values with spaces).
  return scrubText(redactSecret(text))
    .replace(/(\b[\w-]*(?:password|passwd|pwd|secret|token|api[ _-]?key|credential)[\w-]*["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;&"']+)/gi, '$1[hidden]')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[hidden]')
}

export function scrubVoiceCompanionText(text: string): string {
  return scrub(text)
}

export function formatVoiceModeMessage(message: string): string {
  const clean = message.trim()
  if (!clean) return ''
  const withoutPrefix = clean.replace(/^\[voice mode\]\s*:\s*/i, '').trim()
  if (!withoutPrefix) return ''
  return `${VOICE_MODE_MESSAGE_PREFIX}${withoutPrefix}`
}

function messageText(row: ObservedMainMessage): string {
  if (typeof row.content === 'string' && row.content.trim()) return row.content.trim()
  if (typeof row.text === 'string' && row.text.trim()) return row.text.trim()
  return ''
}

function normalizeMatchText(text: string): string {
  return text.trim().replace(/\s+/g, ' ')
}

function activeConversationRows(messages?: readonly ObservedMainMessage[] | null): Array<{ id: string | null; role: 'user' | 'assistant'; text: string }> {
  if (!Array.isArray(messages)) return []
  const rows: Array<{ id: string | null; role: 'user' | 'assistant'; text: string }> = []
  for (const row of messages) {
    if (!row || typeof row !== 'object' || row.cleared || row.dismissed) continue
    if (row.role !== 'user' && row.role !== 'assistant') continue
    const text = messageText(row)
    if (!text) continue
    rows.push({
      id: typeof row.id === 'string' && row.id.trim() ? row.id.trim() : null,
      role: row.role,
      text,
    })
  }
  return rows
}

/** Captures the main chat state immediately before delegating a `[voice mode]: ...` message so older turns are never replayed. */
export function captureMainChatBaseline(
  messages: readonly ObservedMainMessage[] | null | undefined,
  delegatedText: string,
): MainChatBaseline {
  const rows = activeConversationRows(messages)
  const target = normalizeMatchText(delegatedText)
  const knownIds = new Set<string>()
  let anchorId: string | null = null
  let priorMatchingUsers = 0
  for (const row of rows) {
    if (row.id) {
      knownIds.add(row.id)
      anchorId = row.id
    }
    if (row.role === 'user' && normalizeMatchText(row.text) === target) {
      priorMatchingUsers++
    }
  }
  return { knownIds, anchorId, priorMatchingUsers }
}

/** Finds the assistant reply in main chat belonging specifically to a delegated `[voice mode]: ...` message. */
export function extractMainChatReply(
  messages: readonly ObservedMainMessage[] | null | undefined,
  delegatedText: string,
  baseline: MainChatBaseline,
): MainChatReplyMatch {
  const rows = activeConversationRows(messages)
  const target = normalizeMatchText(delegatedText)
  if (!target || rows.length === 0) return { foundUser: false, reply: null, followedByUser: false }

  let userIdx = -1
  if (baseline.anchorId) {
    const anchorIdx = rows.findIndex((row) => row.id === baseline.anchorId)
    if (anchorIdx >= 0) {
      for (let i = rows.length - 1; i > anchorIdx; i--) {
        if (rows[i]!.role === 'user' && normalizeMatchText(rows[i]!.text) === target) {
          userIdx = i
          break
        }
      }
    }
  }

  if (userIdx === -1 && baseline.knownIds.size > 0 && rows.some((row) => row.id !== null)) {
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]!
      if (row.role === 'user' && row.id !== null && !baseline.knownIds.has(row.id) && normalizeMatchText(row.text) === target) {
        userIdx = i
        break
      }
    }
  }

  if (userIdx === -1 && (!baseline.anchorId || !rows.some((row) => row.id === baseline.anchorId))) {
    const matches: number[] = []
    for (let i = 0; i < rows.length; i++) {
      if (rows[i]!.role === 'user' && normalizeMatchText(rows[i]!.text) === target) {
        matches.push(i)
      }
    }
    if (matches.length > baseline.priorMatchingUsers) {
      userIdx = matches.at(-1)!
    }
  }

  if (userIdx === -1) return { foundUser: false, reply: null, followedByUser: false }

  let reply: string | null = null
  let followedByUser = false
  for (let i = userIdx + 1; i < rows.length; i++) {
    const row = rows[i]!
    if (row.role === 'user') {
      followedByUser = true
      break
    }
    if (row.role === 'assistant' && row.text) {
      reply = row.text
    }
  }
  return { foundUser: true, reply, followedByUser }
}

export function normalizeSpokenCompanionAnswer(raw: string): string {
  const clean = scrub(raw)
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/<\/?[a-z][\w:-]*(?:\s[^<>]*)?>/gi, ' ')
    .replace(/\[(?:COMPANION RESULT|LIVE AGENT UPDATE)\]/gi, ' ')
    .replace(/!?\[([^\]\n]*)\]\(https?:\/\/[^)\s]+\)/gi, '$1')
    .replace(/https?:\/\/[^\s<>]+/gi, (url) => `the linked page${/[.!?,;:]$/.exec(url)?.[0] ?? ''}`)
    .replace(/^[ \t]*\|?[ \t:|-]*---[ \t:|-]*$/gm, ' ')
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|[-*+•][ \t]+|\d+[.)][ \t]+)/gm, '')
    .replace(/\|/g, ' ')
    .replace(/[*`]|(?<!\w)_+|_+(?!\w)/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,!?;:])/g, '$1')
    .trim()
  if (clean.length <= 1400) return clean
  const prefix = clean.slice(0, 1399)
  const end = [...prefix.matchAll(/[.!?](?=\s|$)/g)].at(-1)?.index
  if (end !== undefined) return prefix.slice(0, end + 1)
  return `${prefix.replace(/\s+\S*$/, '').trimEnd()}…`
}
