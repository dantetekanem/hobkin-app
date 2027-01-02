import { createHash } from 'node:crypto'
import { dreamWakeOf, scheduleWakeOf } from '#shared/hobkins/wake.ts'
import { MAIN_ACTIVITY, type ActivityEntry } from '#shared/protocol/activity.ts'
import type { HistoryConversation } from '#shared/commands/registry.ts'
import type { HobkinConversation, HobkinSummary, HobkinTurn } from '#shared/protocol/hobkins.ts'
import { MAIN_PULSE, type RunPulse } from '#shared/protocol/pulse.ts'
import type { ChatMessage } from '#shared/protocol/snapshot.ts'
import { categoryLabel, compareCategories } from '#shared/reports/categories.ts'
import { categoryOf, countsAsRead, isReport, kindOf, readerParts, sourceOf, summaryOf, toneOf, triageOf, type Report } from '#shared/reports/report.ts'
import { readerHeadline, shouldLeadWithShort } from '#shared/reports/reader.ts'
import { isPastId } from '#shared/remote/history.ts'
import { filesInMessage } from '#shared/remote/uploads.ts'
import { listNamed, type ChatFile, type ChatItem, type LaunchItem, type RemoteActionItem, type RemoteActivityItem, type RemoteRoutineItem, type ReportHead, type ReportItem, type UsageItem } from '#shared/remote/messaging.ts'
import { RemoteFiles } from './files.ts'
import type { PhoneHistory } from './history.ts'
import { GONE, keyed, type ListContent } from './lists.ts'
import { safeRemoteActivity, safeRemotePreviewText, visibleMetadata, type RemoteAgentRow } from './principal.ts'
import { isOut, Subagents, type Subagent, type SubagentSource } from './subagents.ts'

/** What of Hobkin's snapshot the lists are made from. */
export interface PhoneSnapshot extends SubagentSource {
  readonly busy?: boolean
  /** Since when each run works, and the main chat's turn. */
  readonly pulses?: Readonly<Record<string, Pick<RunPulse, 'startedAt'>>>
  readonly messages?: readonly unknown[]
  readonly hobkins?: readonly unknown[]
  readonly runs?: readonly unknown[]
  readonly reports?: readonly unknown[]
  readonly decisions?: readonly unknown[]
  readonly waiting?: unknown
  readonly schedules?: readonly unknown[]
}

export interface ContentsOptions {
  /** Hobkin's snapshot now. Null until there is one. */
  snapshot: () => PhoneSnapshot | null
  /** Names the main chat's conversation: another one after it was reset. */
  mainThread: () => string | undefined
  /** The steps of a run that works now, or of the main chat's turn. */
  activity: (run: string | 'main') => readonly ActivityEntry[]
  readHobkin: (id: string) => Promise<HobkinConversation>
  readLaunch: () => Promise<Omit<LaunchItem, 'key'>>
  /** Cached subscription usage read synchronously (without spawning CLIs) when available. */
  lastUsage?: () => Omit<UsageItem, 'key'> | null
  /** Refreshes subscription usage (cached up to 2 minutes by Hobkin). */
  readUsage?: () => Promise<Omit<UsageItem, 'key'>>
  /** All conversations there were. */
  history?: Pick<PhoneHistory, 'list' | 'past'>
  /** Something that was still being read is there now. */
  changed: () => void
  /** Authorized local file registry for chat/report downloads. */
  files?: RemoteFiles
  now?: () => number
}

/** The most of one message or report that goes to the phone, in UTF-8 bytes. */
const TEXT_MOST = 512 * 1024
/** The main chat keeps this many messages, so there may be older ones once it is full. */
const MAIN_KEPT = 100
/** While a turn runs, a note added to it on the Mac shows up only in another read. */
const READ_AGAIN_MS = 5_000
const LAUNCH_AGAIN_MS = 30_000
const USAGE_AGAIN_MS = 60_000
const SENT_MOST = 128
/** The last steps of an agent the phone shows. */
const STEPS_MOST = 60

type Said = Omit<ChatItem, 'key'>

/**
 * Text as it may leave this Mac: with authorized local file links turned into opaque tokens,
 * without secrets or raw local paths, and bounded cleanly.
 */
export function remoteText(raw: unknown, files?: RemoteFiles): { text: string; cut?: true; files?: readonly ChatFile[] } | null {
  const authorized = typeof raw === 'string' && files ? files.authorizeInText(raw) : { text: raw, files: [] as ChatFile[] }
  const clean = safeRemotePreviewText(authorized.text, Number.MAX_SAFE_INTEGER)
  if (!clean) return null
  const attached = authorized.files.length ? { files: authorized.files } : {}
  const bytes = Buffer.from(clean)
  if (bytes.length <= TEXT_MOST) return { text: clean, ...attached }
  let end = TEXT_MOST
  while ((bytes[end]! & 0xc0) === 0x80) end--
  return { text: bytes.toString('utf8', 0, end), cut: true, ...attached }
}

/** One line for a row or a title. Cut with "…" when it is long, and never replaced by another name. */
export const remoteLine = (raw: unknown, fallback: string, most = 80): string => safeRemoteActivity(raw, most) ?? fallback

/** A time as Hobkin writes it, in milliseconds. */
export const moment = (at: unknown): number | undefined => {
  const ms = typeof at === 'number' ? at : typeof at === 'string' ? Date.parse(at) : Number.NaN
  return Number.isFinite(ms) && ms > 0 ? Math.round(ms) : undefined
}

const isRow = (row: unknown): row is Record<string, unknown> & { id: string } =>
  typeof row === 'object' && row !== null && typeof (row as { id?: unknown }).id === 'string' && visibleMetadata(row)

/** The messages the phone sent, by the item each one became, so the phone knows its own when it comes back. */
class PhoneMessages {
  #waiting: { agent: string; id: string; text: string; at: number }[] = []
  readonly #became = new Map<string, string>()

