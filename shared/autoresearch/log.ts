import type { LoopTiming } from './format.ts'

/**
 * An autoresearch session's log as pi-autoresearch reads it back (`reconstructJsonlState` in its `jsonl.ts`), for the
 * dashboard hobkin draws (_specs/080-autoresearch). `.auto/log.jsonl` holds one JSON object a line: a config header
 * (`{"type":"config",…}`) starts a segment, and each run (`{"run":N,…}`) belongs to the segment before it. Pure.
 */

export type RunStatus = 'keep' | 'discard' | 'crash' | 'checks_failed' | 'unknown'
export type Direction = 'lower' | 'higher'

export interface LoggedRun {
  commit: string
  metric: number | null
  metrics: Record<string, number>
  status: RunStatus
  description: string
  segment: number
  /** pi-autoresearch's marginal confidence when it logged the run, or null. */
  confidence: number | null
  timing?: LoopTiming
  /** The metric, unit and direction of the segment it was logged in. */
  metricName: string
  metricUnit: string
  direction: Direction
}

export interface SessionLog {
  name: string | null
  metricName: string
  metricUnit: string
  direction: Direction
  /** The current segment: the last config header's. */
  segment: number
  /** Oldest first. At most `MOST_RUNS`, the newest. */
  runs: LoggedRun[]
  /** How many older runs were left out. */
  earlier: number
  /** The secondary metrics of the current segment, as they first came, with the unit their name says. */
  secondary: { name: string; unit: string }[]
}

/** The most runs the window is sent. pi-autoresearch's own limits stop a loop long before. */
export const MOST_RUNS = 2000
const MOST_DESCRIPTION = 300
const MOST_METRICS = 16

type Entry = Record<string, unknown>
const isEntry = (value: unknown): value is Entry => value !== null && typeof value === 'object' && !Array.isArray(value)
const words = (value: unknown, most: number) => (typeof value === 'string' ? value.slice(0, most) : '')

/** pi-autoresearch's unit for a secondary metric, from its name. */
export function unitOf(name: string): string {
  if (name.endsWith('µs')) return 'µs'
  if (name.endsWith('_ms')) return 'ms'
  if (name.endsWith('_s') || name.endsWith('_sec')) return 's'
  if (name.endsWith('_kb')) return 'kb'
  if (name.endsWith('_mb')) return 'mb'
  return ''
}

const statusOf = (value: unknown): RunStatus => (value === 'keep' || value === 'discard' || value === 'crash' || value === 'checks_failed' ? value : 'unknown')
const seconds = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined)

function timingOf(value: unknown): LoopTiming | undefined {
  if (!isEntry(value)) return undefined
  const run = seconds(value.runSeconds)
  const checks = seconds(value.checksSeconds)
  if (run === undefined || checks === undefined || !Array.isArray(value.spans)) return undefined
  const loop = seconds(value.loopSeconds)
  const longest = isEntry(value.longest) && typeof value.longest.name === 'string' && seconds(value.longest.seconds) !== undefined
    ? { name: value.longest.name.slice(0, 80), seconds: value.longest.seconds as number }
    : undefined
  return { ...(loop === undefined ? {} : { loop }), run, checks, ...(longest ? { longest } : {}) }
}

function metricsOf(value: unknown): Record<string, number> {
  if (!isEntry(value)) return {}
  const metrics: Record<string, number> = {}
  for (const [name, metric] of Object.entries(value).slice(0, MOST_METRICS)) if (typeof metric === 'number' && Number.isFinite(metric)) metrics[name.slice(0, 80)] = metric
  return metrics
}

/** A config header sets the session's name and metric. One after runs begins the next segment, with no secondary metrics yet. */
function applyHeader(log: SessionLog, entry: Entry, runsBefore: number): void {
  if (typeof entry.name === 'string') log.name = entry.name.slice(0, 200)
  if (typeof entry.metricName === 'string') log.metricName = entry.metricName.slice(0, 80)
  if (typeof entry.metricUnit === 'string') log.metricUnit = entry.metricUnit.slice(0, 16)
  log.direction = entry.bestDirection === 'higher' ? 'higher' : 'lower'
  if (runsBefore > 0) {
    log.segment += 1
    log.secondary = []
  }
}

/** A run line as pi-autoresearch reads it (`runFrom`), measured as the segment it was logged in measures. */
function runOf(entry: Entry, log: SessionLog): LoggedRun {
  const run: LoggedRun = {
    commit: words(entry.commit, 40),
    metric: typeof entry.metric === 'number' && Number.isFinite(entry.metric) ? entry.metric : null,
    metrics: metricsOf(entry.metrics),
    status: statusOf(entry.status),
    description: words(entry.description, MOST_DESCRIPTION),
    segment: log.segment,
    confidence: typeof entry.confidence === 'number' && Number.isFinite(entry.confidence) ? entry.confidence : null,
    metricName: log.metricName,
    metricUnit: log.metricUnit,
    direction: log.direction,
  }
  const timing = timingOf(entry.timing)
  if (timing) run.timing = timing
  return run
}

/** One line of the log as an object, or null for a line that is not one, as pi-autoresearch passes such lines over. */
function entryOf(line: string): Entry | null {
  try {
    const entry: unknown = JSON.parse(line)
    return isEntry(entry) ? entry : null
  } catch {
    return null
  }
}

/** The session as pi-autoresearch reads its log back, keeping the newest `MOST_RUNS` runs. */
export function parseLog(text: string): SessionLog {
  const log: SessionLog = { name: null, metricName: 'metric', metricUnit: '', direction: 'lower', segment: 0, runs: [], earlier: 0, secondary: [] }
  const seenSecondary = new Set<string>()
  for (const line of text.split('\n')) {
    const entry = line ? entryOf(line) : null
    if (!entry) continue

    if (entry.type === 'config') {
      const runsBefore = log.runs.length
      applyHeader(log, entry, runsBefore)
      if (runsBefore > 0) seenSecondary.clear()
      continue
    }
    if (typeof entry.run !== 'number') continue

    const run = runOf(entry, log)
    log.runs.push(run)
    for (const name of Object.keys(run.metrics)) {
      if (!seenSecondary.has(name)) {
        seenSecondary.add(name)
        log.secondary.push({ name, unit: unitOf(name) })
      }
    }
  }

  if (log.runs.length > MOST_RUNS) {
    log.earlier = log.runs.length - MOST_RUNS
    log.runs = log.runs.slice(-MOST_RUNS)
  }
  return log
}
