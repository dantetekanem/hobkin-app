import { createHash } from 'node:crypto'
import { dreamWakeOf, scheduleWakeOf } from '#shared/hobkins/wake.ts'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import type { HobkinConversation, HobkinSummary, HobkinTurn } from '#shared/protocol/hobkins.ts'
import type { ChatMessage } from '#shared/protocol/snapshot.ts'
import { categoryLabel, compareCategories } from '#shared/reports/categories.ts'
import { categoryOf, countsAsRead, isReport, kindOf, readerParts, sourceOf, summaryOf, toneOf, triageOf, type Report } from '#shared/reports/report.ts'
import { readerHeadline, shouldLeadWithShort } from '#shared/reports/reader.ts'
import { listNamed, type ChatItem, type LaunchItem, type ReportHead, type ReportItem } from '#shared/remote/messaging.ts'
import { GONE, keyed, type ListContent } from './lists.ts'
import { safeRemoteActivity, safeRemotePreviewText, visibleMetadata, type RemoteAgentRow } from './principal.ts'

/** What of hobkin's snapshot the lists are made from. */
export interface PhoneSnapshot {
  readonly busy?: boolean
  readonly messages?: readonly unknown[]
  readonly hobkins?: readonly unknown[]
  readonly runs?: readonly unknown[]
  readonly reports?: readonly unknown[]
  readonly teamsAgents?: Readonly<Record<string, readonly { state?: string }[]>>
}

export interface ContentsOptions {
  /** hobkin's snapshot now. Null until there is one. */
  snapshot: () => PhoneSnapshot | null
  /** Names the main chat's conversation: another one after it was reset. */
  mainThread: () => string | undefined
  /** The steps of a run that works now, or of the main chat's turn. */
  activity: (run: string | 'main') => readonly ActivityEntry[]
  readHobkin: (id: string) => Promise<HobkinConversation>
  readLaunch: () => Promise<Omit<LaunchItem, 'key'>>
  /** Something that was still being read is there now. */
  changed: () => void
  now?: () => number
}

/** The most of one message or report that goes to the phone, in UTF-8 bytes. */
const TEXT_MOST = 128 * 1024
/** The main chat keeps this many messages, so there may be older ones once it is full. */
const MAIN_KEPT = 100
/** While a turn runs, a note added to it on the Mac shows up only in another read. */
const READ_AGAIN_MS = 5_000
const LAUNCH_AGAIN_MS = 30_000
const SENT_MOST = 128

type Said = Omit<ChatItem, 'key'>

/**
 * Text as it may leave this Mac: without secrets and local paths, and not without end. Null when nothing is left. It is
 * cleaned whole and cut after that, since half a secret no longer looks like one.
 */
export function remoteText(raw: unknown): { text: string; cut?: true } | null {
  const clean = safeRemotePreviewText(raw, Number.MAX_SAFE_INTEGER)
  if (!clean) return null
  const bytes = Buffer.from(clean)
  if (bytes.length <= TEXT_MOST) return { text: clean }
  let end = TEXT_MOST
  while ((bytes[end]! & 0xc0) === 0x80) end--
  return { text: bytes.toString('utf8', 0, end), cut: true }
}

/** One line for a row or a title. Cut with "…" when it is long, and never replaced by another name. */
export const remoteLine = (raw: unknown, fallback: string, most = 80): string => safeRemoteActivity(raw, most) ?? fallback

