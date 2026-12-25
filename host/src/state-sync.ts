import type { HobkinSnapshot } from 'hobkin/src/cli/application.mjs'
import { scheduleDefinition } from 'hobkin/src/cli/checks.mjs'
import { isReportSnapshot } from 'hobkin/src/cli/reports.mjs'
import { diffActivity, MAIN_ACTIVITY, resetActivity, type JobActivity } from '#shared/protocol/activity.ts'
import type { AppearanceRequest } from '#shared/protocol/appearance.ts'
import type { KeptThemes } from '#shared/protocol/theme-history.ts'
import { readMemoriesStamp, readMemoryNote } from '#shared/protocol/memory.ts'
import type { CanvasState } from '#shared/protocol/canvas.ts'
import type { IntegrationsState } from '#shared/integrations/wire.ts'
import { diffMessages } from '#shared/protocol/message-ops.ts'
import { withoutNothingNew } from '#shared/reports/nothing-new.ts'
import type { OwnerState, StateMessage } from '#shared/protocol/messages.ts'
import type { ModelsState } from '#shared/protocol/models.ts'
import type { Nudge } from '#shared/protocol/nudge.ts'
import type { ProofsState } from '#shared/protocol/proofs.ts'
import type { LudicrousState } from '#shared/protocol/ludicrous.ts'
import type { WidgetsState } from '#shared/protocol/widgets.ts'
import type { RepliesFacts } from '#shared/protocol/replies.ts'
import type { SignInState } from '#shared/protocol/signin.ts'
import { shellFields, type ChatMessage, type WireSnapshot } from '#shared/protocol/snapshot.ts'
import type { WorkState } from '#shared/protocol/work.ts'

/**
 * Keys of hobkin's snapshot that stay in the host. `config` holds settings such as the launcher, `history` is the
 * imported archive, `presentation` is applied here, `messages` and `jobActivity` travel as steps, and `savedAt`
 * changes on every refresh without anything else changing.
 */
const HOST_ONLY = new Set(['config', 'history', 'presentation', 'messages', 'jobActivity', 'mainActivity', 'savedAt', 'version'])

/** Every mutable key is encoded again at least this often, so a value edited in place after it was sent still goes out. */
const FULL_ENCODING_MS = 1000

const EMPTY_ACTIVITY: JobActivity = Object.freeze({})

/** Every job's activity in a snapshot. hobkin rebuilds it on each refresh, so it travels as steps (`shared/protocol/activity.ts`). */
const activityOf = (snapshot: HobkinSnapshot | null): JobActivity => {
  const activity = snapshot?.jobActivity
  const jobs = activity && typeof activity === 'object' ? (activity as JobActivity) : EMPTY_ACTIVITY
  // The main chat's own activity changes as often as a job's, so it travels the same way.
  return Array.isArray(snapshot?.mainActivity) ? { ...jobs, [MAIN_ACTIVITY]: snapshot.mainActivity } : jobs
}

/** Compare the JSON actually sent, not ids or row references: mutable inputs can change in place.
 * Keep the common ends, including when filtering a quiet report inserted or removed a row. */
function reportChange(before: string[], after: string[], rows: unknown[]): StateMessage['reportEdit'] {
  const common = Math.min(before.length, after.length)
  let from = 0
  while (from < common && before[from] === after[from]) from++
  let tail = 0
  while (tail < common - from && before[before.length - 1 - tail] === after[after.length - 1 - tail]) tail++
  if (!from && !tail) return undefined // Nothing to reuse: the whole list is smaller.
  return { from, remove: before.length - from - tail, rows: rows.slice(from, after.length - tail) }
}

const reportRows = new WeakMap<unknown[], readonly unknown[]>()

function wireReports(list: unknown[]): readonly unknown[] {
  if (!isReportSnapshot(list)) return withoutNothingNew(list)
  const kept = reportRows.get(list)
  if (kept) return kept
  const rows = Object.freeze(withoutNothingNew(list))
  reportRows.set(list, rows)
  return rows
}

/** The routines as the UI gets them, each with the fingerprint of its definition, which a deletion must name. */
export function wireSchedules(schedules: unknown[]): unknown[] {
  return schedules.map((row: unknown) => {
    if (!row || typeof row !== 'object') return row
    const { nextRun: _next, lastRun: _last, ...definition } = row as Record<string, unknown>
    return { ...row, expectedDefinition: scheduleDefinition(definition) }
  })
}

