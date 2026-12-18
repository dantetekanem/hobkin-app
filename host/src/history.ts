import { createReadStream } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { withoutBriefNote } from 'hobkin/src/cli/brief.mjs'
import { isHoldBrief } from 'hobkin/src/cli/holds.mjs'
import { withoutLearningNote } from 'hobkin/src/cli/learning/note.mjs'
import { resolveDataRoot } from 'hobkin/src/cli/migration/admission.mjs'
import { reportText, splitReportReference } from 'hobkin/src/cli/reports.mjs'
import { isWakeBrief } from 'hobkin/src/cli/wake.mjs'
import { withoutWorkNote } from 'hobkin/src/cli/work/chat.mjs'
import type { HistoryConversation, HistoryEntry, HistoryMessage } from '#shared/commands/registry.ts'
import { shellFields } from '#shared/protocol/snapshot.ts'
import { agentHistory, type AgentHistoryState } from './agent-history.ts'
import { hobkinOfAgent } from '#shared/protocol/hobkins.ts'
import { Unavailable } from './commands.ts'
import { rasterImage } from './message-images.ts'
import type { StoredImage } from '#shared/commands/registry.ts'

/** hobkin's names for its main conversations: `mainSessionFile` and `openImportedPiSession` in its `src/cli/pi-session.mjs`. */
export const MAIN = /^(?:main(?:-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})?|legacy-[\da-f]{64})\.jsonl$/i
/** Chat's own cut for one message (`chatMessage` in hobkin's `src/cli/application.mjs`), and a title's. */
const LONGEST = 8192
const TITLE = 80

/** How much History reads, so a home of long conversations cannot hold the host up. */
export interface HistoryLimits {
  /** Conversations listed, newest file first. */
  files: number
  /** Bytes read of one file. Of a longer one, its start. */
  bytes: number
  /** Messages a conversation opens with: the newest. */
  messages: number
}
const LIMITS: HistoryLimits = { files: 100, bytes: 32 * 1024 * 1024, messages: 400 }

interface PiEntry {
  type?: unknown
  id?: unknown
  parentId?: unknown
  timestamp?: unknown
  name?: unknown
  message?: { role?: unknown; content?: unknown; display?: unknown; timestamp?: unknown; [key: string]: unknown }
}
interface Read {
  title: string
  at: number
  cut: boolean
  messages: HistoryMessage[]
  image?: StoredImage | null
  /** Pi gave it a name. */
  named: boolean
  /** The first user message and the first answer after it: what a made title comes from. Empty when the user said nothing. */
  words: string[]
}
/** What a host with a model for titles gives History. */
export interface Titling {
  get(key: string, words: string[]): string | null | undefined
  want(key: string, words: string[]): void
  pending(): number
}
type Found = { id: string; file: string; size: number; changed: number }

const timeOf = (value: unknown): number | null => {
  const at = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isFinite(at) ? at : null
}
const parts = (content: unknown): { type?: unknown; text?: unknown }[] => (Array.isArray(content) ? content : [])
/** Only a message's text is words. Thinking, tool calls and pictures are not. */
const wordsOf = (content: unknown) =>
  typeof content === 'string' ? content : parts(content).flatMap((part) => (part?.type === 'text' && typeof part.text === 'string' ? [part.text] : [])).join('\n')

/** A message as hobkin's Chat shows it, or null for one Chat leaves out. */
function shown(entry: PiEntry): HistoryMessage | null {
  const { message } = entry
  if (entry.type !== 'message' || !message || message.display === false) return null
  const shell = shellFields(message)
  if (shell) return { id: typeof entry.id === 'string' ? entry.id : undefined, role: 'bashExecution', ...shell, text: shell.output, at: timeOf(message.timestamp) ?? timeOf(entry.timestamp) }
  if (message.role !== 'user' && message.role !== 'assistant') return null
  const words = wordsOf(message.content)
  if (isHoldBrief(words) || isWakeBrief(words)) return null
  const { text, about } = splitReportReference(withoutBriefNote(withoutLearningNote(withoutWorkNote(words))))
  const said = reportText(text).slice(0, LONGEST)
  const images = parts(message.content).filter((part) => part?.type === 'image').length
  if (!said && !images) return null
  return { id: typeof entry.id === 'string' ? entry.id : undefined, role: message.role, text: said, at: timeOf(message.timestamp) ?? timeOf(entry.timestamp), ...(about ? { about } : {}), ...(images ? { images } : {}) }
}