  sending(agent: string, id: string, text: string, at: number): void {
    this.#waiting.push({ agent, id: id.toLowerCase(), text: text.trim(), at })
    if (this.#waiting.length > SENT_MOST) this.#waiting.shift()
  }
  failed(id: string): void {
    this.#waiting = this.#waiting.filter((row) => row.id !== id.toLowerCase())
  }
  of(agent: string, item: string, raw: string, at: number | undefined, images: number | undefined, noteId?: string): string | undefined {
    const place = `${agent}/${item}`
    const known = this.#became.get(place)
    if (known) return known
    // Prefer exact noteId match when available (mid-turn phone sends to working agents).
    const wantedNote = noteId?.toLowerCase()
    const index = wantedNote
      ? this.#waiting.findIndex((row) => row.agent === agent && row.id === wantedNote)
      : this.#waiting.findIndex((row) => row.agent === agent && (row.text ? row.text === raw.trim() : !!images) && (at === undefined || at >= row.at - 2_000))
    if (index < 0) return undefined
    const { id } = this.#waiting.splice(index, 1)[0]!
    this.#became.set(place, id)
    if (this.#became.size > SENT_MOST) this.#became.delete(this.#became.keys().next().value!)
    return id
  }
}

interface KeptChat {
  version?: string
  content?: ListContent
  /** Highest turn number present in `content`, so live replies never appear before their turn's prompt. */
  loadedTurns: number
  /** Latest note timestamp on the current working turn, for causal live-reply ordering. */
  currentTurnNotes: readonly { id: string; at: number }[]
  isLoading: boolean
  /** Each item with the words it was made of, so the same words are cleaned once. */
  made: Map<string, { raw: string; item: ChatItem | null }>
}

/** What each list the phone can follow holds: conversations, reports and the choices for a new agent. */
export class RemoteContents {
  readonly sent = new PhoneMessages()
  readonly files: RemoteFiles
  readonly #options: ContentsOptions
  readonly #now: () => number
  #main: KeptChat['made'] = new Map()
  readonly #chats = new Map<string, KeptChat>()
  #heads = new Map<string, { said: string; head: ReportHead }>()
  #whole: { said: string; content: ListContent } | null = null
  #launch: { at: number; content: ListContent } | null = null
  #launchLoads = false
  #usage: { at: number; content: ListContent } | null = null
  #usageLoads = false
  /** What was made of each earlier conversation, for as long as it is kept. */
  readonly #past = new WeakMap<HistoryConversation, ListContent>()

  constructor(options: ContentsOptions) {
    this.#options = options
    this.#now = options.now ?? Date.now
    this.files = options.files ?? new RemoteFiles()
  }

  /** Undefined while it is still being read. Only what Hobkin lists is ever looked up: an id is compared and never used as a path. */
  read(list: string): ListContent | undefined {
    const name = listNamed(list)
    if (!name || name.kind === 'conferences' || name.kind === 'conference') return GONE
    const snapshot = this.#options.snapshot()
    if (!('id' in name)) {
      if (name.kind === 'launch') return this.#launchNow()
      if (name.kind === 'usage') return this.#usageNow()
      if (name.kind === 'actions') return snapshot ? this.#actions(snapshot) : undefined
      if (name.kind === 'routines') return snapshot ? this.#routines(snapshot) : undefined
      if (name.kind === 'history') return snapshot ? this.#history(snapshot) : undefined
      return snapshot ? this.#reports(snapshot) : undefined
    }
    if (!snapshot) return undefined
    if (name.kind === 'report') return this.#report(snapshot, name.id)
    if (name.kind === 'activity') return this.#activity(snapshot, name.id)
    if (name.id === 'main') return this.#mainChat(snapshot)
    if (isPastId(name.id)) return this.#pastChat(name.id)
    const hobkin = snapshot.hobkins?.find((row) => isRow(row) && row.id === name.id) as HobkinSummary | undefined
    if (hobkin) return this.#hobkinChat(hobkin)
    this.#chats.delete(name.id)
    const run = snapshot.runs?.find((row) => isRow(row) && row.id === name.id)
    return run ? { items: this.#live(name.id, 'now') ?? [], start: true } : GONE
  }

  /** Reads this conversation again the next time it is looked at. */
  touch(agent: string): void {
    const kept = this.#chats.get(agent)
    if (kept) kept.version = undefined
    this.#options.changed()
  }

  /** The reports the phone may name, of the ones it named or of all. */
  listed(ids: readonly string[] | 'all'): string[] {
    const known = (this.#options.snapshot()?.reports ?? []).filter(isRow).map(({ id }) => id)
    if (ids === 'all') return known
    const named = new Set(ids)
    return known.filter((id) => named.has(id))
  }

  /** Looks up an answerable, non-private Action Item by its remote id. */
  actionTarget(id: string): { by: 'decision' | 'learning' | 'action'; answerId: string } | null {
    const snapshot = this.#options.snapshot()
    if (!snapshot) return null
    const found = actionItemsIn(snapshot).find((item) => item.id === id)
    return found?.answerBy && found.answerId ? { by: found.answerBy, answerId: found.answerId } : null
  }

  /** True when `id` names a visible, non-private routine in the current snapshot. */
  hasRoutine(id: string): boolean {
    const snapshot = this.#options.snapshot()
    if (!snapshot) return false
    return routineItemsIn(snapshot).some((item) => item.id === id)
  }

  #actions(snapshot: PhoneSnapshot): ListContent {
    return { items: actionItemsIn(snapshot).map((item) => keyed(item)), start: true }
  }

  #routines(snapshot: PhoneSnapshot): ListContent {
    return { items: routineItemsIn(snapshot).map((item) => keyed(item)), start: true }
  }

  #activity(snapshot: PhoneSnapshot, agentId: string): ListContent {
    let runKey: string | 'main' | null = null
    if (agentId === 'main') {
      runKey = 'main'
    } else {
      const hobkin = snapshot.hobkins?.find((row) => isRow(row) && row.id === agentId) as HobkinSummary | undefined
      if (hobkin) {
        runKey = hobkin.run ?? null
      } else {
        const run = snapshot.runs?.find((row) => isRow(row) && row.id === agentId)
        if (!run) return this.#subagentSteps(snapshot, agentId)
        runKey = agentId
      }
    }
    return stepsNow(runKey ? this.#options.activity(runKey) : [])
  }

  /** What a sub-agent was asked, its steps, and what it reported. Only one of an agent the phone sees is there. */
  #subagentSteps(snapshot: PhoneSnapshot, id: string): ListContent {
    const subagents = new Subagents(snapshot)
    const one =
      subagents.find('main', MAIN_ACTIVITY, id) ??
      firstOf(snapshot.hobkins, (row) => subagents.find(row.id, typeof row.run === 'string' ? row.run : null, id)) ??
      firstOf(snapshot.runs, (row) => subagents.find(row.id, row.id, id))
    if (!one) return GONE
    const asked: ActivityEntry[] = one.task ? [{ id: 'asked', kind: 'notice', text: one.task, ...(one.startedAt ? { at: one.startedAt } : {}) }] : []
    const reported: ActivityEntry[] = one.summary && !isOut(one) ? [{ id: 'reported', kind: 'assistant', state: 'completed', text: one.summary }] : []
    return stepsNow([...asked, ...(one.steps ?? []).slice(-STEPS_MOST), ...reported], STEPS_MOST + 2)
  }

  // Conversations

  #mainChat(snapshot: PhoneSnapshot): ListContent {
    const rows = (snapshot.messages ?? []) as readonly (ChatMessage & { cleared?: unknown; dismissed?: unknown })[]
    const made: KeptChat['made'] = new Map()
    const items = rows.flatMap((row): ChatItem[] => {
      if (!row || typeof row.id !== 'string' || row.cleared || row.dismissed || (row.role !== 'user' && row.role !== 'assistant' && row.role !== 'notice')) return []
      const more = { at: moment(row.at), images: row.images, about: row.about ? remoteLine(row.about, 'A report', 200) : undefined }
      const item = this.#item(this.#main, 'main', row.id, row.role, row.content, more)
      made.set(row.id, this.#main.get(row.id)!)
      return item ? [item] : []
    })
    this.#main = made
    const answer = rows.findLast((row) => row?.role === 'assistant' && row.content)
    const { was, lines } = this.#beingSaid(snapshot, moment(answer?.at) ?? 0)
    const place = items.findLastIndex(({ id }) => id === answer?.id)
    if (was && place >= 0) items[place] = { ...items[place]!, was }
    // Something else may have come since it began to say this, such as a note about a report.
    for (const line of lines) items.splice(items.findLastIndex(({ at }) => (at ?? 0) <= line.at!) + 1, 0, line)
    const thread = this.#options.mainThread()
    return {
      items,
      start: rows.length < MAIN_KEPT,
      ...(thread ? { thread: createHash('sha256').update(thread).digest('hex').slice(0, 12) } : {}),
    }
  }

  /**
   * What Companion says and its chat does not have yet, as far as a paragraph is finished, and the line that the chat's last answer
   * was while it was written. The main chat's steps go on from turn to turn, and the chat has each message as soon as it is
   * finished, often long before the turn is. A message there has the time when it began, so the first words since then are its own,
   * and only those after them are new.
   */
  #beingSaid(snapshot: PhoneSnapshot, answered: number): { was?: string; lines: ChatItem[] } {
    const began = snapshot.pulses?.[MAIN_PULSE]?.startedAt ?? 0
    const messages = new Map<string, ActivityEntry[]>()
    for (const entry of this.#options.activity('main')) {
      // What Hobkin itself puts in the chat has no state.
      if (entry.kind !== 'assistant' || !entry.state || !entry.text || !entry.at || entry.at < answered) continue
      const message = entry.id.slice(0, entry.id.lastIndexOf(':')), parts = messages.get(message)
      if (parts) parts.push(entry)
      else messages.set(message, [entry])
    }
    const said = [...messages.values()].map((parts) => ({ id: `live:${parts[0]!.at}`, at: parts[0]!.at!, parts }))
    const own = said.find(({ at }) => answered >= began || at < began)
    const isNew = snapshot.busy && began ? said.filter((one) => one !== own && one.at >= began) : []
    return {
      was: own?.id,
      lines: isNew.flatMap(({ id, at, parts }) => {
        const text = parts.map((part) => part.text).join('\n')
        const words = remoteText(parts.at(-1)!.state === 'running' ? text.slice(0, Math.max(0, text.lastIndexOf('\n\n'))) : text, this.files)
        return words ? [keyed({ id, role: 'assistant' as const, ...words, at, live: true as const })] : []
      }),
    }
  }

