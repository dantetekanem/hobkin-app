import { formatNum, span, statusTone, timingSummary, type Line, type Span, type Tone } from './format.ts'
import type { Direction, LoggedRun, SessionLog } from './log.ts'

/**
 * pi-autoresearch's dashboard, the widget it keeps above Pi's editor and its fullscreen view (`renderDashboardLines` in its
 * `extensions/pi-autoresearch/index.ts`), as lines and a table of colored text (_specs/080-autoresearch). The terminal
 * pads columns with spaces; the window lays the same cells out in a grid. Pure.
 */

export interface DashboardTable {
  /** `#`, `commit`, `★ <metric>`, each secondary metric with a value in the rows shown, `status` and `description`. */
  columns: Line[]
  /** Each shown run's cells, in the columns' order. */
  rows: Line[][]
  /** How many runs are above the shown ones. */
  earlier: number
}

export interface Dashboard {
  /** "🔬 autoresearch: <name>". */
  title: string
  /** The runs, baseline, progress and secondary metrics lines, then the last run's timing. */
  summary: Line[]
  table: DashboardTable
}

/** How many runs the widget shows: six, or four in a page as narrow as a terminal under 95 columns. All, in the fullscreen view. */
export const WIDGET_ROWS = 6
export const NARROW_ROWS = 4

/** The segment's baseline run: its place in the log, its metric, and the baselines of the secondary metrics. */
interface Baseline {
  /** -1 while the segment has no successful run. */
  index: number
  metric: number | null
  secondary: Record<string, number>
}

/** The segment's best kept run: its metric, its secondary metrics and its number. */
interface Best {
  metric: number
  metrics: Record<string, number>
  number: number
}