/** One conversation, read from its start up to the limit: Pi's header, then the branch its last entry is on. Null for a file that is not one. */
async function readConversation({ file, size, changed }: Found, bytes: number, wanted?: { messageId: string; ordinal: number }): Promise<Read | null> {
  const input = createReadStream(file, { encoding: 'utf8', end: Math.max(0, bytes - 1) })
  let header: PiEntry | null = null
  let name: string | null = null
  let last: string | null = null
  let image: StoredImage | null = null
  const entries = new Map<string, { parent: unknown; message: HistoryMessage | null }>()
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      let entry: PiEntry
      try {
        entry = JSON.parse(line) as PiEntry
      } catch {
        // A line cut short, by a crash or by the limit, costs that line.
        continue
      }
      if (!header) {
        if (entry?.type !== 'session') return null
        header = entry
      } else if (typeof entry?.id === 'string') {
        if (entry.type === 'session_info') name = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : null
        entries.set(entry.id, { parent: entry.parentId, message: shown(entry) })
        if (wanted?.messageId === entry.id) image = rasterImage(parts(entry.message?.content).filter((part) => part?.type === 'image')[wanted.ordinal])
        last = entry.id
      }
    }
  } finally {
    input.destroy()
  }
  if (!header) return null

  // Pi keeps a conversation as a tree, and the one it reopens is the branch of its last entry.
  const messages: HistoryMessage[] = []
  for (let at = entries.get(last ?? ''), steps = 0; at && steps < entries.size; at = entries.get(String(at.parent)), steps++) {
    if (at.message) messages.push(at.message)
  }
  messages.reverse()
  const asked = messages.findIndex(({ role, text }) => role === 'user' && text.trim())
  const first = messages[asked]?.text.trim().split('\n')[0]!.trim()
  const answer = asked < 0 ? undefined : messages.slice(asked + 1).find(({ role, text }) => role === 'assistant' && text.trim())
  return {
    title: (name ?? first ?? 'A conversation without words').slice(0, TITLE),
    named: name !== null,
    words: asked < 0 ? [] : [messages[asked]!.text.trim(), ...(answer ? [answer.text.trim()] : [])],
    at: messages.at(-1)?.at ?? timeOf(header.timestamp) ?? changed,
    cut: size > bytes,
    messages,
    ...(wanted ? { image } : {}),
  }
}

/**
 * hobkin's main conversations, read from the home's `sessions` folder and never written: the one hobkin is in, and
 * each one a `/reset` left behind (`connectMain` in hobkin's `src/cli/runtime.mjs` opens a new file and keeps the old).
 * What `/clear` hides stays in its conversation, so History shows it too.
 */
export class History {
  private readonly root: string
  private readonly current: () => string | null | undefined
  private readonly limits: HistoryLimits
  /** What each file held when it was last listed, so a file that did not change is not read again. */
  private readonly listed = new Map<string, { stamp: string; read: (Omit<HistoryEntry, 'id' | 'current' | 'source'> & { named: boolean; words: string[] }) | null }>()
  private readonly titles?: Titling
  private readonly agents?: () => Promise<AgentHistoryState> | undefined

  /** `current` is the file of the conversation hobkin is in now, when hobkin is open. */
  constructor(root: string, current: () => string | null | undefined, limits: HistoryLimits = LIMITS, titles?: Titling, agents?: () => Promise<AgentHistoryState> | undefined) {
    this.root = root
    this.current = current
    this.limits = limits
    this.titles = titles
    this.agents = agents
  }

  /** The title a conversation shows: Pi's name, else a made one, else its first line. A made one is asked for when it is missing. */
  private titled(id: string, { title, named, words }: { title: string; named: boolean; words: string[] }, discovery = false): string {
    if (named) return title
    const made = words.length && this.titles?.get(id, words)
    if (made) return made
    if (discovery) return 'Untitled conversation'
    if (words.length) this.titles?.want(id, words)
    return title
  }