/** What the window reads of each project in hobkin's work status: the project lists and the new hobkin sheet's folders. */
const WINDOW_PROJECT_FIELDS = ['slug', 'name', 'path', 'state', 'priority', 'open', 'prs', 'branches', 'left']

/**
 * hobkin's work status as the window gets it in the snapshot: its projects, each with only what the window reads. The
 * Work screen gets the whole of work mode as its own slice (`work` in the host facts), so the plan, the running agents'
 * tokens and the rest stay here, and a token count that moves every second sends nothing.
 */
export function wireWork(work: unknown): unknown {
  if (!work || typeof work !== 'object') return work
  const projects = (work as { projects?: unknown }).projects
  return {
    projects: (Array.isArray(projects) ? projects : []).map((project: unknown) => {
      if (!project || typeof project !== 'object') return project
      const row = project as Record<string, unknown>
      return Object.fromEntries(WINDOW_PROJECT_FIELDS.filter((field) => row[field] !== undefined).map((field) => [field, row[field]]))
    }),
  }
}

/**
 * A message with its note about a memory read into the contract's shape (057-shared-memory), or without it when the
 * window could not offer Undo by it. A message with no note is the same object.
 */
function withMemoryNote(message: ChatMessage): ChatMessage {
  if (!('memory' in message)) return message
  const { memory, ...line } = message
  const note = readMemoryNote(memory)
  return note ? { ...line, memory: note } : line
}

function timestampOf(at: string | number | undefined): number | null {
  if (typeof at === 'number') return Number.isFinite(at) ? at : null
  if (typeof at !== 'string' || !at) return null
  const parsed = Date.parse(at)
  return Number.isFinite(parsed) ? parsed : null
}

const isClearableNotice = (message: ChatMessage): boolean =>
  message.role === 'notice' || message.role === 'system' || message.id.startsWith('notice:')

function mergedClearedAt(snapshot: HobkinSnapshot | null, clearedAt: number | null): number | null {
  const saved = timestampOf(snapshot?.presentation?.clearedAt)
  if (saved === null) return clearedAt
  if (clearedAt === null) return saved
  return Math.max(saved, clearedAt)
}

/**
 * hobkin's snapshot as the UI gets it: its top-level keys, and the conversation without what the user cleared and
 * without messages that have nothing to read, such as a reply stopped before its first word. `schedules` gives the
 * routines' rows, and
 * `work` the work status's projects. A quiet line's note about a memory and the memories' stamp are read without trust.
 */
function projectMessages(snapshot: HobkinSnapshot, cleared: ReadonlySet<string>, clearedAt: number | null = null): ChatMessage[] {
  const hiddenIds = snapshot.presentation?.hiddenMessageIds
  const hasHidden = (hiddenIds?.length ?? 0) > 0 || cleared.size > 0
  let hidden: ReadonlySet<string> | null = null
  if (hasHidden) {
    if (!hiddenIds?.length) hidden = cleared
    else {
      const merged = new Set<string>(hiddenIds)
      for (const id of cleared) merged.add(id)
      hidden = merged
    }
  }
  const cutoff = mergedClearedAt(snapshot, clearedAt)
  const raw = (snapshot.messages ?? []) as ChatMessage[]
  const messages: ChatMessage[] = []
  for (let i = 0; i < raw.length; i++) {
    const message = raw[i]!
    if (hidden?.has(message.id)) continue
    if (cutoff !== null && isClearableNotice(message)) {
      const at = timestampOf(message.at)
      if (at !== null && at < cutoff) continue
    }
    if (message.role === 'bashExecution') {
      const shell = shellFields(message)
      if (!shell) continue
      const at = message.at ?? (message as ChatMessage & { timestamp?: string | number }).timestamp
      messages.push({ id: message.id, role: 'bashExecution', content: shell.output, ...shell, ...(at === undefined ? {} : { at }) })
    } else if (String(message.content ?? '').trim() || (message.images ?? 0) > 0) {
      messages.push(withMemoryNote(message))
    }
  }
  return messages
}

