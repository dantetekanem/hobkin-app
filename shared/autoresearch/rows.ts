import type { ExperimentFacts } from '../protocol/activity.ts'
import { formatDuration, formatNum, span, statusTone, timingSummary, type Line, type Span } from './format.ts'

/**
 * pi-autoresearch's tool rows as its own `renderCall` and `renderResult` draw them in Pi's terminal, as lines of colored
 * text (_specs/080-autoresearch): 2.3 and 2.4's `experiment_set` and `experiment`, 2.2's `experiment_init` and `experiment_run`, `init_experiment`, `run_experiment` from 2.0, which runs, decides and logs, and from 1.9,
 * which only runs, and 1.9's `log_experiment`. Built from the call's arguments, the facts hobkin keeps about its result
 * (`ExperimentFacts`) and the words it gave back. Pure.
 */

export const EXPERIMENT_TOOLS = ['experiment_set', 'experiment', 'experiment_init', 'experiment_run', 'init_experiment', 'run_experiment', 'log_experiment'] as const
export type ExperimentTool = (typeof EXPERIMENT_TOOLS)[number]
export const isExperimentTool = (name: string | undefined): name is ExperimentTool => EXPERIMENT_TOOLS.includes(name as ExperimentTool)

/** How many lines of output a row shows until it is opened, and while a run prints, opened. As pi-autoresearch's. */
const PREVIEW_LINES = 5
const RUNNING_LINES = 20
const OPENED_CHARS = 2000

export interface ExperimentRow {
  call: Line
  lines: Line[]
  /** Opening the row shows more of its output than it shows now. */
  opens: boolean
}

export interface RowState {
  /** What the call gave back so far, as text. */
  output: string
  running: boolean
  /** The user opened the row, as Pi's expanded tool output. */
  opened: boolean
}

/** The lines under the call, and whether opening the row shows more. */
type Result = Pick<ExperimentRow, 'lines' | 'opens'>

const NOTHING: Result = { lines: [], opens: false }

const text = (value: unknown): string => (typeof value === 'string' ? value : '')
const metricNameOf = (facts: ExperimentFacts) => facts.metricName ?? 'metric'
const metricUnitOf = (facts: ExperimentFacts) => facts.metricUnit ?? ''

/** The call's line: the tool's name, then what it was given. */
export function experimentCall(name: ExperimentTool, args: Record<string, unknown>): Line {
  const title = span('title', `${name} `, true)
  if (name === 'init_experiment' || name === 'experiment_init' || name === 'experiment_set') return [title, span('accent', text(args.name))]

  if (name === 'log_experiment') {
    const status = text(args.status)
    return [title, span(statusTone(status), status), span('dim', ` ${text(args.description)}`)]
  }

  const description = text(args.description)
  const command = text(args.command)
  const call: Span[] = [title, span('muted', description || command)]
  if (command && description && command !== description) call.push(span('dim', ` (${command})`))
  if (typeof args.timeout_seconds === 'number' && args.timeout_seconds) call.push(span('dim', ` [timeout: ${args.timeout_seconds}s]`))
  return call
}

const linesOf = (output: string): string[] => output.split('\n')
const dimLines = (output: string): Line[] => linesOf(output).map((line) => [span('dim', line)])

/** Finds the index of the `limit`-th newline from the end, or -1 if fewer than `limit` newlines exist. */
function tailCutIndex(output: string, limit: number): number {
  let pos = output.length - 1
  for (let count = 0; count < limit; count++) {
    if (pos < 0) return -1
    const nl = output.lastIndexOf('\n', pos)
    if (nl === -1) return -1
    if (count === limit - 1) return nl
    pos = nl - 1
  }
  return -1
}

function countNewlinesBefore(output: string, endExclusive: number): number {
  let count = 0
  let pos = 0
  while (pos < endExclusive) {
    const nl = output.indexOf('\n', pos)
    if (nl === -1 || nl >= endExclusive) break
    count += 1
    pos = nl + 1
  }
  return count
}

