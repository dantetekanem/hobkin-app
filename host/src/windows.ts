import { diffActivity, sameEntry, tailOf, type ActivityEntry, type ActivityStep, type JobActivity } from '#shared/protocol/activity.ts'
import { READS_PARAM, type StateMessage } from '#shared/protocol/messages.ts'
import type { HostFacts, StateSync } from './state-sync.ts'

/** What a window says it reads, in its socket address (`?reads=tails,extend,reports`). A window from before says nothing and reads every feed whole. */
export interface Reads {
  /** Jobs it does not watch come as their tails (`tailOf`). */
  tails: boolean
  /** Words and output that only grew come as what was added (`extend` steps). */
  extend: boolean
  /** A report change may replace only a span of the filtered list. */
  reports?: boolean
}

export function readsOf(url: string | undefined): Reads {
  const said = new URL(url ?? '/', 'http://127.0.0.1').searchParams.get(READS_PARAM)?.split(',') ?? []
  return { tails: said.includes('tails'), extend: said.includes('extend'), reports: said.includes('reports') }
}

/** The part of a socket the windows use. */
export interface WindowSocket {
  readonly readyState: number
  readonly OPEN: number
  send(text: string): void
}

/** A job's tail goes out at most this often, four times a second. A job that starts or goes does so at once. */
const TAIL_MS = 250

/**
 * The activity one window holds, kept as the steps it was sent: whole feeds for the jobs it watches and tails for the
 * others, when it reads tails.
 */
class ActivityView {
  private held: JobActivity = {}
  private watched = new Set<string>()
  /** Jobs whose watching changed, sent whole or as a tail with one reset. */
  private turned = new Set<string>()
  private readonly sentAt = new Map<string, number>()
  private lastActivity: JobActivity | null = null
  /** When the tail held back soonest is due, or null when none waits. */
  due: number | null = null
  readonly reads: Reads
  private readonly now: () => number

  constructor(reads: Reads, now: () => number) {
    this.reads = reads
    this.now = now
  }

  /** The jobs it watches, as the window last said. True when that changed anything. */
  watch(jobs: readonly string[]): boolean {
    const next = new Set(jobs)
    let changed = false
    for (const job of next) {
      if (!this.watched.has(job)) {
        this.turned.add(job)
        changed = true
      }
    }
    for (const job of this.watched) {
      if (!next.has(job)) {
        this.turned.add(job)
        changed = true
      }
    }
    this.watched = next
    if (changed) this.lastActivity = null
    return changed
  }

  /** A window that starts over holds nothing. */
  forget(): void {
    this.held = {}
    this.sentAt.clear()
    this.lastActivity = null
    this.due = null
  }

  /** The steps from what the window holds to what it should hold of `activity` now. A tail sent less than TAIL_MS ago waits. */
  steps(activity: JobActivity): ActivityStep[] {
    if (activity === this.lastActivity && this.turned.size === 0 && this.due === null) return []
    const now = this.now()
    const before: Record<string, readonly ActivityEntry[]> = { ...this.held }
    const next: Record<string, readonly ActivityEntry[]> = {}
    const resets: ActivityStep[] = []
    this.due = null

    for (const [job, entries] of Object.entries(activity)) {
      const whole = !this.reads.tails || this.watched.has(job)
      const shown = whole ? entries : tailOf(entries)
      const held = this.held[job]

      // A job whose watching turned goes at once, as one reset. So does a job the window holds whole, or does not hold yet.
      if (this.turned.has(job) && held) {
        resets.push({ op: 'reset', job, entries: [...shown] })
        before[job] = shown
      }
      if ((this.turned.has(job) && held) || whole || !held) {
        if (!whole) this.sentAt.set(job, now)
        next[job] = shown
        continue
      }

      // A tail that reads the same stays the list held. One that changed waits until TAIL_MS after the last one sent.
      if (sameEntries(held, shown)) {
        next[job] = held
        continue
      }
      const due = (this.sentAt.get(job) ?? -Infinity) + TAIL_MS
      if (now < due) {
        next[job] = held
        this.due = Math.min(this.due ?? due, due)
        continue
      }
      this.sentAt.set(job, now)
      next[job] = shown
    }
    this.turned.clear()
    for (const job of this.sentAt.keys()) if (!(job in next)) this.sentAt.delete(job)

    const steps = diffActivity(before, next, { extend: (job) => this.reads.extend && (!this.reads.tails || this.watched.has(job)) })
    this.held = next
    this.lastActivity = this.due === null ? activity : null
    return resets.length ? [...steps, ...resets] : steps
  }
}

/** Two short lists with the same entries, read field by field. */
function sameEntries(left: readonly ActivityEntry[], right: readonly ActivityEntry[]): boolean {
  return left === right || (left.length === right.length && left.every((entry, index) => sameEntry(entry, right[index]!)))
}

export interface WindowsOptions {
  sync: StateSync
  now?: () => number
  /** Runs `run` in `ms`. Returns how to call it off. */
  later?: (run: () => void, ms: number) => () => void
}

const timeout = (run: () => void, ms: number) => {
  const timer = setTimeout(run, ms)
  timer.unref()
  return () => clearTimeout(timer)
}