function projectValues(
  snapshot: HobkinSnapshot,
  schedules: (rows: unknown[]) => unknown[],
  work: (status: unknown) => unknown,
  memoriesStamp: (raw: unknown) => ReturnType<typeof readMemoriesStamp>,
  clearedAt: number | null = null,
): WireSnapshot {
  const values: WireSnapshot = {}
  for (const key in snapshot) {
    if (!Object.hasOwn(snapshot, key) || HOST_ONLY.has(key)) continue
    const value = (snapshot as Record<string, unknown>)[key]
    if (value !== undefined) values[key] = value
  }
  if (Array.isArray(values.schedules)) values.schedules = schedules(values.schedules)
  // A run that found nothing new is no report: it is not listed or counted, and a routine's last run still comes from its schedule.
  if (Array.isArray(values.reports)) values.reports = wireReports(values.reports)
  if ('work' in values) values.work = work(values.work)
  if ('memoriesStamp' in values) {
    const stamp = memoriesStamp(values.memoriesStamp)
    if (stamp === undefined) delete values.memoriesStamp
    else values.memoriesStamp = stamp
  }
  const cutoff = mergedClearedAt(snapshot, clearedAt)
  if (cutoff !== null) values.chatClearedAt = cutoff
  return values
}

export function toWire(
  snapshot: HobkinSnapshot,
  cleared: ReadonlySet<string> = new Set(),
  schedules: (rows: unknown[]) => unknown[] = wireSchedules,
  work: (status: unknown) => unknown = wireWork,
): { values: WireSnapshot; messages: ChatMessage[] } {
  return {
    values: projectValues(snapshot, schedules, work, readMemoriesStamp),
    messages: projectMessages(snapshot, cleared),
  }
}

export interface HostFacts {
  owner: OwnerState
  signIn: SignInState
  /** The providers Pi knows and the models it can use now, or null until Pi has said. */
  models: ModelsState | null
  /** Each integration's state by its id (spec 064). Left out by a host that runs none. */
  slices?: Record<string, unknown>
  integrationCatalog?: StateMessage['integrationCatalog']
  reviewedScreens?: StateMessage['reviewedScreens']
  /** The MCP servers in Pi's configuration, with their secrets hidden. Left out by a host that does not read them. */
  integrations?: IntegrationsState
  /** Work mode as the Work screen draws it, read from the snapshot. Null or left out while the snapshot has none, as in a view the terminal saved. */
  work?: WorkState | null
  /** TLA+ proof runs, from hobkin's home. Left out by a host that reads none. */
  proofs?: ProofsState
  /** Ludicrous mode's run and tiers (076), from hobkin's conductor. Left out by a host that reads none, or before hobkin runs. */
  ludicrous?: LudicrousState
  /** Home's board and its command widgets' last runs (078). Left out by a host that keeps none. */
  widgets?: WidgetsState
  /** Whether integrations change how replies show, and their version (093). Left out by a host that runs none. */
  replies?: RepliesFacts
  /** The canvas panel. Left out by a host that has none. */
  canvas?: CanvasState
  /** Each durable hobkin's canvas by its id. Left out by a host that has none. */
  canvases?: Record<string, CanvasState>
  /** The latest one-shot window instruction (a move or a draft), or null while there has been none. */
  nudge?: Nudge | null
  appearance?: AppearanceRequest | null
  /** The kept custom themes. Left out by a host that keeps none. */
  themes?: KeptThemes
  /** hobkin's snapshot, or null while there is none to show. */
  snapshot: HobkinSnapshot | null
}

/**
 * Turns each new state into the smallest message that brings a UI up to date: the keys that changed, and the
 * conversation as steps. A long history is never sent again because one key moved, and a value that is still the
 * same object is not serialized again.
 */