const better = (current: number, best: number, direction: Direction) => (direction === 'lower' ? current < best : current > best)
const percent = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(1)}%`
/** A run's number counts the runs left out before the ones kept. */
const numberOf = (log: SessionLog, index: number) => log.earlier + index + 1

export function dashboardTitle(log: Pick<SessionLog, 'name'>): string {
  return `🔬 autoresearch${log.name ? `: ${log.name}` : ''}`
}

interface SegmentStats {
  keep: number
  discard: number
  crash: number
  checksFailed: number
  unknown: number
  lastCurrent: LoggedRun | undefined
  baseline: Baseline
  original: LoggedRun | undefined
}

/** Collects segment counts, latest run, segment baseline, secondary baselines, and first compatible baseline in one pass. */
function collectStats(log: SessionLog): SegmentStats {
  let keep = 0
  let discard = 0
  let crash = 0
  let checksFailed = 0
  let unknown = 0
  let lastCurrent: LoggedRun | undefined
  let baselineIndex = -1
  let baselineRun: LoggedRun | undefined
  let original: LoggedRun | undefined
  const firstSecondary = new Map<string, number>()

  for (let index = 0; index < log.runs.length; index++) {
    const run = log.runs[index]!
    const finiteKeep = run.status === 'keep' && run.metric !== null && Number.isFinite(run.metric)
    if (original === undefined && finiteKeep && run.metricName === log.metricName && run.metricUnit === log.metricUnit && run.direction === log.direction) {
      original = run
    }
    if (run.segment !== log.segment) continue
    lastCurrent = run
    if (run.status === 'keep') keep += 1
    else if (run.status === 'discard') discard += 1
    else if (run.status === 'crash') crash += 1
    else if (run.status === 'checks_failed') checksFailed += 1
    else unknown += 1

    if (baselineIndex === -1 && finiteKeep) {
      baselineIndex = index
      baselineRun = run
    }
    if (run.status === 'keep' || run.status === 'discard') {
      for (const name of Object.keys(run.metrics)) {
        const value = run.metrics[name]
        if (value !== undefined && !firstSecondary.has(name)) firstSecondary.set(name, value)
      }
    }
  }

  const secondary: Record<string, number> = { ...baselineRun?.metrics }
  for (const { name } of log.secondary) {
    if (secondary[name] !== undefined) continue
    const found = firstSecondary.get(name)
    if (found !== undefined) secondary[name] = found
  }

  return {
    keep,
    discard,
    crash,
    checksFailed,
    unknown,
    lastCurrent,
    baseline: { index: baselineIndex, metric: baselineRun ? baselineRun.metric : null, secondary },
    original,
  }
}

/** The dashboard of a session with runs, showing the last `rows` of them, or all with 0. */
export function dashboardOf(log: SessionLog, { rows, maxSecondaryColumns }: { rows: number; maxSecondaryColumns?: number }): Dashboard {
  const stats = collectStats(log)
  const { baseline } = stats
  const best = bestOf(log)

  const summary: Line[] = [runsLine(log, stats), baselineLine(log, baseline)]
  if (best) {
    summary.push(progressLine(log, best, baseline, stats.original))
    const secondary = secondaryLine(log, best, baseline)
    if (secondary) summary.push(secondary)
  }
  const timing = stats.lastCurrent?.timing
  if (timing) summary.push([span('muted', timingSummary(timing))])

  return { title: dashboardTitle(log), summary, table: tableOf(log, rows, baseline, maxSecondaryColumns) }
}

/** The best kept run of the segment, the latest of equals, as pi-autoresearch looks from the end. */
function bestOf(log: SessionLog): Best | null {
  let best: Best | null = null
  for (let index = log.runs.length - 1; index >= 0; index--) {
    const run = log.runs[index]!
    const counts = run.segment === log.segment && run.status === 'keep' && run.metric !== null
    if (!counts || run.metric === null) continue
    if (best === null || better(run.metric, best.metric, log.direction)) {
      best = { metric: run.metric, metrics: run.metrics, number: numberOf(log, index) }
    }
  }
  return best
}

/** pi-autoresearch's marginal confidence: likely real from 2.0×, marginal from 1.0×, within noise below. */
function confidenceTone(confidence: number): Tone {
  if (confidence >= 2) return 'success'
  if (confidence >= 1) return 'warning'
  return 'error'
}

/** Every run, the segment's kept ones, its confidence as logged with its latest run, and what was discarded or failed. */
function runsLine(log: SessionLog, stats: SegmentStats): Line {
  const confidence = stats.lastCurrent?.confidence ?? null

  const line: Span[] = [span('muted', 'Runs: '), span('text', String(log.earlier + log.runs.length)), span('success', `  ${stats.keep} kept`)]
  if (confidence !== null) line.push(span(confidenceTone(confidence), `  (conf: ${confidence.toFixed(1)}×)`))
  if (stats.discard) line.push(span('warning', `  ${stats.discard} discarded`))
  if (stats.crash) line.push(span('error', `  ${stats.crash} crashed`))
  if (stats.checksFailed) line.push(span('error', `  ${stats.checksFailed} checks failed`))
  if (stats.unknown) line.push(span('warning', `  ${stats.unknown} unknown status`))
  return line
}

function baselineLine(log: SessionLog, baseline: Baseline): Line {
  const number = baseline.index === -1 ? '' : ` #${numberOf(log, baseline.index)}`
  return [span('muted', 'Baseline: '), span('muted', `★ ${log.metricName}: ${formatNum(baseline.metric, log.metricUnit)}${number}`)]
}

/** The best run, its change from the baseline, and its change from the session's first baseline once a later segment began. */
function progressLine(log: SessionLog, best: Best, baseline: Baseline, original: LoggedRun | undefined): Line {
  const { metricName, metricUnit, direction } = log
  const line: Span[] = [
    span('muted', 'Progress: '),
    span('warning', `★ ${metricName}: ${formatNum(best.metric, metricUnit)}`, true),
    span('dim', ` #${best.number}`),
  ]

  const from = baseline.metric
  if (from !== null && from !== 0 && best.metric !== from) {
    const tone = better(best.metric, from, direction) ? 'success' : 'error'
    line.push(span(tone, ` (${percent(((best.metric - from) / from) * 100)})`))
  }

  // The first kept run measured as this segment measures, when the baseline was set again since.
  if (original && original.segment !== log.segment && original.metric !== null && original.metric !== 0) {
    const change = ((best.metric - original.metric) / Math.abs(original.metric)) * 100
    line.push(span('dim', ` (${percent(change)} from first baseline)`))
  }
  return line
}