  /** Read again when the main conversation is another or its turn ended, or when something of an agent changed. */
  #history(snapshot: PhoneSnapshot): ListContent | undefined {
    const { history, mainThread } = this.#options
    if (!history) return GONE
    const agents = (snapshot.hobkins ?? []).filter(isRow).map((row) => [row.id, row.title, row.turns, row.state, (row.last as HobkinSummary['last'])?.at])
    return history.list(JSON.stringify([mainThread(), snapshot.busy === true, agents]))
  }

  /** An earlier conversation of Companion's, to read. It never changes. */
  #pastChat(id: string): ListContent | undefined {
    const past = this.#options.history ? this.#options.history.past(id) : null
    if (!past) return past === null ? GONE : undefined
    const known = this.#past.get(past)
    if (known) return known
    const made: KeptChat['made'] = new Map()
    const items = past.messages.flatMap(({ id: entry, role, text, at, images, about }, index): ChatItem[] => {
      if (role === 'bashExecution') return []
      const item = this.#item(made, id, entry ?? `m${index}`, role, text, { at: moment(at), images, about: about ? remoteLine(about, 'A report', 200) : undefined })
      return item ? [item] : []
    })
    const content: ListContent = { items, start: past.earlier === 0 }
    this.#past.set(past, content)
    return content
  }

  #hobkinChat(row: HobkinSummary): ListContent | undefined {
    let kept = this.#chats.get(row.id)
    if (!kept) this.#chats.set(row.id, (kept = { loadedTurns: 0, currentTurnNotes: [], isLoading: false, made: new Map() }))
    const isWorking = row.state === 'working'
    const version = JSON.stringify([row.turns, row.state, row.run, row.last?.at ?? null, isWorking ? Math.floor(this.#now() / READ_AGAIN_MS) : 0])
    if (kept.version !== version && !kept.isLoading) this.#load(row.id, kept, version, isWorking ? row.turns : 0)
    const { content } = kept
    if (!content || !isWorking || !row.run) return content
    // Never emit a live reply before its prompting turn (`t${row.turns}:asked`) has loaded.
    if (kept.loadedTurns < row.turns) return content
    const replyId = `t${row.turns}:reply`
    if (content.items.some(({ id }) => id === replyId)) return content
    return this.#withLive(content, row.run, row.turns, kept.currentTurnNotes)
  }

  #load(id: string, kept: KeptChat, version: string, expectedWorkingTurn: number): void {
    kept.isLoading = true
    let settled = true
    void this.#options
      .readHobkin(id)
      .then(({ turns }) => {
        const sorted = [...turns].sort((left, right) => left.n - right.n)
        const before = kept.made
        const items = sorted.flatMap((turn) => this.#turn(id, before, turn))
        const isNow = new Set(items.map((item) => item.id))
        kept.made = new Map([...before].filter(([item]) => isNow.has(item)))
        kept.content = { items, start: true }
        const maxTurn = sorted.at(-1)?.n ?? 0
        kept.loadedTurns = maxTurn
        const lastTurn = sorted.at(-1)
        kept.currentTurnNotes = lastTurn && lastTurn.status === 'running'
          ? (lastTurn.notes ?? []).map((note) => ({
            id: `t${lastTurn.n}:${note.noteId}`,
            at: notePlace(note),
          })).sort((a, b) => a.at - b.at)
          : []
        // If a brand-new working turn has not landed in state.runs yet, retry immediately on the next tick.
        if (expectedWorkingTurn > 0 && maxTurn < expectedWorkingTurn) settled = false
      })
      // It keeps what it had. Whether the Hobkin is still there is for Hobkin's own list to say.
      .catch(() => void (kept.content ??= { items: [], start: true }))
      .finally(() => {
        kept.isLoading = false
        kept.version = settled ? version : undefined
        this.#options.changed()
      })
  }

  #turn(agent: string, made: KeptChat['made'], turn: HobkinTurn): ChatItem[] {
    const id = `t${turn.n}`
    const ended = moment(turn.endedAt)
    const sender = turn.from?.kind === 'main' ? 'Companion' : turn.from?.kind === 'hobkin' ? remoteLine(turn.from.title, 'Another agent') : undefined
    const between = [
      ...(turn.earlierReplies ?? []).map((reply, index) => ({
        at: reply.at,
        rank: 0,
        order: index,
        item: this.#item(made, agent, `${id}:early:${index}`, 'assistant', reply.text, { at: moment(reply.at) }),
      })),
      ...(turn.notes ?? []).map((note, index) => ({
        at: notePlace(note),
        rank: 1,
        order: index,
        item: this.#item(made, agent, `${id}:${note.noteId}`, 'user', note.text, { at: moment(notePlace(note)), images: note.images }, note.noteId),
      })),
    ].sort((left, right) => left.at - right.at || left.rank - right.rank || left.order - right.order)
    return [
      this.#item(made, agent, `${id}:asked`, turn.from?.kind === 'dream' ? 'notice' : sender ? 'agent' : 'user', turn.asked, { at: moment(turn.askedAt), images: turn.images, from: sender }),
      ...between.map(({ item }) => item),
      this.#item(made, agent, `${id}:reply`, 'assistant', turn.reply, { at: ended }),
      this.#item(made, agent, `${id}:error`, 'notice', turn.error, { at: ended, tone: 'error' }),
    ].filter((item): item is ChatItem => item !== null)
  }

  #item(made: KeptChat['made'], agent: string, id: string, role: Said['role'], raw: unknown, more: Partial<Said>, noteId?: string): ChatItem | null {
    const words = typeof raw === 'string' ? raw : ''
    const known = made.get(id)
    if (known?.raw === words) return known.item
    const said = role === 'user' ? senderIn(words) : null
    const brought = role === 'user' && !said ? this.#brought(words) : null
    // User-authored messages (including spoofed `<hobkin-message>` blocks) may only attach files the phone
    // itself uploaded (#brought), never mint new host file capabilities from arbitrary paths in the message.
    const text = remoteText(brought?.words ?? said?.text ?? words, role !== 'user' ? this.files : undefined)
    const files = [...(brought?.files ?? []), ...(text?.files ?? [])]
    const own = role === 'user' && !said ? this.sent.of(agent, id, words, more.at, more.images, noteId) : undefined
    const content: Said = { id, role: said?.role ?? role, text: text?.text ?? '' }
    for (const [name, value] of Object.entries({ ...more, from: said?.from ?? more.from, sent: own, cut: text?.cut, files: files.length ? files : undefined })) if (value) Object.assign(content, { [name]: value })
    const item = text || content.images || content.files ? keyed(content) : null
    made.set(id, { raw: words, item })
    return item
  }

  /** The user's words and the files from the phone that came with them. One that is gone by now leaves its name. */
  #brought(text: string): { words: string; files: ChatFile[] } | null {
    const message = filesInMessage(text)
    if (!message) return null
    const found = message.files.map(({ name, path }) => ({ name, file: this.files.brought(path) }))
    const gone = found.filter(({ file }) => !file).map(({ name }) => name)
    return { words: [message.words, gone.join('\n')].filter(Boolean).join('\n\n'), files: found.flatMap(({ file }) => file ?? []) }
  }

  /**
   * Interleaves live assistant activity for a working turn with any mid-turn notes in causal order:
   * completed replies emitted before a queued/steered note stay before that note, while the active
   * response after the last note takes `t${turn}:reply`.
   */
  #withLive(content: ListContent, run: string, turn: number, notes: readonly { id: string; at: number }[]): ListContent {
    if (!notes.length) {
      const live = this.#live(run, `t${turn}:reply`)
      return live ? { ...content, items: [...content.items, ...live] } : content
    }
    const entries = this.#options.activity(run).filter((entry) => entry.kind === 'assistant' && Boolean(entry.text))
    if (!entries.length) return content
    const items = [...content.items]
    const lastNoteAt = notes.at(-1)!.at
    // Insert any completed assistant text that finished strictly before a mid-turn note right before that note.
    let earlyIndex = 0
    for (const entry of entries) {
      if (entry.state === 'running' || entry.at === undefined || entry.at >= lastNoteAt) continue
      const targetNote = notes.find((note) => entry.at! < note.at)
      if (!targetNote) continue
      const said = remoteText(entry.text, this.files)
      if (!said) continue
      const notePos = items.findIndex(({ id }) => id === targetNote.id)
      if (notePos < 0) continue
      const item = keyed({ id: `t${turn}:live-early:${earlyIndex++}`, role: 'assistant' as const, ...said, at: moment(entry.at) })
      items.splice(notePos, 0, item)
    }
    // Only show the trailing reply after the last note if it is still running or started at/after the last note.
    for (const entry of [...entries].reverse()) {
      if (entry.state !== 'running' && entry.at !== undefined && entry.at < lastNoteAt) continue
      const said = remoteText(entry.state === 'running' ? entry.text!.slice(0, Math.max(0, entry.text!.lastIndexOf('\n\n'))) : entry.text, this.files)
      if (said) {
        items.push(keyed({ id: `t${turn}:reply`, role: 'assistant' as const, ...said, live: true as const }))
        break
      }
    }
    return { ...content, items }
  }

  /** What an agent has said in the turn still running, as far as a paragraph is finished. */
  #live(run: string, id: string): ChatItem[] | null {
    for (const entry of [...this.#options.activity(run)].reverse()) {
      if (entry.kind !== 'assistant' || !entry.text) continue
      const said = remoteText(entry.state === 'running' ? entry.text.slice(0, Math.max(0, entry.text.lastIndexOf('\n\n'))) : entry.text, this.files)
      if (said) return [keyed({ id, role: 'assistant' as const, ...said, live: true as const })]
    }
    return null
  }

  // Reports

  #reports(snapshot: PhoneSnapshot): ListContent {
    const heads = new Map<string, { said: string; head: ReportHead }>()
    for (const report of reportsIn(snapshot)) {
      const said = JSON.stringify([report.at, report.title, report.outcome, report.readState, report.category, report.scheduleId, report.short?.length, report.body.length])
      const known = this.#heads.get(report.id)
      heads.set(report.id, known?.said === said ? known : { said, head: keyed(headOf(report)) })
    }
    this.#heads = heads
    const items = [...heads.values()].map(({ head }) => head).sort((left, right) => left.at - right.at)
    const categories = [...new Map(items.map(({ category, label }) => [category, { id: category, label }])).values()].sort((left, right) => compareCategories(left.id, right.id))
    return { items, start: true, meta: { total: items.length, unread: items.filter(({ read }) => !read).length, categories } }
  }

  #report(snapshot: PhoneSnapshot, id: string): ListContent {
    const report = reportsIn(snapshot).find((row) => row.id === id)
    if (!report) return GONE
    const said = JSON.stringify([id, report.readState, report.at, report.short, report.body.length])
    if (this.#whole?.said === said) return this.#whole.content
    const { triage, markdown } = readerParts(report)
    const body = remoteText(markdown, this.files)
    const { headline, overflow, compact, outcomeNote } = readerHeadline(report, triage)
    const short = remoteText(shouldLeadWithShort(report), this.files)
    const more = remoteText(overflow, this.files)?.text
    const next = remoteText(triage?.next, this.files)?.text
    const combinedFiles = [...new Map([...(short?.files ?? []), ...(body?.files ?? [])].map((f) => [f.id, f])).values()]
    const item: Omit<ReportItem, 'key'> = {
      ...headOf(report), headline: remoteText(headline)?.text ?? remoteLine(report.title, 'Report', 200), body: body?.text ?? '',
      ...(compact ? { compact } : {}), ...(short?.text ? { short: short.text } : {}), ...(next ? { next } : {}), ...(more ? { more } : {}), ...(outcomeNote ? { note: outcomeNote } : {}),
      ...(combinedFiles.length ? { files: combinedFiles } : {}),
    }
    const content: ListContent = { items: [keyed(item)], start: true }
    this.#whole = { said, content }
    return content
  }

  // A new agent

  #launchNow(): ListContent | undefined {
    if (!this.#launchLoads && (!this.#launch || this.#now() - this.#launch.at > LAUNCH_AGAIN_MS)) {
      this.#launchLoads = true
      void this.#options
        .readLaunch()
        .then((item) => { this.#launch = { at: this.#now(), content: { items: [keyed(item)], start: true } } })
        .catch(() => { if (this.#launch) this.#launch.at = this.#now() })
        .finally(() => {
          this.#launchLoads = false
          if (this.#launch) this.#options.changed()
        })
    }
    return this.#launch?.content
  }

  // Logged subscription usage

  #usageNow(): ListContent | undefined {
    if (!this.#options.readUsage && !this.#options.lastUsage) return GONE
    if (!this.#usage && this.#options.lastUsage) {
      const cached = this.#options.lastUsage()
      if (cached) this.#usage = { at: 0, content: { items: [keyed(cached)], start: true } }
    }
    if (this.#options.readUsage && !this.#usageLoads && (!this.#usage || this.#now() - this.#usage.at > USAGE_AGAIN_MS)) {
      this.#usageLoads = true
      void this.#options
        .readUsage()
        .then((item) => { this.#usage = { at: this.#now(), content: { items: [keyed(item)], start: true } } })
        .catch(() => { if (this.#usage) this.#usage.at = this.#now() })
        .finally(() => {
          this.#usageLoads = false
          if (this.#usage) this.#options.changed()
        })
    }
    return this.#usage?.content
  }
}

/** Converts a `plan-usage.mjs` reading into a compact, secret-free `UsageItem` for iOS Settings. */
export function usageItemFromReading(reading: {
  at: string | null
  plans: readonly {
    id: string
    name: string
    at: string | null
    windows: readonly { id: string; leftPercent: number; resetAt: number | null; model?: string }[]
    problem: string | null
  }[]
  unmetered?: readonly { id: string; name: string; state: 'ok' | 'limited'; resetAt: number | null; at: string | null }[]
}): Omit<UsageItem, 'key'> {
  const at = moment(reading.at)
  const plans = reading.plans.map((plan) => {
    const week = plan.windows.find((w) => w.id === '7d')
    const windows = plan.windows
      .filter((w) => !w.model || !week || w.leftPercent < week.leftPercent)
      .map((w) => ({
        id: w.id,
        leftPercent: Math.max(0, Math.min(100, Math.round(w.leftPercent))),
        ...(w.resetAt && w.resetAt > 0 ? { resetAt: Math.round(w.resetAt) } : {}),
        ...(w.model ? { model: w.model } : {}),
      }))
    const planAt = moment(plan.at)
    return {
      id: plan.id,
      name: plan.id === 'gemini' ? 'Antigravity Gemini' : plan.name,
      ...(planAt ? { at: planAt } : {}),
      windows,
      ...(plan.problem ? { problem: plan.problem } : {}),
    }
  })
  const unmetered = (reading.unmetered ?? []).map((entry) => {
    const entryAt = moment(entry.at)
    return {
      id: entry.id,
      name: entry.name,
      state: entry.state,
      ...(entry.resetAt && entry.resetAt > 0 ? { resetAt: Math.round(entry.resetAt) } : {}),
      ...(entryAt ? { at: entryAt } : {}),
    }
  })
  return {
    id: 'usage',
    ...(at ? { at } : {}),
    plans,
    ...(unmetered.length ? { unmetered } : {}),
  }
}

/** Matches desktop `steps.ts`: a queued note lands where the turn admitted it (`receivedAt`), not above replies that finished first. */
const notePlace = (note: { at: number; queue?: string; receivedAt?: number }): number =>
  note.queue !== undefined && note.receivedAt !== undefined ? note.receivedAt : note.at

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const
const asObj = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null

function summarizeToolInput(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    const obj = asObj(parsed)
    if (obj) {
      for (const key of ['command', 'CommandLine', 'cmd', 'script', 'query', 'pattern', 'Query', 'url', 'Url', 'path', 'Path', 'file_path', 'TargetFile', 'AbsolutePath']) {
        const val = obj[key]
        if (typeof val === 'string' && val.trim()) return safeRemotePreviewText(val, 2_000) ?? undefined
      }
    }
  } catch {
    // Plain text input (e.g. already a command line)
  }
  return safeRemotePreviewText(raw, 2_000) ?? undefined
}

/** The first of the rows the phone may see that has it. */
function firstOf<Found>(rows: readonly unknown[] | undefined, find: (row: Record<string, unknown> & { id: string }) => Found | undefined): Found | undefined {
  for (const row of rows ?? []) {
    const found = isRow(row) ? find(row) : undefined
    if (found) return found
  }
  return undefined
}

function stepsNow(entries: readonly ActivityEntry[], most = STEPS_MOST): ListContent {
  const items = entries.slice(-most).flatMap((entry) => {
    const item = remoteActivityOf(entry)
    return item ? [keyed(item)] : []
  })
  return { items, start: true }
}

function remoteActivityOf(entry: ActivityEntry): Omit<RemoteActivityItem, 'key'> | null {
  if (!entry || typeof entry.id !== 'string' || !entry.id) return null
  const at = moment(entry.at)
  const state = entry.state === 'running' || entry.state === 'completed' || entry.state === 'failed' ? entry.state : undefined
  if (entry.kind === 'tool') {
    const name = remoteLine(entry.name, 'tool', 80)
    const input = summarizeToolInput(entry.input)
    const rawOut = typeof entry.output === 'string' && entry.output.length > 6_000
      ? `…\n${entry.output.slice(-6_000)}`
      : entry.output
    const output = safeRemotePreviewText(rawOut, 6_500) ?? undefined
    return {
      id: entry.id,
      kind: 'tool',
      ...(state ? { state } : {}),
      name,
      ...(input ? { input } : {}),
      ...(output ? { output } : {}),
      ...(at ? { at } : {}),
    }
  }
  const text = safeRemotePreviewText(entry.text, 6_000) ?? undefined
  if (!text && entry.kind === 'assistant' && state !== 'running') return null
  return {
    id: entry.id,
    kind: entry.kind === 'notice' ? 'notice' : 'assistant',
    ...(state ? { state } : {}),
    ...(text ? { text } : {}),
    ...(at ? { at } : {}),
  }
}

function actionItemsIn(snapshot: PhoneSnapshot): Omit<RemoteActionItem, 'key'>[] {
  const out: Omit<RemoteActionItem, 'key'>[] = []
  const seen = new Set<string>()
  // Match desktop `hostRows(snapshot).filter(isActionItem)`: only pending, unanswered decisions and multi-choice proposals.
  for (const raw of snapshot.decisions ?? []) {
    const row = asObj(raw)
    if (!row || !isRow(row) || row.private === true) continue
    if (row.answer !== undefined || row.answeredAt !== undefined || row.dismissed === true) continue
    const title = remoteLine(row.question ?? row.title, '', 200)
    if (!title || seen.has(row.id)) continue
    seen.add(row.id)
    const detail = safeRemotePreviewText(row.tldr, 2_000) ?? undefined
    const why = safeRemotePreviewText(row.why, 1_000) ?? undefined
    const from = remoteLine(row.from, 'hobkin', 80)
    const kind = typeof row.kind === 'string' && row.kind.trim() ? row.kind.trim() : 'question'
    const at = moment(row.at)
    const choices = Array.isArray(row.choices)
      ? row.choices
          .map(asObj)
          .filter((c): c is Record<string, unknown> => !!c && typeof c.value === 'string' && typeof c.label === 'string' && c.value.length > 0 && c.label.length > 0)
          .slice(0, 8)
          .map((c) => ({ value: c.value as string, label: remoteLine(c.label, c.value as string, 80) }))
      : []
    const links = Array.isArray(row.links)
      ? row.links
          .map(asObj)
          .filter((l): l is Record<string, unknown> => !!l && typeof l.label === 'string' && typeof l.url === 'string' && /^https?:\/\//i.test(l.url))
          .slice(0, 6)
          .map((l) => ({ label: remoteLine(l.label, l.url as string, 80), url: l.url as string }))
      : []
    const recommended = typeof row.recommended === 'string' && choices.some((c) => c.value === row.recommended) ? row.recommended : undefined
    out.push({
      id: row.id,
      title,
      ...(detail ? { detail } : {}),
      from,
      kind,
      ...(at ? { at } : {}),
      choices,
      ...(recommended ? { recommended } : {}),
      ...(why ? { why } : {}),
      ...(links.length ? { links } : {}),
      answerBy: 'decision',
      answerId: row.id,
    })
  }
  const waiting = asObj(snapshot.waiting)
  // Learning proposals (`waiting.proposals` with 6-hex id) and project proposals (`waiting.asks` with kind === 'proposal').
  if (Array.isArray(waiting?.proposals)) {
    for (const raw of waiting.proposals) {
      const entry = asObj(raw)
      if (!entry || !visibleMetadata(entry) || entry.private === true) continue
      if (typeof entry.id !== 'string' || !/^[0-9a-f]{6}$/.test(entry.id)) continue
      const title = remoteLine(entry.title ?? entry.question, '', 200)
      const id = `waiting:proposals:${entry.id}`
      if (!title || seen.has(id)) continue
      seen.add(id)
      const from = remoteLine(entry.from ?? entry.project ?? entry.slug, 'hobkin', 80)
      const detail = safeRemotePreviewText(entry.summary ?? entry.reason, 2_000) ?? undefined
      const at = moment(entry.at)
      out.push({
        id,
        title,
        ...(detail ? { detail } : {}),
        from,
        kind: 'work',
        ...(at ? { at } : {}),
        choices: [
          { value: 'yes', label: 'Yes, plan it' },
          { value: 'later', label: 'Remind me later' },
          { value: 'no', label: 'Don’t ask again' },
        ],
        answerBy: 'learning',
        answerId: entry.id,
      })
    }
  }
  if (Array.isArray(waiting?.asks)) {
    for (const raw of waiting.asks) {
      const entry = asObj(raw)
      if (!entry || !visibleMetadata(entry) || entry.private === true) continue
      if (entry.kind !== 'proposal' || typeof entry.slug !== 'string' || !entry.slug) continue
      const slug = entry.slug
      const id = `waiting:asks:${slug}`
      if (seen.has(id)) continue
      seen.add(id)
      const from = remoteLine(entry.from ?? entry.project ?? slug, slug, 80)
      const detail = safeRemotePreviewText(entry.summary ?? entry.reason, 2_000) ?? undefined
      const at = moment(entry.offeredAt ?? entry.at)
      out.push({
        id,
        title: `Add ${from} to Work mode?`,
        ...(detail ? { detail } : {}),
        from,
        kind: 'question',
        ...(at ? { at } : {}),
        choices: [
          { value: 'take', label: 'Add to Work mode' },
          { value: 'skip', label: 'Skip project' },
        ],
        answerBy: 'action',
        answerId: `project:${slug}:${typeof entry.offeredAt === 'string' ? entry.offeredAt : ''}`,
      })
    }
  }
  return out.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
}

function formatRoutineSchedule(row: Record<string, unknown>): string {
  const cadence = typeof row.cadence === 'string' ? row.cadence : 'daily'
  const win = asObj(row.window)
  const times = Array.isArray(row.at)
    ? row.at.filter((t): t is string => typeof t === 'string').join(', ')
    : typeof row.at === 'string'
      ? row.at
      : ''
  const timing = win && typeof win.start === 'string' && typeof win.end === 'string' && typeof win.everyMinutes === 'number'
    ? `Every ${win.everyMinutes}m (${win.start}–${win.end})`
    : times
  if (cadence === 'weekly') {
    const days = (Array.isArray(row.weekday) ? row.weekday : [row.weekday])
      .filter((d): d is number => typeof d === 'number' && d >= 0 && d <= 6)
    const dayLabel = days.length === 5 && [1, 2, 3, 4, 5].every((d) => days.includes(d))
      ? 'Weekdays'
      : days.map((d) => WEEKDAYS[d]).join(', ') || 'Weekly'
    return timing ? `${dayLabel} · ${timing}` : dayLabel
  }
  if (cadence === 'monthly' && typeof row.day === 'number') {
    return timing ? `Monthly day ${row.day} · ${timing}` : `Monthly day ${row.day}`
  }
  if (cadence === 'once' && typeof row.date === 'string') {
    return timing ? `${row.date} · ${timing}` : row.date
  }
  const head = cadence.charAt(0).toUpperCase() + cadence.slice(1)
  return timing ? `${head} · ${timing}` : head
}

function routineItemsIn(snapshot: PhoneSnapshot): Omit<RemoteRoutineItem, 'key'>[] {
  const runningSchedules = new Set<string>()
  for (const rawRun of snapshot.runs ?? []) {
    const run = asObj(rawRun)
    if (run && typeof run.scheduleId === 'string' && isBusy(typeof run.state === 'string' ? run.state : typeof run.status === 'string' ? run.status : undefined)) {
      runningSchedules.add(run.scheduleId)
    }
  }
  const latestReportBySchedule = new Map<string, string>()
  for (const report of reportsIn(snapshot)) {
    const sid = (report as unknown as { scheduleId?: unknown }).scheduleId
    if (typeof sid === 'string' && sid && !latestReportBySchedule.has(sid)) {
      latestReportBySchedule.set(sid, report.id)
    }
  }
  const out: Omit<RemoteRoutineItem, 'key'>[] = []
  const seen = new Set<string>()
  for (const raw of snapshot.schedules ?? []) {
    const row = asObj(raw)
    if (!row || !isRow(row) || seen.has(row.id)) continue
    if (row.kind === 'workflow' || typeof row.workflow === 'string') continue
    seen.add(row.id)
    const title = remoteLine(row.title ?? row.name, row.id, 120)
    const enabled = row.enabled !== false
    const cadence = typeof row.cadence === 'string' && row.cadence ? row.cadence : 'daily'
    const schedule = formatRoutineSchedule(row)
    const category = typeof row.category === 'string' && row.category.trim() ? categoryLabel(row.category.trim()) : undefined
    const lastRun = asObj(row.lastRun)
    const nextRun = asObj(row.nextRun)
    const lastAt = moment(lastRun?.at)
    const lastQuiet = typeof lastRun?.quiet === 'boolean' ? lastRun.quiet : undefined
    const nextAt = moment(nextRun?.at)
    const nextState = typeof nextRun?.state === 'string' && nextRun.state ? nextRun.state : undefined
    const nextReason = safeRemoteActivity(nextRun?.reason, 120) ?? undefined
    const latestReportId = latestReportBySchedule.get(row.id)
    out.push({
      id: row.id,
      title,
      enabled,
      cadence,
      schedule,
      ...(category ? { category } : {}),
      ...(runningSchedules.has(row.id) ? { running: true as const } : {}),
      ...(lastAt ? { lastAt } : {}),
      ...(lastQuiet !== undefined ? { lastQuiet } : {}),
      ...(nextAt ? { nextAt } : {}),
      ...(nextState ? { nextState } : {}),
      ...(nextReason ? { nextReason } : {}),
      ...(latestReportId ? { latestReportId } : {}),
    })
  }
  return out.sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.title.localeCompare(b.title))
}

const reportsIn = (snapshot: PhoneSnapshot): Report[] => (snapshot.reports ?? []).filter((row): row is Report => isRow(row) && isReport(row))

function headOf(report: Report): Omit<ReportHead, 'key'> {
  const category = categoryOf(report)
  return {
    id: report.id,
    title: remoteLine(report.title, 'Report', 200),
    at: moment(report.at) ?? 0,
    category,
    label: categoryLabel(category),
    source: remoteLine(sourceOf(report), 'Hobkin'),
    kind: kindOf(report),
    tone: toneOf(report, triageOf(report)),
    summary: safeRemoteActivity(summaryOf(report)) ?? '',
    read: countsAsRead(report),
  }
}

const MESSAGE_BLOCK = /^\s*<hobkin-message>\s*([\s\S]*?)\s*<\/hobkin-message>\s*$/

/** Who really said words that came in as the user's: another Hobkin, or a schedule. Null when it was the user. */
function senderIn(words: string): { role: 'agent' | 'notice'; from?: string; text: string } | null {
  if (!words.includes('<hobkin-')) return null
  const wake = scheduleWakeOf(words) ?? dreamWakeOf(words)
  if (wake) return { role: 'notice', text: wake.kind === 'dream' ? wake.title : `Woken by ${wake.title}` }
  try {
    const { from, title, text } = JSON.parse(MESSAGE_BLOCK.exec(words)?.[1] ?? '') as Record<string, unknown>
    return typeof text === 'string' ? { role: 'agent', from: from === 'main' ? 'Companion' : remoteLine(title, 'Another agent'), text } : null
  } catch {
    return null
  }
}

// The rows of the list of agents

const DOING: readonly (readonly [RegExp, string])[] = [
  [/bash|shell|exec|terminal|command/i, 'Running a command'],
  [/edit|write|patch|notebook/i, 'Editing a file'],
  [/browser|chrome|web|fetch|http/i, 'Looking at a page'],
  [/grep|glob|find|search|^ls$/i, 'Searching'],
  [/read|open|cat|view/i, 'Reading'],
  [/agent|task|spawn|team/i, 'Working with helpers'],
]

/** What a run does now, in a few words. */
export function doingNow(activity: readonly ActivityEntry[]): string {
  const now = activity.at(-1)
  if (now?.kind === 'assistant' && now.state === 'running') return 'Writing'
  if (now?.kind !== 'tool' || now.state !== 'running') return 'Thinking'
  return doingWith(now.name) ?? 'Using a tool'
}
const doingWith = (tool: string | undefined): string | undefined => DOING.find(([name]) => name.test(tool ?? ''))?.[1]

const isBusy = (state: string | undefined) => state === 'working' || state === 'running' || state === 'queued'

/**
 * The rows as the phone's list shows them: with when, what now, and whether the user has read it. The voice keeps the
 * plainer ones. Sub-agents come after all agents, so that an update that is full loses none of the agents.
 */
export function phoneRows(rows: readonly RemoteAgentRow[], snapshot: PhoneSnapshot | null, activity: ContentsOptions['activity']): RemoteAgentRow[] {
  if (!snapshot) return [...rows]
  const runs = new Map((snapshot.runs ?? []).filter(isRow).map((run) => [run.id, run as { startedAt?: unknown; title?: unknown }]))
  const hobkins = new Map((snapshot.hobkins ?? []).filter(isRow).map((row) => [row.id, row as unknown as HobkinSummary]))
  const subagents = new Subagents(snapshot), started = new Map<string, Subagent>()
  const helpersOf = (owner: string, run: string | null | undefined): { helpers?: number } => {
    const own = subagents.of(owner, run)
    for (const one of own) started.set(one.id, one)
    const helpers = own.filter(isOut).length
    return helpers ? { helpers } : {}
  }
  const about = (row: RemoteAgentRow): Partial<RemoteAgentRow> => {
    if (row.id === 'main') {
      const last = (snapshot.messages as readonly ChatMessage[] | undefined)?.findLast((message) => message && (message.role === 'user' || message.role === 'assistant'))
      const at = moment(last?.at)
      return {
        ...(at ? { at } : {}),
        ...(snapshot.busy ? { doing: doingNow(activity('main')), ...(last?.role === 'user' && at ? { since: at } : {}) } : {}),
        ...helpersOf('main', MAIN_ACTIVITY),
      }
    }
    const hobkin = hobkins.get(row.id), run = hobkin ? hobkin.run : row.kind === 'run' ? row.id : null
    if (!hobkin && !run) return {}
    const since = run ? moment(runs.get(run)?.startedAt) : undefined
    const at = Math.max(moment(hobkin?.last?.at) ?? 0, moment(hobkin?.createdAt) ?? 0, since ?? 0)
    return {
      title: remoteLine(hobkin?.title ?? runs.get(row.id)?.title, row.title),
      ...(at ? { at } : {}),
      ...(hobkin ? { unread: !!hobkin.last && hobkin.waiting?.seen === false } : {}),
      ...(run ? { doing: doingNow(activity(run)), ...(since ? { since } : {}) } : {}),
      ...helpersOf(row.id, run),
    }
  }
  /** Since when a sub-agent is out, and what it does when it has not said so itself. */
  const aboutSubagent = (row: RemoteAgentRow): Partial<RemoteAgentRow> => {
    const one = started.get(row.id)
    if (!one || !isOut(one)) return {}
    const since = moment(one.startedAt), doing = one.progress ? undefined : doingWith(one.phase)
    return { ...(since ? { since } : {}), ...(doing ? { doing } : {}) }
  }
  const rank = (row: RemoteAgentRow) => (row.id === 'main' ? 0 : isBusy(row.state) ? 1 : row.unread ? 2 : 3)
  const [parents, children] = [rows.filter(({ parent_id }) => !parent_id), rows.filter(({ parent_id }) => parent_id)]
  const agents = parents
    .map((row): RemoteAgentRow => ({ ...row, ...about(row) }))
    .sort((left, right) => rank(left) - rank(right) || (right.at ?? 0) - (left.at ?? 0))
  return [...agents, ...children.map((row): RemoteAgentRow => ({ ...row, ...aboutSubagent(row) }))]
}
