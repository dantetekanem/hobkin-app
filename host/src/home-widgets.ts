import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { commandKey, everyMs, SECTIONS_ONLY, type BoardWidget, type CommandWidget } from 'hobkin/src/cli/widget-shapes.mjs'
import { BOARD, type Board, type KeptWidgetRun, type WidgetRun } from 'hobkin/src/cli/widgets.mjs'
import type { WidgetsState, WidgetValue } from '#shared/protocol/widgets.ts'
import type { HostHandlers } from './commands.ts'

/** The parts of Hobkin's widgets module the host calls. The runtime's module fits; a test may wrap its runs. */
export interface WidgetsStore {
  readBoard(root: string): Board
  readValues(root: string): Record<string, KeptWidgetRun>
  valueStamps(root: string): Record<string, string>
  runWidget(root: string, widget: CommandWidget, options?: { now?: () => number; fresh?: boolean }): Promise<WidgetRun>
  keepResult(root: string, run: WidgetRun): KeptWidgetRun
}

export interface HomeWidgetsOptions {
  store: WidgetsStore
  /** Hobkin's home folder. Throws with the reason while Hobkin is not open. */
  root: () => string
  /** What the window would be told changed. */
  onChange: () => void
  now?: () => number
  /** How often the board and the results are read again and the widgets that are due started. */
  tickMs?: number
  /** Whether any window is connected and wants scheduled widget refreshes. Defaults to `() => true`. */
  wanted?: () => boolean
}

/** At most this many commands run at once on their schedules. Refresh, the user's own press, waits for none. */
const MOST_AT_ONCE = 3
/** Failed widget commands back off exponentially starting from `max(every, 1m)` up to 60 minutes. */
const ERROR_BACKOFF_BASE_MS = 60_000
const ERROR_BACKOFF_MAX_MS = 60 * 60_000
const TICK_MS = 2000

const ownBoard = (): BoardWidget[] => SECTIONS_ONLY.map((widget) => ({ ...widget }))
const commandOf = (widget: BoardWidget): CommandWidget | null => (widget.kind === 'command' ? widget : null)
const words = (error: unknown) => (error instanceof Error ? error.message : String(error))
/** A kept result as the window gets it, without the key of its command. */
const wire = ({ id, at, ms, error, body, bodyAt }: KeptWidgetRun): WidgetValue => ({ id, at, ms, error, body, bodyAt })

/** Whether two sets of the results' file stamps say the same. */
function sameStamps(held: Record<string, string>, now: Record<string, string>): boolean {
  const ids = Object.keys(now)
  return ids.length === Object.keys(held).length && ids.every((id) => held[id] === now[id])
}

/**
 * Home's board as the window draws it (078-home-widgets). Hobkin's files are the truth, and `hobkin widgets` writes
 * them from other processes, so this reads them again on its tick and tells the window when what Home shows changed.
 * On the same tick it starts each command widget that is due: one that never ran for its command, and one whose
 * `every` has passed since its last run, or five minutes after one that failed.
 */
export class HomeWidgets {
  private readonly options: HomeWidgetsOptions
  private readonly now: () => number
  private readonly wanted: () => boolean
  private board: Board | null = null
  private boardStamp: string | null = null
  private readonly commandKeys = new WeakMap<CommandWidget, string>()
  private readonly failures = new Map<string, { key: string; count: number }>()
  /** Each widget's last result as read from the home, and the stamps of their files when they were read. */
  private kept: Record<string, KeptWidgetRun> = {}
  private stamps: Record<string, string> = {}
  private readonly running = new Map<string, Promise<KeptWidgetRun>>()
  private runningVersion = 0
  private lastPublishedInputs: { board: Board | null; kept: Record<string, KeptWidgetRun>; runningVersion: number } | null = null
  private home: string | null = null
  private published: WidgetsState
  private publishedJson: string
  private timer: NodeJS.Timeout | null = null

  constructor(options: HomeWidgetsOptions) {
    this.options = options
    this.now = options.now ?? Date.now
    this.wanted = options.wanted ?? (() => true)
    this.published = this.compute()
    this.publishedJson = JSON.stringify(this.published)
  }

  get state(): WidgetsState {
    return this.published
  }