/** The best run's secondary metrics, each with its change from its baseline, under the progress line's value. Null with none. */
function secondaryLine(log: SessionLog, best: Best, baseline: Baseline): Line | null {
  const parts: Span[] = []
  for (const { name, unit } of log.secondary) {
    const value = best.metrics[name]
    if (value === undefined) continue

    if (parts.length) parts.push(span('dim', '  '))
    parts.push(span('muted', `${name}: ${formatNum(value, unit)}`))
    const from = baseline.secondary[name]
    if (from !== undefined && from !== 0 && value !== from) {
      parts.push(span(value <= from ? 'success' : 'error', ` ${percent(((value - from) / from) * 100)}`))
    }
  }
  return parts.length ? [span('dim', '            '), ...parts] : null
}

/** The table of the last `most` runs, or all with 0, and the secondary metrics those runs have. */
function tableOf(log: SessionLog, most: number, baseline: Baseline, maxSecondaryColumns?: number): DashboardTable {
  const from = most <= 0 ? 0 : Math.max(0, log.runs.length - most)
  const shown = log.runs.slice(from)
  let secondary: SessionLog['secondary'] = []
  if (log.secondary.length > 0 && shown.length > 0) {
    const wanted = new Set(log.secondary.map(({ name }) => name))
    const present = new Set<string>()
    for (const run of shown) {
      for (const name of Object.keys(run.metrics)) {
        if (wanted.has(name) && run.metrics[name] !== undefined) present.add(name)
      }
      if (present.size === wanted.size) break
    }
    secondary = log.secondary.filter(({ name }) => present.has(name))
    if (maxSecondaryColumns !== undefined && secondary.length > maxSecondaryColumns) {
      secondary = secondary.slice(0, maxSecondaryColumns)
    }
  }

  const columns: Line[] = [
    [span('muted', '#')],
    [span('muted', 'commit')],
    [span('warning', `★ ${log.metricName || 'metric'}`, true)],
    ...secondary.map(({ name }) => [span('muted', name)]),
    [span('muted', 'status')],
    [span('muted', 'description')],
  ]
  const rows = shown.map((run, offset) => rowOf(log, run, from + offset, baseline, secondary))
  return { columns, rows, earlier: log.earlier + from }
}

/**
 * One run's cells in pi-autoresearch's colors. A run of an earlier segment is dim, the baseline reads as text, and a kept
 * run is green when it beats the baseline and red when it does not.
 */
function rowOf(log: SessionLog, run: LoggedRun, index: number, baseline: Baseline, secondary: SessionLog['secondary']): Line[] {
  const old = run.segment !== log.segment
  const isBaseline = !old && index === baseline.index

  let primary: Tone = old ? 'dim' : 'text'
  if (!old && !isBaseline && baseline.metric !== null && run.status === 'keep' && run.metric !== null) {
    if (better(run.metric, baseline.metric, log.direction)) primary = 'success'
    else if (run.metric !== baseline.metric) primary = 'error'
  }

  let commit = run.commit
  if (old) commit = '(old)'
  else if (run.status !== 'keep') commit = '—'

  return [
    [span('dim', String(numberOf(log, index)))],
    [span(old ? 'dim' : 'accent', commit)],
    [span(primary, formatNum(run.metric, log.metricUnit), !old)],
    ...secondary.map(({ name, unit }) => secondaryCell(run.metrics[name], unit, { old, isBaseline, from: baseline.secondary[name] })),
    [span(old ? 'dim' : statusTone(run.status), run.status)],
    [span('muted', run.description)],
  ]
}

/** A secondary metric's cell: a dash without a value, and otherwise green or red against its baseline, as the primary is. */
function secondaryCell(value: number | undefined, unit: string, { old, isBaseline, from }: { old: boolean; isBaseline: boolean; from: number | undefined }): Line {
  if (value === undefined) return [span('dim', '—')]

  let tone: Tone = 'dim'
  if (!old && isBaseline) tone = 'text'
  else if (!old && from !== undefined && from !== 0) tone = value <= from ? 'success' : 'error'
  return [span(tone, formatNum(value, unit))]
}
