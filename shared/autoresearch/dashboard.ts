import { formatNum, span, statusTone, timingSummary, type Line, type Span } from './format.ts'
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

const better = (current: number, best: number, direction: Direction) => (direction === 'lower' ? current < best : current > best)
const percent = (value: number) => `${value > 0 ? '+' : ''}${value.toFixed(1)}%`

/** The first kept, finite run of a segment: its baseline. A crash or a failed check never is. */
const firstSuccessful = (runs: readonly LoggedRun[], segment: number) => runs.findIndex((run) => run.segment === segment && run.status === 'keep' && Number.isFinite(run.metric))

export function dashboardTitle(log: Pick<SessionLog, 'name'>): string {
  return `🔬 autoresearch${log.name ? `: ${log.name}` : ''}`
}

/** The dashboard of a session with runs, showing the last `rows` of them, or all with 0. */
export function dashboardOf(log: SessionLog, { rows: most }: { rows: number }): Dashboard {
  const { runs, segment, direction, metricName, metricUnit } = log
  // A run's number counts the runs left out before the ones kept.
  const number = (index: number) => log.earlier + index + 1
  const current = runs.filter((run) => run.segment === segment)
  const count = (status: LoggedRun['status']) => current.filter((run) => run.status === status).length
  const [kept, discarded, crashed, checksFailed] = [count('keep'), count('discard'), count('crash'), count('checks_failed')]

  const baselineIndex = firstSuccessful(runs, segment)
  const baseline = baselineIndex === -1 ? null : runs[baselineIndex]!.metric
  const baselineSecondary = secondaryBaselines(log)

  // The best kept run of the segment, the latest of equals, as pi-autoresearch looks from the end.
  let best: { metric: number; metrics: Record<string, number>; number: number } | null = null
  for (let index = runs.length - 1; index >= 0; index--) {
    const run = runs[index]!
    if (run.segment !== segment || run.status !== 'keep' || !(run.metric > 0)) continue
    if (best === null || better(run.metric, best.metric, direction)) best = { metric: run.metric, metrics: run.metrics, number: number(index) }
  }

  const summary: Line[] = []
  // Its marginal confidence as logged with the segment's latest run, in pi-autoresearch's colors.
  const confidence = current.at(-1)?.confidence ?? null
  summary.push([
    span('muted', 'Runs: '),
    span('text', String(log.earlier + runs.length)),
    span('success', `  ${kept} kept`),
    ...(confidence === null ? [] : [span(confidence >= 2 ? 'success' : confidence >= 1 ? 'warning' : 'error', `  (conf: ${confidence.toFixed(1)}×)`)]),
    ...(discarded ? [span('warning', `  ${discarded} discarded`)] : []),
    ...(crashed ? [span('error', `  ${crashed} crashed`)] : []),
    ...(checksFailed ? [span('error', `  ${checksFailed} checks failed`)] : []),
  ])
  summary.push([span('muted', 'Baseline: '), span('muted', `★ ${metricName}: ${formatNum(baseline, metricUnit)}${baselineIndex === -1 ? '' : ` #${number(baselineIndex)}`}`)])

  if (best) {
    const progress: Span[] = [span('muted', 'Progress: '), span('warning', `★ ${metricName}: ${formatNum(best.metric, metricUnit)}`, true), span('dim', ` #${best.number}`)]
    if (baseline !== null && baseline !== 0 && best.metric !== baseline) {
      progress.push(span(better(best.metric, baseline, direction) ? 'success' : 'error', ` (${percent(((best.metric - baseline) / baseline) * 100)})`))
    }
    const original = runs.find((run) => run.status === 'keep' && Number.isFinite(run.metric) && run.metricName === metricName && run.metricUnit === metricUnit && run.direction === direction)
    if (original && original.segment !== segment && original.metric !== 0) {
      progress.push(span('dim', ` (${percent(((best.metric - original.metric) / Math.abs(original.metric)) * 100)} from first baseline)`))
    }
    summary.push(progress)

    const parts: Span[] = []
    for (const { name, unit } of log.secondary) {
      const value = best.metrics[name]
      if (value === undefined) continue
      if (parts.length) parts.push(span('dim', '  '))
      parts.push(span('muted', `${name}: ${formatNum(value, unit)}`))
      const from = baselineSecondary[name]
      if (from !== undefined && from !== 0 && value !== from) parts.push(span(value <= from ? 'success' : 'error', ` ${percent(((value - from) / from) * 100)}`))
    }
    if (parts.length) summary.push([span('dim', '            '), ...parts])
  }

  const timing = current.at(-1)?.timing
  if (timing) summary.push([span('muted', timingSummary(timing))])

  return { title: dashboardTitle(log), summary, table: tableOf(log, most, baselineIndex, baseline, baselineSecondary) }
}

/** The secondary metrics' baselines: the baseline run's, and for a metric it lacks, its first value in the segment. */
function secondaryBaselines(log: SessionLog): Record<string, number> {
  const current = log.runs.filter((run) => run.segment === log.segment && (run.status === 'keep' || run.status === 'discard'))
  const first = current.find((run) => run.status === 'keep' && Number.isFinite(run.metric))
  const baselines: Record<string, number> = { ...first?.metrics }
  for (const { name } of log.secondary) {
    if (baselines[name] !== undefined) continue
    const found = current.find((run) => run.metrics[name] !== undefined)
    if (found) baselines[name] = found.metrics[name]!
  }
  return baselines
}

function tableOf(log: SessionLog, most: number, baselineIndex: number, baseline: number | null, baselineSecondary: Record<string, number>): DashboardTable {
  const { runs, segment, direction, metricName, metricUnit } = log
  const from = most <= 0 ? 0 : Math.max(0, runs.length - most)
  const shown = runs.slice(from)
  // A secondary metric is a column only when a shown run has it.
  const secondary = log.secondary.filter(({ name }) => shown.some((run) => run.metrics[name] !== undefined))

  const columns: Line[] = [
    [span('muted', '#')],
    [span('muted', 'commit')],
    [span('warning', `★ ${metricName || 'metric'}`, true)],
    ...secondary.map(({ name }) => [span('muted', name)]),
    [span('muted', 'status')],
    [span('muted', 'description')],
  ]

  const rows = shown.map((run, offset): Line[] => {
    const index = from + offset
    const old = run.segment !== segment
    const isBaseline = !old && index === baselineIndex
    let primary: Span['tone'] = old ? 'dim' : 'text'
    if (!old && !isBaseline && baseline !== null && run.status === 'keep' && run.metric > 0) {
      if (better(run.metric, baseline, direction)) primary = 'success'
      else if (run.metric !== baseline) primary = 'error'
    }
    const commit = old ? '(old)' : run.status !== 'keep' ? '—' : run.commit
    return [
      [span('dim', String(log.earlier + index + 1))],
      [span(old ? 'dim' : 'accent', commit)],
      [span(primary, formatNum(run.metric, metricUnit), !old)],
      ...secondary.map(({ name, unit }): Line => {
        const value = run.metrics[name]
        if (value === undefined) return [span('dim', '—')]
        let tone: Span['tone'] = 'dim'
        if (!old) {
          const from = baselineSecondary[name]
          if (isBaseline) tone = 'text'
          else if (from !== undefined && from !== 0) tone = value <= from ? 'success' : 'error'
        }
        return [span(tone, formatNum(value, unit))]
      }),
      [span(old ? 'dim' : statusTone(run.status), run.status)],
      [span('muted', run.description)],
    ]
  })
  return { columns, rows, earlier: log.earlier + from }
}