  async list(discovery = false): Promise<{ conversations: HistoryEntry[]; titling?: number }> {
    const current = this.current()
    const resolvedCurrent = current ? resolve(current) : null
    const state = await this.agents?.()
    if (discovery && (!state || !state.runs)) throw new Unavailable('Conversation history is unavailable.')
    const conversations: HistoryEntry[] = state ? agentHistory(state, undefined, discovery).conversations : []
    const files = await this.files(discovery)
    if (discovery && resolvedCurrent && !files.some(found => found.file === resolvedCurrent)) throw new Unavailable('Current conversation is unavailable.')
    const missing: { found: Found; stamp: string }[] = []
    for (const found of files) {
      const stamp = `${found.size} ${found.changed}`
      if (this.listed.get(found.file)?.stamp !== stamp) missing.push({ found, stamp })
    }
    const CONCURRENCY = 8
    for (let i = 0; i < missing.length; i += CONCURRENCY) {
      const batch = missing.slice(i, i + CONCURRENCY)
      const results = await Promise.all(batch.map(({ found }) => readConversation(found, this.limits.bytes)))
      for (let j = 0; j < batch.length; j++) {
        const { found, stamp } = batch[j]!
        const read = results[j]
        this.listed.set(found.file, { stamp, read: read && { ...read, messages: read.messages.length } })
      }
    }
    for (const found of files) {
      const kept = this.listed.get(found.file)
      if (kept?.read) {
        const entry = kept.read
        conversations.push({
          source: 'main',
          id: found.id,
          at: entry.at,
          cut: entry.cut,
          messages: entry.messages,
          title: this.titled(found.id, kept.read, discovery),
          current: resolvedCurrent !== null && resolvedCurrent === found.file,
        })
      }
    }
    return { conversations: conversations.sort((a, b) => b.at - a.at), ...(!discovery && this.titles ? { titling: this.titles.pending() } : {}) }
  }

  async open(id: string, discoveryOnly = false): Promise<HistoryConversation> {
    if (hobkinOfAgent(id)) {
      const state = await this.agents?.()
      const conversation = state && agentHistory(state, { id, limit: this.limits.messages }, discoveryOnly).opened
      if (!conversation) throw new Unavailable(`${id} is not one of hobkin's conversations.`)
      return conversation
    }
    const file = join(this.folder(), id)
    const stat = MAIN.test(id) ? await lstat(file).catch(() => null) : null
    const read = stat?.isFile() ? await readConversation({ id, file, size: stat.size, changed: stat.mtimeMs }, this.limits.bytes) : null
    if (!read) throw new Unavailable(`${id} is not one of hobkin's conversations.`)
    const current = this.current()
    const earlier = Math.max(0, read.messages.length - this.limits.messages)
    const { named, words, ...conversation } = read
    return { source: 'main', id, ...conversation, title: this.titled(id, read, discoveryOnly), messages: read.messages.slice(earlier), earlier, current: !!current && resolve(current) === file }
  }

  async image(id: string, messageId: string, ordinal: number): Promise<StoredImage | null> {
    if (!MAIN.test(id) || !Number.isSafeInteger(ordinal) || ordinal < 0) return null
    const file = join(this.folder(), id)
    const stat = await lstat(file).catch(() => null)
    const read = stat?.isFile() ? await readConversation({ id, file, size: stat.size, changed: stat.mtimeMs }, this.limits.bytes, { messageId, ordinal }) : null
    return read?.messages.slice(-this.limits.messages).some((message) => message.id === messageId) ? read.image ?? null : null
  }

  private folder(): string {
    return resolve(resolveDataRoot(this.root), 'sessions')
  }

  /** The main conversation files, newest first. A link is never followed out of the folder. */
  private async files(discovery = false): Promise<Found[]> {
    const folder = this.folder()
    const found: Found[] = []
    if (discovery) {
      const stat = await lstat(folder).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (stat && !stat.isDirectory()) throw new Unavailable('Conversation folder is unavailable.')
    }
    // A home with no conversation yet has no folder.
    const ids = (await readdir(folder).catch((error: NodeJS.ErrnoException) => {
      if (discovery && error.code !== 'ENOENT') throw error
      return []
    })).filter((name) => MAIN.test(name))
    const STAT_BATCH = 16
    for (let i = 0; i < ids.length; i += STAT_BATCH) {
      const batch = ids.slice(i, i + STAT_BATCH)
      const stats = await Promise.all(
        batch.map((id) => {
          const file = join(folder, id)
          return lstat(file).then(
            (stat) => ({ id, file, stat }),
            (error: NodeJS.ErrnoException) => {
              if (discovery) throw error
              return { id, file, stat: null }
            },
          )
        }),
      )
      for (const { id, file, stat } of stats) {
        if (stat?.isFile()) found.push({ id, file, size: stat.size, changed: stat.mtimeMs })
      }
    }
    return found.sort((a, b) => b.changed - a.changed).slice(0, this.limits.files)
  }
}