/**
 * Every window connected and the state messages each gets. A window from before gets the same message as all the
 * others, encoded once. A window that reads tails gets the same message with its own activity: whole feeds only for
 * the jobs it watches.
 */
export class Windows {
  private readonly sync: StateSync
  private readonly now: () => number
  private readonly later: NonNullable<WindowsOptions['later']>
  private readonly views = new Map<WindowSocket, ActivityView | null>()
  private callOff: (() => void) | null = null
  private dueAt: number | null = null

  constructor({ sync, now = Date.now, later = timeout }: WindowsOptions) {
    this.sync = sync
    this.now = now
    this.later = later
  }

  /** A window that connected: the state it starts from. One that reads tails starts with every job's tail. */
  open(socket: WindowSocket, reads: Reads): StateMessage {
    if (!reads.tails && !reads.extend && !reads.reports) {
      this.views.set(socket, null)
      return this.sync.full()
    }
    const view = new ActivityView(reads, this.now)
    this.views.set(socket, view)
    const steps = view.steps(this.sync.activityNow())
    return { ...this.sync.full({ activity: false }), ...(steps.length ? { activity: steps } : {}) }
  }

  close(socket: WindowSocket): void {
    this.views.delete(socket)
  }

  /**
   * Sends every window what changed. The feeds are compared whole only while a window from before is connected; the
   * others' views compare what each holds.
   */
  publish(facts: HostFacts): void {
    const open: [WindowSocket, ActivityView | null][] = []
    let hasLegacy = false
    let edits = false
    let hasNoReports = false
    for (const entry of this.views) {
      if (entry[0].readyState !== entry[0].OPEN) continue
      open.push(entry)
      const view = entry[1]
      if (view === null) {
        hasLegacy = true
        hasNoReports = true
      } else if (view.reads.reports) {
        edits = true
      } else {
        hasNoReports = true
      }
    }
    const message = this.sync.update(facts, { activity: hasLegacy, edits })
    if (!open.length) {
      this.schedule()
      return
    }
    const { activity: _whole, ...rest } = message ?? { type: 'state' as const, rev: this.sync.revision() }
    // All windows advance together, but a window opened before report edits still needs the full key.
    let legacy = message
    let oldRest = rest
    if (message?.reportEdit && hasNoReports) {
      const { reportEdit: _edit, ...other } = rest
      oldRest = { ...other, set: { ...other.set, reports: this.sync.reportsNow() } }
      legacy = message.activity ? { ...oldRest, activity: message.activity } : oldRest
    }
    const activityNow = this.sync.activityNow()
    const restHasBody = Object.keys(rest).length > 2
    const oldRestHasBody = oldRest === rest ? restHasBody : Object.keys(oldRest).length > 2
    let encodedLegacy: string | null = null
    let encodedRest: string | null = null
    let encodedOldRest: string | null = null
    for (const [socket, view] of open) {
      if (!view) {
        if (legacy) socket.send((encodedLegacy ??= JSON.stringify(legacy)))
        continue
      }
      if (message?.reset) view.forget()
      const steps = view.steps(activityNow)
      if (!steps.length) {
        if (view.reads.reports) {
          if (restHasBody) socket.send((encodedRest ??= JSON.stringify(rest)))
        } else if (oldRest === rest) {
          if (restHasBody) socket.send((encodedRest ??= JSON.stringify(rest)))
        } else if (oldRestHasBody) {
          socket.send((encodedOldRest ??= JSON.stringify(oldRest)))
        }
        continue
      }
      socket.send(JSON.stringify({ ...(view.reads.reports ? rest : oldRest), activity: steps }))
    }
    this.schedule()
  }

  /** The jobs a window shows whole steps for. Each one that turns gets one reset: its whole feed, or its tail. */
  watch(socket: WindowSocket, jobs: readonly string[]): void {
    const view = this.views.get(socket)
    if (!view || !view.watch(jobs)) return
    this.send(socket, { type: 'state', rev: this.sync.revision() }, view.steps(this.sync.activityNow()))
    this.schedule()
  }

  /** Sends the tails that waited and are due now. */
  private flush(): void {
    this.callOff = null
    this.dueAt = null
    const now = this.now()
    for (const [socket, view] of this.views) {
      if (!view || view.due === null || view.due > now || socket.readyState !== socket.OPEN) continue
      this.send(socket, { type: 'state', rev: this.sync.revision() }, view.steps(this.sync.activityNow()))
    }
    this.schedule()
  }

  private send(socket: WindowSocket, message: StateMessage, steps: ActivityStep[]): void {
    const out = steps.length ? { ...message, activity: steps } : message
    if (Object.keys(out).length > 2) socket.send(JSON.stringify(out))
  }

  /** One timer, for the tail due soonest. */
  private schedule(): void {
    let due: number | null = null
    for (const view of this.views.values()) {
      if (view?.due != null && (due === null || view.due < due)) due = view.due
    }
    if (due === this.dueAt) return
    this.callOff?.()
    this.callOff = null
    this.dueAt = due
    if (due !== null) this.callOff = this.later(() => this.flush(), Math.max(0, due - this.now()))
  }
}
