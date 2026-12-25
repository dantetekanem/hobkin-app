import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { proposalLabels, type LiveSummary, type Room } from './contract.ts'
import { currentTopic } from './journal-domain.ts'
import {
  buildSummaryFeed,
  cleanLine,
  clipLine,
  sanitizeModelSummary,
  summaryContentKey,
  type SummaryFeedItem,
} from './live-summary-model.ts'

export type FastAsk = (question: { system: string; prompt: string; signal?: AbortSignal }) => Promise<string | null>

export interface LiveSummarizerOptions {
  /** Optional path to persist derived summaries across host restarts (mode 0o600, atomic rename). */
  path?: string
  /** Host Fast-tier question function (`context.ask`). Absent in tests or hosts without models. */
  ask?: FastAsk
  /** Coalesce window (ms) before running a single Fast-tier pass for a burst of messages. */
  debounceMs?: number
  /** Clock override for deterministic tests. */
  now?: () => number
  log?: (line: string) => void
}

interface StoredSummary {
  revision: number
  contentKey?: string
  throughEntryId?: string
  now: string
  entries: Record<string, string>
  updatedAt: number
}

interface RoomJob {
  state: 'idle' | 'scheduled' | 'running'
  timer?: ReturnType<typeof setTimeout>
  controller?: AbortController
  pendingRoom?: Room
  dirty: boolean
  runningKey?: string
  completedKey?: string
  attemptedKey?: string
}

const DEFAULT_DEBOUNCE_MS = 600
const MAX_SAVED_ROOMS = 40
const MAX_ENTRIES_PER_ROOM = 500
const MAX_ITEMS_PER_PASS = 12
const MAX_CONTEXT_ITEMS = 8
const MAX_ITEM_TEXT_CHARS = 2200
const MAX_NOTE_BURST_CHARS = 2200
const ACTIVE_STATUSES = new Set<Room['status']>(['inviting', 'live', 'stalled', 'expired'])