export class StateSync {
  private rev = 0
  private sent = new Map<string, string | string[]>()
  private values: WireSnapshot = {}
  private messages: ChatMessage[] = []
  private activity: JobActivity = {}
  private owner: OwnerState
  private signIn: SignInState
  private models: ModelsState | null
  private integrations: IntegrationsState | null
  private integrationCatalog: StateMessage['integrationCatalog']
  private reviewedScreens: StateMessage['reviewedScreens']
  /** Each integration's slice as last sent, with the JSON it was compared by. */
  private slices = new Map<string, { value: unknown; json: string }>()
  private work: WorkState | null = null
  private proofs: ProofsState | null = null
  private ludicrous: LudicrousState | null = null
  private widgets: WidgetsState | null = null
  private replies: RepliesFacts | null = null
  private canvas: CanvasState | null = null
  private canvases: Record<string, CanvasState> | null = null
  /** The last one-shot window instruction sent. Kept only so a repeat of the same one is not sent twice. */
  private nudge: Nudge | null = null
  private appearance: AppearanceRequest | null = null
  private themes: KeptThemes | null = null
  private readonly cleared = new Set<string>()
  private clearedAt: number | null = null
  private snapshotClearedAt: number | null = null
  private clearedVersion = 0
  private lastMessages: { raw: unknown; hidden: unknown; clearedAt: number | null; clearedVersion: number; messages: ChatMessage[] } | null = null
  private lastActivitySource: { jobActivity: unknown; mainActivity: unknown; merged: JobActivity } | null = null
  private lastMemoriesStamp: { raw: unknown; value: ReturnType<typeof readMemoriesStamp> } | null = null
  /** Each host fact's JSON as last compared, so the value held is never serialized again. */
  private readonly seen = new Map<keyof HostFacts, string>()
  /** The routines last given rows, with those rows. */
  private schedules: { list: unknown[]; rows: unknown[] } | null = null
  /** hobkin's work status last made the window's, with what the window got. */
  private wiredWork: { status: unknown; wired: unknown } | null = null
  /** When every key was last encoded. */
  private encodedAt = -Infinity
  private readonly now: () => number

  constructor(
    { owner, signIn, models, integrations, integrationCatalog, reviewedScreens, slices, proofs, ludicrous, widgets, replies, canvas, canvases, appearance, themes }: Omit<HostFacts, 'snapshot'>,
    { now = Date.now }: { now?: () => number } = {},
  ) {
    this.replies = replies ?? null
    this.now = now
    this.canvas = canvas ?? null
    this.canvases = canvases ?? null
    this.appearance = appearance ?? null
    this.themes = themes ?? null
    this.owner = owner
    this.signIn = signIn
    this.models = models
    this.integrations = integrations ?? null
    this.integrationCatalog = integrationCatalog
    this.reviewedScreens = reviewedScreens
    this.slices = new Map(Object.entries(slices ?? {}).map(([id, value]) => [id, { value, json: JSON.stringify(value) }]))
    this.proofs = proofs ?? null
    this.ludicrous = ludicrous ?? null
    this.widgets = widgets ?? null
  }

  /** The ids of the messages a UI shows now. */
  shown(): string[] {
    return this.messages.map(({ id }) => id)
  }

  /** The latest `/clear` timestamp known to this host, in epoch milliseconds, or null when never cleared. */
  clearedAtNow(): number | null {
    if (this.snapshotClearedAt === null) return this.clearedAt
    if (this.clearedAt === null) return this.snapshotClearedAt
    return Math.max(this.clearedAt, this.snapshotClearedAt)
  }

  /** Takes messages out of the conversation, as `/clear` does. The next update sends them away. */
  hide(ids: readonly string[], clearedAt?: number): void {
    let changed = false
    for (const id of ids) {
      if (!this.cleared.has(id)) {
        this.cleared.add(id)
        changed = true
      }
    }
    if (typeof clearedAt === 'number' && Number.isFinite(clearedAt) && (this.clearedAt === null || clearedAt > this.clearedAt)) {
      this.clearedAt = clearedAt
      changed = true
    }
    if (changed) this.clearedVersion += 1
  }

  /** Every job's whole activity as last sent. */
  activityNow(): JobActivity {
    return this.activity
  }

  /** The filtered reports currently held, without building a full state snapshot. */
  reportsNow(): unknown {
    return this.values.reports
  }

  /** The revision of the last state message. */
  revision(): number {
    return this.rev
  }

  /** Everything, for a connection that holds nothing yet. Without `activity`, the jobs' feeds are left for the caller to send. */
  full({ activity = true }: { activity?: boolean } = {}): StateMessage {
    return {
      type: 'state',
      rev: this.rev,
      reset: true,
      set: this.values,
      messages: [{ op: 'reset', messages: this.messages }],
      ...(activity && Object.keys(this.activity).length ? { activity: resetActivity(this.activity) } : {}),
      owner: this.owner,
      signIn: this.signIn,
      ...(this.models ? { models: this.models } : {}),
      ...(this.integrations ? { integrations: this.integrations } : {}),
      ...(this.integrationCatalog ? { integrationCatalog: this.integrationCatalog } : {}),
      ...(this.reviewedScreens ? { reviewedScreens: this.reviewedScreens } : {}),
      ...(this.slices.size ? { slices: this.slicesSent(true) } : {}),
      ...(this.work ? { work: this.work } : {}),
      ...(this.proofs ? { proofs: this.proofs } : {}),
      ...(this.ludicrous ? { ludicrous: this.ludicrous } : {}),
      ...(this.widgets ? { widgets: this.widgets } : {}),
      ...(this.replies ? { replies: this.replies } : {}),
      ...(this.canvas ? { canvas: this.canvas } : {}),
      ...(this.canvases ? { canvases: this.canvases } : {}),
      appearance: this.appearance,
      ...(this.themes ? { themes: this.themes } : {}),
    }
  }

