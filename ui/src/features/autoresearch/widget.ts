import type { ActivityEntry } from '#shared/protocol/activity.ts'
import type { AutoresearchView } from '#shared/protocol/autoresearch.ts'
import type { SessionLog } from '#shared/autoresearch/log.ts'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import { NARROW_ROWS, WIDGET_ROWS } from '#shared/autoresearch/dashboard.ts'
import { span, type Line } from '#shared/autoresearch/format.ts'
import { isExperimentTool } from '#shared/autoresearch/rows.ts'

/**
 * What a durable hobkin's page shows of its autoresearch session, as pi-autoresearch's widget shows it above Pi's editor
 * (`updateWidget` in its `extensions/pi-autoresearch/index.ts`, _specs/080-autoresearch). Pure.
 */

/** A `run_experiment` still running: the command it runs, how long so far as pi-autoresearch counts it, and when hobkin saw it start. */
export interface RunningExperiment {
  command: string
  elapsed: string | undefined
  at: number | undefined
}

export type WidgetFace =
  | { kind: 'none' }
  | { kind: 'paused'; log: SessionLog | null }
  /** On with no run logged yet: named once `init_experiment` wrote the session's header. */
  | { kind: 'awaiting'; name: string | null }
  /** On, running the first benchmark. */
  | { kind: 'starting'; name: string | null; command: string }
  /** On with runs: the dashboard of its log, and the experiment running now. */
  | { kind: 'dashboard'; log: SessionLog; running: RunningExperiment | null }

/**
 * The widget for the session in the hobkin's folder, the experiment running now and how the hobkin stands. An Autoresearch
 * hobkin at work before pi-autoresearch has written anything is on and waiting for its first run, as pi-autoresearch is
 * once `/autoresearch` turned it on.
 */
export function widgetFace(view: AutoresearchView | null, running: RunningExperiment | null, hobkin: Pick<HobkinSummary, 'state' | 'mode'>): WidgetFace {
  if (!view) return hobkin.mode === 'autoresearch' && hobkin.state === 'working' ? { kind: 'awaiting', name: null } : { kind: 'none' }
  if (view.phase === 'off') return { kind: 'none' }
  if (view.phase === 'paused') return { kind: 'paused', log: view.log?.runs.length ? view.log : null }
  if (view.log?.runs.length) return { kind: 'dashboard', log: view.log, running }
  const name = view.log?.name ?? null
  return running ? { kind: 'starting', name, command: running.command } : { kind: 'awaiting', name }
}

/** pi-autoresearch's own words for a widget without a table, in its colors: a plain line, or the running one. */
export function widgetLine(face: { kind: 'paused' } | Extract<WidgetFace, { kind: 'awaiting' | 'starting' }>): Line {
  if (face.kind === 'paused') return [span('text', '🔬 autoresearch paused — /autoresearch resume to continue')]
  if (face.kind === 'starting') {
    return [
      span('accent', '🔬'),
      span('warning', ' running…'),
      ...(face.name ? [span('dim', ` │ ${face.name}`)] : []),
      span('dim', ` │ ${face.command}`),
      span('dim', ' │ waiting for first logged result'),
    ]
  }
  return [span('text', face.name ? `🔬 autoresearch: ${face.name} — awaiting first successful baseline` : '🔬 autoresearch active — initialize the experiment now with init_experiment')]
}

/** The row under the table while an experiment runs, as pi-autoresearch's fullscreen view adds it: the next run's number and its time so far. */
export function runningLine(next: number, running: RunningExperiment): Line {
  const elapsed = running.elapsed ? ` ${running.elapsed}` : ''
  return [span('dim', `${next}  `), span('warning', `⏳ running…${elapsed}`)]
}

/** How many of pi-autoresearch's calls in a turn's steps have finished, so the page reads the session again after each. */
export const experimentsDone = (entries: readonly ActivityEntry[] | undefined): number =>
  entries?.reduce((done, entry) => done + (entry.kind === 'tool' && isExperimentTool(entry.name) && entry.state !== 'running' ? 1 : 0), 0) ?? 0

/** pi-autoresearch 2.0 runs this when `run_experiment` names no command. */
const DEFAULT_COMMAND = './.auto/measure.sh'

/** The command a `run_experiment` call names, or the one pi-autoresearch runs without one. */
function commandOf(input: string | undefined): string {
  try {
    const args: unknown = JSON.parse(input ?? '{}')
    if (typeof args === 'object' && args !== null && 'command' in args && typeof args.command === 'string') return args.command
  } catch {
    // Its arguments are still arriving.
  }
  return DEFAULT_COMMAND
}

/** The newest `run_experiment` still running in a turn's steps, or null. */
export function runningExperiment(entries: readonly ActivityEntry[] | undefined): RunningExperiment | null {
  const entry = entries?.findLast((item) => item.kind === 'tool' && item.name === 'run_experiment' && item.state === 'running')
  if (!entry) return null
  return { command: commandOf(entry.input), elapsed: entry.experiment?.elapsed, at: entry.at }
}

/** About the width of 95 terminal columns of the dashboard's type, under which pi-autoresearch shows four runs. */
const NARROW_PX = 680

/** How many runs the table shows: six, four in a narrow page, or all once opened (0). */
export const rowsFor = (width: number, opened: boolean): number => (opened ? 0 : width < NARROW_PX ? NARROW_ROWS : WIDGET_ROWS)

/** `/autoresearch dashboard`, which opens the fullscreen dashboard in Pi's terminal and opens every run on the page. */
export const isDashboardCommand = (text: string): boolean => /^\/autoresearch\s+dashboard$/.test(text.trim())