let cachedPrompt: string | undefined
function systemPrompt(): string {
  if (cachedPrompt !== undefined) return cachedPrompt
  const raw = readFileSync(new URL('./prompts/live-summary.md', import.meta.url), 'utf8')
  const match = raw.trim().match(/^## system\n([\s\S]+)$/)
  if (!match) throw Error('Missing prompt: live-summary system')
  cachedPrompt = match[1]!.trim()
  return cachedPrompt
}

function personName(room: Room, id: string): string {
  if (id === 'system') return 'Conference Room'
  if (id === 'facilitator') return 'Facilitator'
  if (id === 'user') return 'You'
  return room.members.find(member => member.id === id)?.name ?? id
}

function clipText(text: string, max: number): string {
  const cleaned = text.trim()
  return cleaned.length > max ? cleaned.slice(0, max - 1).trimEnd() + '…' : cleaned
}

function formatBurst(item: SummaryFeedItem): string {
  if (!item.noteTexts || item.noteTexts.length <= 1) return clipText(item.text, MAX_ITEM_TEXT_CHARS)
  const perNote = Math.max(180, Math.floor(MAX_NOTE_BURST_CHARS / item.noteTexts.length))
  const lines = item.noteTexts.map((text, index) => `${index + 1}. ${clipText(cleanLine(text), perNote)}`)
  return clipText(lines.join('\n'), MAX_NOTE_BURST_CHARS)
}

/**
 * Coalescing, single-flight Fast-tier live summarizer for active Conference Rooms.
 *
 * Design guarantees:
 * - At most one in-flight Fast-tier call per room (`state: idle -> scheduled -> running`).
 * - Working-status `log` heartbeats never trigger a pass (filtered by `summaryContentKey`).
 * - Rapid bursts coalesce into one pass; updates arriving while running trigger at most one follow-up.
 * - Failed or null responses never spin in a retry loop until new conversational content arrives.
 * - Deleting a room (`forget`) or closing the host (`close`) aborts in-flight work and blocks late writes.
 */
export class LiveSummarizer {
  readonly #path?: string
  readonly #ask?: FastAsk
  readonly #debounceMs: number
  readonly #now: () => number
  readonly #log?: (line: string) => void
  readonly #stored = new Map<string, StoredSummary>()
  readonly #jobs = new Map<string, RoomJob>()
  readonly #tracked = new Set<string>()
  readonly #deleted = new Set<string>()
  readonly #listeners = new Set<() => void>()
  #closed = false

  constructor(options: LiveSummarizerOptions = {}) {
    this.#path = options.path
    this.#ask = options.ask
    this.#debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS
    this.#now = options.now ?? Date.now
    this.#log = options.log
    this.#load()
  }

  #load() {
    if (!this.#path) return
    let text: string
    try { text = readFileSync(this.#path, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    try {
      const parsed = JSON.parse(text)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error('Not a map')
      for (const [roomId, raw] of Object.entries(parsed as Record<string, unknown>)) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
        const row = raw as Record<string, unknown>
        const revision = typeof row.revision === 'number' && Number.isInteger(row.revision) && row.revision >= 0 ? row.revision : 0
        const now = typeof row.now === 'string' ? row.now : ''
        const updatedAt = typeof row.updatedAt === 'number' && Number.isFinite(row.updatedAt) ? row.updatedAt : 0
        const throughEntryId = typeof row.throughEntryId === 'string' ? row.throughEntryId : undefined
        const contentKey = typeof row.contentKey === 'string' ? row.contentKey : undefined
        const entries: Record<string, string> = {}
        if (row.entries && typeof row.entries === 'object' && !Array.isArray(row.entries)) {
          for (const [id, value] of Object.entries(row.entries as Record<string, unknown>)) {
            if (typeof value === 'string' && value.trim()) entries[id] = value
          }
        }
        if (now || Object.keys(entries).length > 0) {
          this.#stored.set(roomId, {
            revision,
            ...(contentKey ? { contentKey } : {}),
            ...(throughEntryId ? { throughEntryId } : {}),
            now,
            entries,
            updatedAt,
          })
        }
      }
    } catch {
      // Never block Conference Room startup on a corrupt derived cache; preserve it aside.
      try { renameSync(this.#path, `${this.#path}.unreadable`) } catch { /* ignore */ }
    }
  }

  #save() {
    if (!this.#path) return
    // Keep only the most recently updated rooms so the cache stays bounded.
    if (this.#stored.size > MAX_SAVED_ROOMS) {
      const oldest = [...this.#stored.entries()]
        .sort((a, b) => a[1].updatedAt - b[1].updatedAt)
        .slice(0, this.#stored.size - MAX_SAVED_ROOMS)
      for (const [roomId] of oldest) this.#stored.delete(roomId)
    }
    const payload = Object.fromEntries(this.#stored)
    const next = `${this.#path}.${crypto.randomUUID()}.tmp`
    try {
      writeFileSync(next, JSON.stringify(payload), { mode: 0o600, flag: 'wx' })
      renameSync(next, this.#path)
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.#log?.(`could not save live summaries: ${msg}`)
    }
  }

  #emit() {
    if (this.#closed) return
    for (const listener of this.#listeners) {
      try { listener() } catch { /* Listener failure cannot undo committed state. */ }
    }
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  /** Current derived summary snapshot for one room, if any exists or is updating. */
  get(roomId: string): LiveSummary | undefined {
    if (this.#deleted.has(roomId)) return undefined
    const saved = this.#stored.get(roomId)
    const updating = this.#jobs.get(roomId)?.state === 'running'
    if (!saved && !updating) return undefined
    return {
      revision: saved?.revision ?? 0,
      ...(saved?.throughEntryId ? { throughEntryId: saved.throughEntryId } : {}),
      now: saved?.now ?? '',
      entries: saved ? { ...saved.entries } : {},
      ...(updating ? { updating: true } : {}),
      ...(saved?.updatedAt ? { updatedAt: saved.updatedAt } : {}),
    }
  }

  /** Notify the summarizer that a room changed. Coalesces bursts and ignores log-only heartbeats. */
  notify(room: Room) {
    if (this.#closed || !this.#ask || this.#deleted.has(room.id)) return
    const active = ACTIVE_STATUSES.has(room.status)
    if (active) this.#tracked.add(room.id)
    else if (!this.#tracked.has(room.id)) return

    const feed = buildSummaryFeed(room)
    if (feed.length === 0) {
      if (!active) this.#tracked.delete(room.id)
      return
    }

    const key = summaryContentKey(room)
    const existing = this.#stored.get(room.id)
    // Skip if we already saved a pass for this exact content state (including across restarts and log heartbeats).
    if (existing && (existing.contentKey === key || (existing.revision >= room.revision && !this.#hasUnsummarizedItems(feed, existing)))) {
      if (!active) this.#tracked.delete(room.id)
      return
    }

    let job = this.#jobs.get(room.id)
    if (!job) {
      job = { state: 'idle', dirty: false }
      this.#jobs.set(room.id, job)
    }

    if (job.completedKey === key || job.attemptedKey === key || (job.state === 'running' && job.runningKey === key)) {
      return
    }

    // Clone the snapshot so later journal mutations cannot mutate an in-flight prompt input.
    const snapshot = structuredClone(room)
    if (job.state === 'running') {
      job.dirty = true
      job.pendingRoom = snapshot
      return
    }

    job.pendingRoom = snapshot
    if (job.state === 'scheduled') {
      // Fixed-window batching: keep the armed timer so a steady stream still publishes promptly.
      return
    }

    this.#schedule(room.id, job)
  }

  #hasUnsummarizedItems(feed: readonly SummaryFeedItem[], saved: StoredSummary): boolean {
    return feed.some(item => item.needsModel && !saved.entries[item.id])
  }

  #schedule(roomId: string, job: RoomJob) {
    if (this.#closed || this.#deleted.has(roomId)) return
    job.state = 'scheduled'
    const delay = Math.max(0, this.#debounceMs)
    job.timer = setTimeout(() => {
      job.timer = undefined
      if (this.#closed || this.#deleted.has(roomId) || job.state !== 'scheduled') return
      const snapshot = job.pendingRoom
      job.pendingRoom = undefined
      if (!snapshot) {
        job.state = 'idle'
        return
      }
      void this.#run(roomId, job, snapshot)
    }, delay)
    job.timer.unref?.()
  }

  async #run(roomId: string, job: RoomJob, snapshot: Room) {
    if (this.#closed || this.#deleted.has(roomId) || !this.#ask) {
      job.state = 'idle'
      return
    }
    const key = summaryContentKey(snapshot)
    if (job.completedKey === key) {
      job.state = 'idle'
      return
    }

    const controller = new AbortController()
    job.state = 'running'
    job.dirty = false
    job.controller = controller
    job.runningKey = key
    this.#emit()

    const { prompt, allowedIds, feed } = this.#buildPrompt(snapshot, this.#stored.get(roomId))
    let raw: string | null = null
    try {
      raw = await this.#ask({ system: systemPrompt(), prompt, signal: controller.signal })
    } catch (error) {
      if (!controller.signal.aborted && !this.#closed) {
        const msg = error instanceof Error ? error.message : String(error)
        this.#log?.(`live summary skipped for ${roomId}: ${msg}`)
      }
      raw = null
    }

    // Discard late completions if deleted, closed, or aborted.
    if (this.#closed || this.#deleted.has(roomId) || controller.signal.aborted || job.controller !== controller) {
      return
    }

    job.controller = undefined
    job.runningKey = undefined
    const parsed = raw ? sanitizeModelSummary(raw, allowedIds) : null

    if (parsed) {
      const prior = this.#stored.get(roomId)
      const entries: Record<string, string> = { ...(prior?.entries ?? {}), ...parsed.items }
      // Prune superseded intermediate note-burst IDs and keep entry map bounded.
      const validIds = new Set(feed.map(item => item.id))
      for (const id of Object.keys(entries)) {
        if (!validIds.has(id)) delete entries[id]
      }
      const allKeys = Object.keys(entries)
      if (allKeys.length > MAX_ENTRIES_PER_ROOM) {
        for (const oldId of allKeys.slice(0, allKeys.length - MAX_ENTRIES_PER_ROOM)) delete entries[oldId]
      }
      const latestId = feed.at(-1)?.id
      const next: StoredSummary = {
        revision: Math.max(prior?.revision ?? 0, snapshot.revision),
        contentKey: key,
        ...(latestId ? { throughEntryId: latestId } : {}),
        now: parsed.now || prior?.now || '',
        entries,
        updatedAt: this.#now(),
      }
      this.#stored.set(roomId, next)
      this.#save()
      job.completedKey = key
      job.attemptedKey = undefined
    } else {
      // Never spin retrying the exact same snapshot on failure or null output.
      job.attemptedKey = key
    }

    if (!ACTIVE_STATUSES.has(snapshot.status) && !job.dirty) {
      this.#tracked.delete(roomId)
    }

    const pending = job.dirty ? job.pendingRoom : undefined
    job.dirty = false
    if (pending && !this.#closed && !this.#deleted.has(roomId)) {
      const pendingKey = summaryContentKey(pending)
      if (pendingKey !== key && pendingKey !== job.completedKey && pendingKey !== job.attemptedKey) {
        this.#schedule(roomId, job)
        this.#emit()
        return
      }
      job.pendingRoom = undefined
    }

    job.state = 'idle'
    this.#emit()
  }

  #buildPrompt(room: Room, prior?: StoredSummary): { prompt: string; allowedIds: Set<string>; feed: SummaryFeedItem[] } {
    const labels = proposalLabels(room.motions)
    const feed = buildSummaryFeed(room, labels)
    const unsummarized = feed.filter(item => item.needsModel && !prior?.entries[item.id])
    // Prioritize the newest unsummarized items so the top of the sidebar sharpens first.
    const toSummarize = unsummarized.slice(-MAX_ITEMS_PER_PASS)
    const allowedIds = new Set(toSummarize.map(item => item.id))
    const openTopic = currentTopic(room)
    const standing = room.motions.find(m => m.status === 'open' || m.status === 'voting')
    const topics = (room.topics ?? []).map(t => ({ id: t.id, title: t.title, status: t.status }))

    const recentContext = feed.slice(-MAX_CONTEXT_ITEMS).map(item => ({
      id: item.id,
      by: personName(room, item.by),
      kind: item.kind,
      ...(item.tag ? { tag: item.tag } : {}),
      ...(item.topic ? { topic: item.topic } : {}),
      ...(item.motion ? { proposal: labels.get(item.motion) ?? item.motion } : {}),
      ...(item.objection ? { objection: true } : {}),
      summary: prior?.entries[item.id] ?? item.fallback,
    }))

    const summarize = toSummarize.map(item => ({
      id: item.id,
      by: personName(room, item.by),
      kind: item.kind,
      ...(item.tag ? { tag: item.tag } : {}),
      ...(item.count > 1 ? { groupedNotes: item.count } : {}),
      ...(item.topic ? { topic: item.topic } : {}),
      ...(item.motion ? { proposal: labels.get(item.motion) ?? item.motion } : {}),
      ...(item.objection ? { objection: true } : {}),
      text: formatBurst(item),
    }))

    const payload = {
      title: room.title,
      goal: clipLine(room.goal, 400),
      status: room.status,
      members: room.members.map(m => ({ name: m.name, status: m.status })),
      ...(topics.length ? { topics } : {}),
      ...(openTopic ? { currentTopic: { id: openTopic.id, title: openTopic.title, owner: personName(room, openTopic.owner) } } : {}),
      ...(standing ? { standingProposal: { label: labels.get(standing.id) ?? standing.id, status: standing.status, votes: standing.votes.length, of: room.members.length } } : {}),
      ...(prior?.now ? { previousNow: prior.now } : {}),
      recentTimeline: recentContext,
      summarize,
    }
    return { prompt: JSON.stringify(payload, null, 1), allowedIds, feed }
  }

  /** Permanently remove a deleted room's summary and cancel any in-flight pass for it. */
  forget(roomId: string) {
    this.#deleted.add(roomId)
    this.#tracked.delete(roomId)
    const job = this.#jobs.get(roomId)
    if (job) {
      if (job.timer) clearTimeout(job.timer)
      job.controller?.abort()
      this.#jobs.delete(roomId)
    }
    if (this.#stored.delete(roomId)) this.#save()
    this.#emit()
  }

  /** Abort all in-flight passes and clear all pending timers on host shutdown. */
  close() {
    this.#closed = true
    for (const job of this.#jobs.values()) {
      if (job.timer) clearTimeout(job.timer)
      job.controller?.abort()
    }
    this.#jobs.clear()
    this.#tracked.clear()
    this.#listeners.clear()
  }
}