  /**
   * What changed, or null when nothing did. A new owner state starts over, because its snapshot is another source.
   * Without `activity`, the jobs' feeds are only kept, not compared: no window that connects reads them whole.
   */
  update({ owner, signIn, models, integrations, integrationCatalog, reviewedScreens, slices, work = null, proofs, ludicrous, widgets, replies, canvas, canvases, nudge, appearance, themes, snapshot }: HostFacts, { activity: whole = true, edits = false }: { activity?: boolean; edits?: boolean } = {}): StateMessage | null {
    const ownerChanged = this.differs('owner', owner, this.owner)
    const signInChanged = this.differs('signIn', signIn, this.signIn)
    const modelsChanged = models !== null && this.differs('models', models, this.models)
    const integrationsChanged = integrations !== undefined && this.differs('integrations', integrations, this.integrations)
    const catalogChanged = integrationCatalog !== undefined && this.differs('integrationCatalog', integrationCatalog, this.integrationCatalog)
    const screensChanged = reviewedScreens !== undefined && this.differs('reviewedScreens', reviewedScreens, this.reviewedScreens)
    const slicesChanged = slices === undefined ? [] : this.changedSlices(slices)
    const workChanged = this.differs('work', work, this.work)
    const proofsChanged = proofs !== undefined && this.differs('proofs', proofs, this.proofs)
    const ludicrousChanged = ludicrous !== undefined && this.differs('ludicrous', ludicrous, this.ludicrous)
    const widgetsChanged = widgets !== undefined && this.differs('widgets', widgets, this.widgets)
    const repliesChanged = replies !== undefined && this.differs('replies', replies, this.replies)
    const canvasChanged = canvas !== undefined && this.differs('canvas', canvas, this.canvas)
    const canvasesChanged = canvases !== undefined && this.differs('canvases', canvases, this.canvases)
    // A one-shot instruction is only ever sent when it is new, and never on a reset or in a full state, so the
    // window never replays a move or a draft on a reconnect.
    const nudgeChanged = nudge != null && this.differs('nudge', nudge, this.nudge)
    const appearanceChanged = appearance !== undefined && this.differs('appearance', appearance, this.appearance)
    const themesChanged = themes !== undefined && this.differs('themes', themes, this.themes)
    const startOver = owner.state !== this.owner.state
    this.owner = owner
    this.signIn = signIn
    if (models) this.models = models
    if (integrations) this.integrations = integrations
    if (integrationCatalog) this.integrationCatalog = integrationCatalog
    if (reviewedScreens) this.reviewedScreens = reviewedScreens
    if (proofs) this.proofs = proofs
    if (ludicrous) this.ludicrous = ludicrous
    if (widgets) this.widgets = widgets
    if (replies) this.replies = replies
    if (canvas) this.canvas = canvas
    if (canvases) this.canvases = canvases
    if (nudge) this.nudge = nudge
    if (appearance !== undefined) this.appearance = appearance
    if (themes) this.themes = themes
    this.work = work

    // hobkin changes a value by replacing it, so a value that is still the same object keeps its encoding. In case one
    // was edited in place after it was sent, every mutable key is encoded again, and the routines' rows worked out again, at
    // least once a second.
    const now = this.now()
    const encodeAll = now - this.encodedAt >= FULL_ENCODING_MS
    if (encodeAll) this.encodedAt = now
    const effectiveClearedAt = mergedClearedAt(snapshot, this.clearedAt)
    this.snapshotClearedAt = timestampOf(snapshot?.presentation?.clearedAt)
    const values = snapshot
      ? projectValues(
          snapshot,
          (list) => this.rowsOf(list, encodeAll),
          (status) => this.workOf(status, encodeAll),
          (raw) => this.memoriesStampOf(raw, encodeAll),
          effectiveClearedAt,
        )
      : {}
    let messages: ChatMessage[]
    let messagesUnchanged = false
    if (!snapshot) {
      messages = []
      messagesUnchanged = this.messages.length === 0
      this.lastMessages = null
    } else {
      const rawMessages = snapshot.messages
      const rawHidden = snapshot.presentation?.hiddenMessageIds
      const cached = this.lastMessages
      if (!encodeAll && cached && cached.raw === rawMessages && cached.hidden === rawHidden && cached.clearedAt === effectiveClearedAt && cached.clearedVersion === this.clearedVersion) {
        messages = cached.messages
        messagesUnchanged = messages === this.messages
      } else {
        messages = projectMessages(snapshot, this.cleared, effectiveClearedAt)
        this.lastMessages = { raw: rawMessages, hidden: rawHidden, clearedAt: effectiveClearedAt, clearedVersion: this.clearedVersion, messages }
      }
    }
    let reportEdit: StateMessage['reportEdit']
    const encoded = new Map<string, string | string[]>()
    const changed: string[] = []
    for (const key in values) {
      if (!Object.hasOwn(values, key)) continue
      const value = values[key]
      const kept = this.sent.get(key)
      const sameObject = kept !== undefined && Object.is(value, this.values[key])
      const immutable =
        (typeof value !== 'object' || value === null) ||
        (key === 'reports' && isReportSnapshot(snapshot?.reports))
      let nextEncoded: string | string[]
      if (sameObject && (!encodeAll || immutable)) {
        nextEncoded = kept
      } else if (key === 'reports' && Array.isArray(value)) {
        const rows = value.map(row => JSON.stringify(row) ?? 'null')
        if (!startOver && Array.isArray(kept)) {
          if (kept.length === rows.length && rows.every((row, index) => row === kept[index])) {
            nextEncoded = kept
          } else {
            if (edits) reportEdit = reportChange(kept, rows, value)
            nextEncoded = rows
          }
        } else {
          nextEncoded = rows
        }
      } else {
        nextEncoded = JSON.stringify(value)
      }
      encoded.set(key, nextEncoded)
      if (startOver || kept !== nextEncoded) changed.push(key)
    }
    const unset: string[] = []
    if (!startOver) {
      for (const key of this.sent.keys()) if (!encoded.has(key)) unset.push(key)
    }
    const steps = startOver
      ? [{ op: 'reset' as const, messages }]
      : messagesUnchanged
        ? []
        : diffMessages(this.messages, messages)
    const activity = this.activityFrom(snapshot)
    const activitySteps = !whole
      ? []
      : startOver
        ? resetActivity(activity)
        : activity === this.activity
          ? []
          : diffActivity(this.activity, activity)
    this.sent = encoded
    this.values = values
    this.messages = messages
    this.activity = activity

    if (
      !startOver &&
      !ownerChanged &&
      !signInChanged &&
      !modelsChanged &&
      !integrationsChanged &&
      !catalogChanged &&
      !screensChanged &&
      !slicesChanged.length &&
      !workChanged &&
      !proofsChanged &&
      !ludicrousChanged &&
      !widgetsChanged &&
      !repliesChanged &&
      !canvasChanged &&
      !canvasesChanged &&
      !nudgeChanged &&
      !appearanceChanged &&
      !themesChanged &&
      !changed.length &&
      !unset.length &&
      !steps.length &&
      !activitySteps.length
    )
      return null

    const set = reportEdit ? changed.filter(key => key !== 'reports') : changed
    this.rev += 1
    return {
      type: 'state',
      rev: this.rev,
      ...(startOver ? { reset: true as const } : {}),
      ...(set.length ? { set: Object.fromEntries(set.map((key) => [key, values[key]])) } : {}),
      ...(reportEdit ? { reportEdit } : {}),
      ...(unset.length ? { unset } : {}),
      ...(steps.length ? { messages: steps } : {}),
      ...(activitySteps.length ? { activity: activitySteps } : {}),
      ...(ownerChanged ? { owner } : {}),
      ...(signInChanged ? { signIn } : {}),
      ...(modelsChanged ? { models: models! } : {}),
      ...(this.integrations && (integrationsChanged || startOver) ? { integrations: this.integrations } : {}),
      ...(this.integrationCatalog && (catalogChanged || startOver) ? { integrationCatalog: this.integrationCatalog } : {}),
      ...(this.reviewedScreens && (screensChanged || startOver) ? { reviewedScreens: this.reviewedScreens } : {}),
      ...(this.slices.size && (slicesChanged.length || startOver) ? { slices: this.slicesSent(startOver, slicesChanged) } : {}),
      // Work mode goes whole, and null once the snapshot has none, so a UI never keeps one that is gone.
      ...(workChanged || (startOver && this.work) ? { work: this.work } : {}),
      ...(this.proofs && (proofsChanged || startOver) ? { proofs: this.proofs } : {}),
      ...(this.ludicrous && (ludicrousChanged || startOver) ? { ludicrous: this.ludicrous } : {}),
      ...(this.widgets && (widgetsChanged || startOver) ? { widgets: this.widgets } : {}),
      ...(this.replies && (repliesChanged || startOver) ? { replies: this.replies } : {}),
      ...(this.canvas && (canvasChanged || startOver) ? { canvas: this.canvas } : {}),
      ...(this.canvases && (canvasesChanged || startOver) ? { canvases: this.canvases } : {}),
      // Only when new — never forced on a reset — so a reconnect never re-navigates the window or rewrites the draft.
      ...(nudgeChanged ? { nudge } : {}),
      ...(appearanceChanged || startOver ? { appearance: this.appearance } : {}),
      ...(this.themes && (themesChanged || startOver) ? { themes: this.themes } : {}),
    }
  }