const moment = (at: unknown): number | undefined => {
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
  of(agent: string, item: string, raw: string, at: number | undefined, images: number | undefined): string | undefined {
    const place = `${agent}/${item}`
    const known = this.#became.get(place)
    if (known) return known
    // Words are compared as they were typed. A message of pictures alone gets hobkin's own words.
    const index = this.#waiting.findIndex((row) => row.agent === agent && (row.text ? row.text === raw.trim() : !!images) && (at === undefined || at >= row.at - 2_000))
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
  isLoading: boolean
  /** Each item with the words it was made of, so the same words are cleaned once. */
  made: Map<string, { raw: string; item: ChatItem | null }>
}

/** What each list the phone can follow holds: conversations, reports and the choices for a new agent. */
export class RemoteContents {
  readonly sent = new PhoneMessages()
  readonly #options: ContentsOptions
  readonly #now: () => number
  #main: KeptChat['made'] = new Map()
  readonly #chats = new Map<string, KeptChat>()
  #heads = new Map<string, { said: string; head: ReportHead }>()
  #whole: { said: string; content: ListContent } | null = null
  #launch: { at: number; content: ListContent } | null = null
  #launchLoads = false

  constructor(options: ContentsOptions) {
    this.#options = options
    this.#now = options.now ?? Date.now
  }

  /** Undefined while it is still being read. Only what hobkin lists is ever looked up: an id is compared and never used as a path. */
  read(list: string): ListContent | undefined {
    const name = listNamed(list)
    if (!name) return GONE
    const snapshot = this.#options.snapshot()
    if (!('id' in name)) return name.kind === 'launch' ? this.#launchNow() : snapshot ? this.#reports(snapshot) : undefined
    if (!snapshot) return undefined
    if (name.kind === 'report') return this.#report(snapshot, name.id)
    if (name.id === 'main') return this.#mainChat(snapshot)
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
    const thread = this.#options.mainThread()
    const live = snapshot.busy ? this.#live('main', 'live') : null
    return {
      items: live ? [...items, ...live] : items,
      start: rows.length < MAIN_KEPT,
      ...(thread ? { thread: createHash('sha256').update(thread).digest('hex').slice(0, 12) } : {}),
    }
  }

  #hobkinChat(row: HobkinSummary): ListContent | undefined {
    let kept = this.#chats.get(row.id)
    if (!kept) this.#chats.set(row.id, (kept = { isLoading: false, made: new Map() }))
    const isWorking = row.state === 'working'
    const version = JSON.stringify([row.turns, row.state, row.run, row.last?.at ?? null, isWorking ? Math.floor(this.#now() / READ_AGAIN_MS) : 0])
    if (kept.version !== version && !kept.isLoading) this.#load(row.id, kept, version)
    const { content } = kept
    if (!content || !isWorking || !row.run) return content
    const live = this.#live(row.run, `t${row.turns}:reply`)
    return live && !content.items.some(({ id }) => id === live[0]!.id) ? { ...content, items: [...content.items, ...live] } : content
  }

  #load(id: string, kept: KeptChat, version: string): void {
    kept.isLoading = true
    void this.#options
      .readHobkin(id)
      .then(({ turns }) => {
        const before = kept.made
        const items = [...turns].sort((left, right) => left.n - right.n).flatMap((turn) => this.#turn(id, before, turn))
        const isNow = new Set(items.map((item) => item.id))
        kept.made = new Map([...before].filter(([item]) => isNow.has(item)))
        kept.content = { items, start: true }
      })
      // It keeps what it had. Whether the hobkin is still there is for hobkin's own list to say.
      .catch(() => void (kept.content ??= { items: [], start: true }))
      .finally(() => {
        kept.isLoading = false
        kept.version = version
        this.#options.changed()
      })
  }

  #turn(agent: string, made: KeptChat['made'], turn: HobkinTurn): ChatItem[] {
    const id = `t${turn.n}`
    const ended = moment(turn.endedAt)
    const sender = turn.from?.kind === 'main' ? 'Companion' : turn.from?.kind === 'hobkin' ? remoteLine(turn.from.title, 'Another agent') : undefined
    const between = [
      ...(turn.notes ?? []).map((note) => ({ at: note.at, item: this.#item(made, agent, `${id}:${note.noteId}`, 'user', note.text, { at: moment(note.at), images: note.images }) })),
      ...(turn.earlierReplies ?? []).map((reply, index) => ({ at: reply.at, item: this.#item(made, agent, `${id}:early:${index}`, 'assistant', reply.text, { at: moment(reply.at) }) })),
    ].sort((left, right) => left.at - right.at)
    return [
      this.#item(made, agent, `${id}:asked`, turn.from?.kind === 'dream' ? 'notice' : sender ? 'agent' : 'user', turn.asked, { at: moment(turn.askedAt), images: turn.images, from: sender }),
      ...between.map(({ item }) => item),
      this.#item(made, agent, `${id}:reply`, 'assistant', turn.reply, { at: ended }),
      this.#item(made, agent, `${id}:error`, 'notice', turn.error, { at: ended, tone: 'error' }),
    ].filter((item): item is ChatItem => item !== null)
  }

  #item(made: KeptChat['made'], agent: string, id: string, role: Said['role'], raw: unknown, more: Partial<Said>): ChatItem | null {
    const words = typeof raw === 'string' ? raw : ''
    const known = made.get(id)
    if (known?.raw === words) return known.item
    const said = role === 'user' ? senderIn(words) : null
    const text = remoteText(said?.text ?? words)
    const own = role === 'user' && !said ? this.sent.of(agent, id, words, more.at, more.images) : undefined
    const content: Said = { id, role: said?.role ?? role, text: text?.text ?? '' }
    for (const [name, value] of Object.entries({ ...more, from: said?.from ?? more.from, sent: own, cut: text?.cut })) if (value) Object.assign(content, { [name]: value })
    const item = text || content.images ? keyed(content) : null
    made.set(id, { raw: words, item })
    return item
  }

  /** What an agent has said in the turn still running, as far as a paragraph is finished. */
  #live(run: string, id: string): ChatItem[] | null {
    for (const entry of [...this.#options.activity(run)].reverse()) {
      if (entry.kind !== 'assistant' || !entry.text) continue
      const said = remoteText(entry.state === 'running' ? entry.text.slice(0, Math.max(0, entry.text.lastIndexOf('\n\n'))) : entry.text)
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
    const body = remoteText(markdown)
    const { headline, overflow, compact, outcomeNote } = readerHeadline(report, triage)
    const short = remoteText(shouldLeadWithShort(report))?.text
    const more = remoteText(overflow)?.text
    const next = remoteText(triage?.next)?.text
    const item: Omit<ReportItem, 'key'> = {
      ...headOf(report), headline: remoteText(headline)?.text ?? remoteLine(report.title, 'Report', 200), body: body?.text ?? '',
      ...(compact ? { compact } : {}), ...(short ? { short } : {}), ...(next ? { next } : {}), ...(more ? { more } : {}), ...(outcomeNote ? { note: outcomeNote } : {}),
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
    source: remoteLine(sourceOf(report), 'hobkin'),
    kind: kindOf(report),
    tone: toneOf(report, triageOf(report)),
    summary: safeRemoteActivity(summaryOf(report)) ?? '',
    read: countsAsRead(report),
  }
}

const MESSAGE_BLOCK = /^\s*<hobkin-message>\s*([\s\S]*?)\s*<\/hobkin-message>\s*$/

/** Who really said words that came in as the user's: another hobkin, or a schedule. Null when it was the user. */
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
  return DOING.find(([name]) => name.test(now.name ?? ''))?.[1] ?? 'Using a tool'
}

const isBusy = (state: string | undefined) => state === 'working' || state === 'running' || state === 'queued'

/** The rows as the phone's list shows them: with when, what now, and whether the user has read it. The voice keeps the plainer ones. */
export function phoneRows(rows: readonly RemoteAgentRow[], snapshot: PhoneSnapshot | null, activity: ContentsOptions['activity']): RemoteAgentRow[] {
  if (!snapshot) return [...rows]
  const runs = new Map((snapshot.runs ?? []).filter(isRow).map((run) => [run.id, run as { startedAt?: unknown; title?: unknown }]))
  const hobkins = new Map((snapshot.hobkins ?? []).filter(isRow).map((row) => [row.id, row as unknown as HobkinSummary]))
  const about = (row: RemoteAgentRow): Partial<RemoteAgentRow> => {
    if (row.id === 'main') {
      const last = (snapshot.messages as readonly ChatMessage[] | undefined)?.findLast((message) => message && (message.role === 'user' || message.role === 'assistant'))
      const at = moment(last?.at)
      return { ...(at ? { at } : {}), ...(snapshot.busy ? { doing: doingNow(activity('main')), ...(last?.role === 'user' && at ? { since: at } : {}) } : {}) }
    }
    const hobkin = hobkins.get(row.id), run = hobkin ? hobkin.run : row.kind === 'run' ? row.id : null
    if (!hobkin && !run) return {}
    const since = run ? moment(runs.get(run)?.startedAt) : undefined
    const at = Math.max(moment(hobkin?.last?.at) ?? 0, moment(hobkin?.createdAt) ?? 0, since ?? 0)
    const helpers = run ? (snapshot.teamsAgents?.[run] ?? []).filter(({ state }) => isBusy(state)).length : 0
    return {
      title: remoteLine(hobkin?.title ?? runs.get(row.id)?.title, row.title),
      ...(at ? { at } : {}),
      ...(hobkin ? { unread: !!hobkin.last && hobkin.waiting?.seen === false } : {}),
      ...(run ? { doing: doingNow(activity(run)), ...(since ? { since } : {}) } : {}),
      ...(helpers ? { helpers } : {}),
    }
  }
  const rank = (row: RemoteAgentRow) => (row.id === 'main' ? 0 : isBusy(row.state) ? 1 : row.unread ? 2 : 3)
  const [parents, children] = [rows.filter(({ parent_id }) => !parent_id), rows.filter(({ parent_id }) => parent_id)]
  return parents
    .map((row): RemoteAgentRow => ({ ...row, ...about(row) }))
    .sort((left, right) => rank(left) - rank(right) || (right.at ?? 0) - (left.at ?? 0))
    .flatMap((row) => [row, ...children.filter(({ parent_id }) => parent_id === row.id)])
}