/** What a run printed, as pi-autoresearch appends it: its last lines and how many more there are, or its end once opened. */
function printed(output: string | undefined, opened: boolean): Result {
  if (!output) return NOTHING
  if (opened) return { lines: dimLines(output.slice(-OPENED_CHARS)), opens: false }

  const cut = tailCutIndex(output, PREVIEW_LINES)
  const tailLines = (cut === -1 ? output : output.slice(cut + 1)).split('\n')
  if (!tailLines.some((line) => line.trim().length > 0)) return NOTHING

  const hidden = cut === -1 ? 0 : 1 + countNewlinesBefore(output, cut)
  const lines: Line[] = hidden > 0 ? [[span('muted', `… ${hidden} more lines`)]] : []
  for (const line of tailLines) lines.push([span('dim', line)])
  return { lines, opens: hidden > 0 }
}

const ICON: Record<string, string> = { keep: '✓', crash: '✗', checks_failed: '⚠' }

/** Each part in pi-autoresearch's warning color, with dim commas between them. */
function warningParts(parts: readonly string[]): Span[] {
  return parts.flatMap((part, index) => (index === 0 ? [span('warning', part)] : [span('dim', ', '), span('warning', part)]))
}

/** A run pi-autoresearch logged: its status, number, wall time and metric, what it tried and the best so far. */
function loggedLine(facts: ExperimentFacts, wall: string | null): Span[] {
  const status = facts.status ?? 'discard'
  const measured: string[] = []
  if (wall !== null) measured.push(`wall: ${wall}`)
  if (facts.metric !== undefined) measured.push(`${metricNameOf(facts)}: ${formatNum(facts.metric, metricUnitOf(facts))}`)

  const line: Span[] = [span(statusTone(status), `${ICON[status] ?? '–'} `), span('accent', `#${facts.run ?? '?'}`)]
  if (measured.length) line.push(span('dim', ' ('), ...warningParts(measured), span('dim', ')'))
  line.push(span('muted', ` ${facts.description ?? ''}`))
  if (facts.best !== undefined) line.push(span('dim', ' │ '), span('warning', `★ best: ${formatNum(facts.best, metricUnitOf(facts))}`))
  return line
}

/** How `.auto/checks.sh` went, with its time as `seconds` writes it. */
function checksSpans(facts: ExperimentFacts, seconds: (value: number) => string): Span[] {
  const { checks } = facts
  if (!checks) return []
  if (checks.state === 'passed') return [span('success', ` ✓ checks ${seconds(checks.seconds)}`)]
  if (checks.state === 'timeout') return [span('error', ` ⏰ checks timeout ${seconds(checks.seconds)}`)]
  return [span('error', ` 💥 checks failed ${seconds(checks.seconds)}`)]
}

const checksFailed = (facts: ExperimentFacts) => facts.checks !== undefined && facts.checks.state !== 'passed'
const revisiting = (facts: ExperimentFacts): Line[] => (facts.revisits ? [[span('accent', `↻ Revisiting #${facts.revisits}`)]] : [])

/** pi-autoresearch 1.9 writes seconds with one decimal. */
const tenths = (seconds: number) => `${seconds.toFixed(1)}s`

/** A finished run_experiment from 2.0, as its `renderResult` draws it. */
function runResult(facts: ExperimentFacts, opened: boolean): Result {
  if (facts.incompatible) {
    const output = printed(facts.tail, opened)
    const warning = span('error', `❌ Incompatible output (missing METRIC ${metricNameOf(facts)}=…) — not logged`)
    return { lines: [[warning], ...output.lines], opens: output.opens }
  }

  const wall = facts.wall === undefined ? null : formatDuration(facts.wall)
  const first = [...loggedLine(facts, wall), ...checksSpans(facts, formatDuration)]
  const timing: Line[] = facts.timing ? [[span('muted', timingSummary(facts.timing))]] : []
  // What it printed shows at once for a crash or a failed check, and for any other run once the row is opened.
  const showsOutput = checksFailed(facts) || facts.status === 'crash' || opened
  const output = showsOutput ? printed(facts.tail, opened) : { lines: [], opens: Boolean(facts.tail) }
  return { lines: [first, ...timing, ...revisiting(facts), ...output.lines], opens: output.opens }
}