  start(): void {
    if (this.timer) return
    this.tick()
    this.timer = setInterval(() => this.tick(), this.options.tickMs ?? TICK_MS)
    this.timer.unref()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  /** Resolves once the commands running now have ended. */
  async idle(): Promise<void> {
    await Promise.allSettled([...this.running.values()])
  }

  /** Reads the home again and starts what is due. Never throws: while Hobkin is not open or no window wants updates there is nothing to run. */
  tick(): void {
    if (!this.wanted()) return
    let root: string
    try {
      root = this.options.root()
    } catch {
      return
    }
    if (root !== this.home) {
      this.home = root
      this.board = null
      this.boardStamp = null
      this.kept = {}
      this.stamps = {}
      this.failures.clear()
    }
    this.read(root)

    const now = this.now()
    for (const widget of this.board?.widgets ?? []) {
      if (this.running.size >= MOST_AT_ONCE) break
      const command = commandOf(widget)
      if (command && this.due(command, now)) void this.run(root, command, false)
    }
    this.publish()
  }

  /** Runs a command widget now, the user's Refresh, or answers with its run already going. */
  async refresh(id: string): Promise<WidgetValue> {
    const root = this.options.root()
    this.read(root)
    const widget = this.board?.widgets.find((other) => other.id === id)
    if (!widget) throw Error(`There is no widget "${id}" on Home.`)
    const command = commandOf(widget)
    if (!command) throw Error(`A ${widget.kind} widget keeps itself fresh. Only a command widget runs.`)
    return wire(await (this.running.get(id) ?? this.run(root, command, true, true)))
  }

  private boardFileStamp(root: string): string | null {
    const stat = lstatSync(join(root, BOARD), { bigint: true, throwIfNoEntry: false })
    if (!stat) return null
    return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
  }

  private keyOf(widget: CommandWidget): string {
    let key = this.commandKeys.get(widget)
    if (key === undefined) {
      key = commandKey(widget.run, widget.cwd)
      this.commandKeys.set(widget, key)
    }
    return key
  }

  private read(root: string): void {
    const stamp = this.boardFileStamp(root)
    if (stamp === null || stamp !== this.boardStamp || !this.board) {
      this.board = this.options.store.readBoard(root)
      this.boardStamp = this.boardFileStamp(root)
    }
    const stamps = this.options.store.valueStamps(root)
    if (sameStamps(this.stamps, stamps)) return
    this.kept = this.options.store.readValues(root)
    this.stamps = stamps
  }

  /** A command widget's last result, when it is for the command the widget has now. */
  private lastOf(widget: CommandWidget): KeptWidgetRun | null {
    const last = this.kept[widget.id]
    return last && last.key === this.keyOf(widget) ? last : null
  }

  private due(widget: CommandWidget, now: number): boolean {
    if (this.running.has(widget.id)) return false
    const last = this.lastOf(widget)
    if (!last) return true
    const every = everyMs(widget.every)
    let wait = every
    if (last.error) {
      const tracked = this.failures.get(widget.id)
      const failures = tracked && tracked.key === last.key ? Math.max(1, tracked.count) : 1
      wait = Math.min(ERROR_BACKOFF_MAX_MS, Math.max(every, ERROR_BACKOFF_BASE_MS) * 2 ** (failures - 1))
    }
    const since = now - Date.parse(last.at)
    // A clock set back leaves a last run in the future: it is due, rather than waiting for the clock to catch up.
    return !(since >= 0 && since < wait)
  }

  /** One run of a widget, kept for it. A command that could not start, or a result that could not be written, shows why. */
  private async runOnce(root: string, widget: CommandWidget, fresh = false): Promise<KeptWidgetRun> {
    const { store } = this.options
    const at = new Date(this.now()).toISOString()
    const result = await store.runWidget(root, widget, { now: this.now, ...(fresh ? { fresh: true } : {}) }).catch((error: unknown): WidgetRun => ({
      id: widget.id,
      key: commandKey(widget.run, widget.cwd),
      at,
      ms: 0,
      body: null,
      error: words(error),
    }))
    let kept: KeptWidgetRun
    try {
      kept = store.keepResult(root, result)
    } catch (error) {
      // The result is shown though it could not be written; the next run writes again.
      kept = {
        ...result,
        error: result.error ?? `Its result could not be kept: ${words(error)}`,
        bodyAt: result.error ? null : result.at,
      }
    }
    if (kept.error) {
      const prev = this.failures.get(widget.id)
      const count = prev && prev.key === kept.key ? prev.count + 1 : 1
      this.failures.set(widget.id, { key: kept.key, count })
    } else {
      this.failures.delete(widget.id)
    }
    return kept
  }

  private run(root: string, widget: CommandWidget, notifyNow = true, fresh = false): Promise<KeptWidgetRun> {
    const job = this.runOnce(root, widget, fresh).then((kept) => {
      if (this.home === root) {
        this.kept = { ...this.kept, [widget.id]: kept }
        // Keep the stamp in sync with our own write so the next tick does not reload every widget value from disk.
        const currentStamps = this.options.store.valueStamps(root)
        if (Object.hasOwn(currentStamps, widget.id)) {
          this.stamps = { ...this.stamps, [widget.id]: currentStamps[widget.id]! }
        }
      }
      return kept
    })
    const settled = job.finally(() => {
      this.running.delete(widget.id)
      this.runningVersion += 1
      this.publish()
    })
    this.running.set(widget.id, settled)
    this.runningVersion += 1
    if (notifyNow) this.publish()
    return settled
  }

  private compute(): WidgetsState {
    const board = this.board
    if (!board) return { widgets: ownBoard(), values: {}, running: [], problem: null }
    const values: Record<string, WidgetValue> = {}
    for (const widget of board.widgets) {
      const command = commandOf(widget)
      const last = command && this.lastOf(command)
      if (last) values[widget.id] = wire(last)
    }
    const running = board.widgets.filter((widget) => this.running.has(widget.id)).map((widget) => widget.id)
    return { widgets: board.widgets, values, running, problem: board.problem }
  }

  private publish(): void {
    const prev = this.lastPublishedInputs
    if (prev && prev.board === this.board && prev.kept === this.kept && prev.runningVersion === this.runningVersion) {
      return
    }
    this.lastPublishedInputs = { board: this.board, kept: this.kept, runningVersion: this.runningVersion }
    const next = this.compute()
    const json = JSON.stringify(next)
    if (json === this.publishedJson) return
    this.published = next
    this.publishedJson = json
    this.options.onChange()
  }
}

export function widgetHandlers(widgets: HomeWidgets): Pick<HostHandlers, 'widgets.refresh'> {
  return {
    'widgets.refresh': ({ id }) => widgets.refresh(id),
  }
}