  /**
   * Whether a host fact differs from the one held. The same object is the same fact, because each producer replaces
   * its object to change it. Another object is compared by its JSON with the JSON last seen, or, the first time, with
   * what the host opened with.
   */
  private differs(fact: keyof HostFacts, value: unknown, held: unknown): boolean {
    if (value === held) return false
    const json = JSON.stringify(value)
    const before = this.seen.has(fact) ? this.seen.get(fact) : JSON.stringify(held)
    this.seen.set(fact, json)
    return json !== before
  }

  /** The ids of the integrations whose state differs from what was last sent, now held as it is. A new integration differs. */
  private changedSlices(slices: Record<string, unknown>): string[] {
    const changed: string[] = []
    const next = new Map<string, { value: unknown; json: string }>()
    for (const [id, value] of Object.entries(slices)) {
      const held = this.slices.get(id)
      // The same object is the same state, because a part gives a new one to change it.
      const json = held && held.value === value ? held.json : JSON.stringify(value)
      next.set(id, { value, json })
      if (!held || held.json !== json) changed.push(id)
    }
    this.slices = next
    return changed
  }

  /** The slices as sent: every one, or only the ids that changed. */
  private slicesSent(all: boolean, changed: readonly string[] = []): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    if (all) {
      for (const [id, { value }] of this.slices) out[id] = value
      return out
    }
    for (const id of changed) {
      const entry = this.slices.get(id)
      if (entry) out[id] = entry.value
    }
    return out
  }

  private activityFrom(snapshot: HobkinSnapshot | null): JobActivity {
    const jobActivity = snapshot?.jobActivity
    const mainActivity = snapshot?.mainActivity
    const cached = this.lastActivitySource
    if (cached && cached.jobActivity === jobActivity && cached.mainActivity === mainActivity) return cached.merged
    const merged = activityOf(snapshot)
    this.lastActivitySource = { jobActivity, mainActivity, merged }
    return merged
  }

  private memoriesStampOf(raw: unknown, rebuild: boolean): ReturnType<typeof readMemoriesStamp> {
    const isPrimitive = typeof raw !== 'object' || raw === null
    if ((!rebuild || isPrimitive) && this.lastMemoriesStamp && Object.is(this.lastMemoriesStamp.raw, raw)) {
      return this.lastMemoriesStamp.value
    }
    const value = readMemoriesStamp(raw)
    this.lastMemoriesStamp = { raw, value }
    return value
  }

  /** The window's work status. The same status keeps what it gave, so its encoding is kept too, unless `rebuild` asks for it anew. */
  private workOf(status: unknown, rebuild: boolean): unknown {
    if (!rebuild && this.wiredWork && this.wiredWork.status === status) return this.wiredWork.wired
    const wired = wireWork(status)
    this.wiredWork = { status, wired }
    return wired
  }

  /** The routines' rows. Each row hashes its definition, so a list hobkin kept keeps its rows, unless `rebuild` asks for them anew. */
  private rowsOf(list: unknown[], rebuild: boolean): unknown[] {
    if (!rebuild && this.schedules?.list === list) return this.schedules.rows
    const rows = wireSchedules(list)
    this.schedules = { list, rows }
    return rows
  }
}