/** The first line of a finished run_experiment from 1.9, which ran the benchmark and logged nothing. */
function ranOnlyLine(facts: ExperimentFacts): Span[] {
  const wall = tenths(facts.wall ?? 0)
  const metric = facts.parsed === undefined ? null : `${metricNameOf(facts)}: ${formatNum(facts.parsed, metricUnitOf(facts))}`
  const parsed = metric === null ? [] : [span('accent', `, ${metric}`)]

  if (facts.timedOut) return [span('error', `⏰ TIMEOUT ${wall}`)]
  if (checksFailed(facts)) return [span('success', `✅ wall: ${wall}`), ...parsed, ...checksSpans(facts, tenths)]
  if (facts.crashed) return [span('error', `💥 FAIL exit=${facts.exitCode ?? '?'} ${wall}`), ...parsed]

  const measured = metric === null ? `wall: ${wall}` : `wall: ${wall}, ${metric}`
  return [span('success', '✅ '), span('accent', measured), ...checksSpans(facts, tenths)]
}

/** A finished run_experiment from 1.9, with what it printed. */
function ranOnly(facts: ExperimentFacts, opened: boolean): Result {
  const output = printed(facts.tail, opened)
  return { lines: [ranOnlyLine(facts), ...output.lines], opens: output.opens }
}

/** A finished log_experiment from 1.9, with the run's other metrics inline. */
function logResult(facts: ExperimentFacts): Line[] {
  const line = loggedLine(facts, facts.wall === undefined ? null : tenths(facts.wall))
  if (facts.secondary?.length) {
    const metrics = facts.secondary.map(({ name, value, unit }) => `${name}=${formatNum(value, unit)}`).join(' ')
    line.push(span('dim', `  ${metrics}`))
  }
  return [line, ...revisiting(facts)]
}

/** A run_experiment still running: how long so far, and the last lines it printed, more of them once opened. */
function runningResult(facts: ExperimentFacts | undefined, state: RowState): Result {
  const limit = state.opened ? RUNNING_LINES : PREVIEW_LINES
  const cut = tailCutIndex(state.output, limit)
  const tailLines = (cut === -1 ? state.output : state.output.slice(cut + 1)).split('\n')
  const elapsed = facts?.elapsed ? ` ${facts.elapsed}` : ''
  const lines: Line[] = [[span('warning', `⏳ Running${elapsed}…`)]]
  if (tailLines.some((line) => line.trim().length > 0)) {
    for (const line of tailLines) lines.push([span('dim', line)])
  }
  return {
    lines,
    opens: !state.opened && cut !== -1,
  }
}

/** The result's lines as pi-autoresearch draws them, or the words the tool gave back when there is nothing to draw them from. */
function resultOf(name: ExperimentTool, facts: ExperimentFacts | undefined, state: RowState): Result {
  const isRun = name === 'run_experiment' || name === 'experiment_run' || name === 'experiment'
  if (state.running) return isRun ? runningResult(facts, state) : NOTHING
  if (name === 'log_experiment' && facts?.status) return { lines: logResult(facts), opens: false }
  if (isRun && facts) {
    if (facts.status || facts.incompatible) return runResult(facts, state.opened)
    // 1.9 says nothing of logging, and always says how long the benchmark ran.
    if (facts.logged === undefined && facts.wall !== undefined) return ranOnly(facts, state.opened)
  }
  return { lines: state.output ? linesOf(state.output).map((line) => [span('text', line)]) : [], opens: false }
}

/** The row pi-autoresearch draws for one of its calls: the call, and under it what its result says. */
export function experimentRow(name: ExperimentTool, args: Record<string, unknown>, facts: ExperimentFacts | undefined, state: RowState): ExperimentRow {
  return { call: experimentCall(name, args), ...resultOf(name, facts, state) }
}
