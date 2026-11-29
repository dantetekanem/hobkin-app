import type { ExperimentFacts } from '../protocol/activity.ts'
import { formatDuration, formatNum, span, statusTone, timingSummary, type Line, type Span } from './format.ts'

/**
 * pi-autoresearch's tool rows as its own `renderCall` and `renderResult` draw them in Pi's terminal, as lines of colored
 * text (_specs/080-autoresearch): `init_experiment`, `run_experiment` from 2.0, which runs, decides and logs, and from 1.9,
 * which only runs, and 1.9's `log_experiment`. Built from the call's arguments, the facts hobkin keeps about its result
 * (`ExperimentFacts`) and the words it gave back. Pure.
 */

export const EXPERIMENT_TOOLS = ['init_experiment', 'run_experiment', 'log_experiment'] as const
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

const text = (value: unknown): string => (typeof value === 'string' ? value : '')

/** The call's line: the tool's name, then what it was given. */
export function experimentCall(name: ExperimentTool, args: Record<string, unknown>): Line {
  const title = span('title', `${name} `, true)
  if (name === 'init_experiment') return [title, span('accent', text(args.name))]
  if (name === 'log_experiment') {
    const status = text(args.status)
    return [title, span(statusTone(status), status), span('dim', ` ${text(args.description)}`)]
  }
  const description = text(args.description)
  const command = text(args.command)
  const timeout = typeof args.timeout_seconds === 'number' ? args.timeout_seconds : null
  return [
    title,
    span('muted', description || command),
    ...(command && description && command !== description ? [span('dim', ` (${command})`)] : []),
    ...(timeout ? [span('dim', ` [timeout: ${timeout}s]`)] : []),
  ]
}

const lines = (output: string): string[] => output.split('\n')
const dimLines = (output: string): Line[] => lines(output).map((line) => [span('dim', line)])

/** What a run printed, as pi-autoresearch appends it: its last lines and how many more there are, or its end once opened. */
function printed(output: string | undefined, opened: boolean): { lines: Line[]; opens: boolean } {
  if (!output) return { lines: [], opens: false }
  if (opened) return { lines: dimLines(output.slice(-OPENED_CHARS)), opens: false }
  const all = lines(output)
  const tail = all.slice(-PREVIEW_LINES).join('\n')
  if (!tail.trim()) return { lines: [], opens: false }
  const hidden = all.length - PREVIEW_LINES
  return { lines: [...(hidden > 0 ? [[span('muted', `… ${hidden} more lines`)]] : []), ...dimLines(tail)], opens: hidden > 0 }
}

const ICON: Record<string, string> = { keep: '✓', crash: '✗', checks_failed: '⚠' }

/** A run pi-autoresearch logged: its status, number, wall time and metric, what it tried, the best so far and its checks. */
function loggedLine(facts: ExperimentFacts, wall: string | null): Span[] {
  const status = facts.status ?? 'discard'
  const tone = statusTone(status)
  const parts = [...(wall === null ? [] : [`wall: ${wall}`]), ...(facts.metric !== undefined ? [`${facts.metricName ?? 'metric'}: ${formatNum(facts.metric, facts.metricUnit ?? '')}`] : [])]
  const measured = parts.length
    ? [span('dim', ' ('), ...parts.flatMap((part, index) => (index ? [span('dim', ', '), span('warning', part)] : [span('warning', part)])), span('dim', ')')]
    : []
  const best = facts.best === undefined ? [] : [span('dim', ' │ '), span('warning', `★ best: ${formatNum(facts.best, facts.metricUnit ?? '')}`)]
  return [span(tone, `${ICON[status] ?? '–'} `), span('accent', `#${facts.run ?? '?'}`), ...measured, span('muted', ` ${facts.description ?? ''}`), ...best]
}

const checksSpan = (facts: ExperimentFacts, seconds: (value: number) => string): Span[] => {
  const checks = facts.checks
  if (!checks) return []
  if (checks.state === 'passed') return [span('success', ` ✓ checks ${seconds(checks.seconds)}`)]
  if (checks.state === 'timeout') return [span('error', ` ⏰ checks timeout ${seconds(checks.seconds)}`)]
  return [span('error', ` 💥 checks failed ${seconds(checks.seconds)}`)]
}

const revisiting = (facts: ExperimentFacts): Line[] => (facts.revisits ? [[span('accent', `↻ Revisiting #${facts.revisits}`)]] : [])

/** pi-autoresearch 1.9 writes seconds with one decimal. */
const tenths = (seconds: number) => `${seconds.toFixed(1)}s`

/** A finished run_experiment from 2.0, as its `renderResult` draws it. */
function runResult(facts: ExperimentFacts, opened: boolean): { lines: Line[]; opens: boolean } {
  if (facts.incompatible) {
    const out = printed(facts.tail, opened)
    return { lines: [[span('error', `❌ Incompatible output (missing METRIC ${facts.metricName ?? 'metric'}=…) — not logged`)], ...out.lines], opens: out.opens }
  }
  const first = [...loggedLine(facts, facts.wall === undefined ? null : formatDuration(facts.wall)), ...checksSpan(facts, formatDuration)]
  const timing = facts.timing ? [[span('muted', timingSummary(facts.timing))]] : []
  const failedChecks = facts.checks && facts.checks.state !== 'passed'
  const shows = failedChecks || facts.status === 'crash' || opened
  const out = shows ? printed(facts.tail, opened) : { lines: [], opens: Boolean(facts.tail) }
  return { lines: [first, ...timing, ...revisiting(facts), ...out.lines], opens: out.opens }
}

/** A finished run_experiment from 1.9, which ran the benchmark and logged nothing. */
function ranOnly(facts: ExperimentFacts, opened: boolean): { lines: Line[]; opens: boolean } {
  const wall = facts.wall ?? 0
  const out = printed(facts.tail, opened)
  const parsed = facts.parsed === undefined ? [] : [span('accent', `, ${facts.metricName ?? 'metric'}: ${formatNum(facts.parsed, facts.metricUnit ?? '')}`)]
  let first: Span[]
  if (facts.timedOut) first = [span('error', `⏰ TIMEOUT ${tenths(wall)}`)]
  else if (facts.checks && facts.checks.state !== 'passed') first = [span('success', `✅ wall: ${tenths(wall)}`), ...parsed, ...checksSpan(facts, tenths)]
  else if (facts.crashed) first = [span('error', `💥 FAIL exit=${facts.exitCode ?? '?'} ${tenths(wall)}`), ...parsed]
  else {
    const measured = [`wall: ${tenths(wall)}`, ...(facts.parsed === undefined ? [] : [`${facts.metricName ?? 'metric'}: ${formatNum(facts.parsed, facts.metricUnit ?? '')}`])]
    first = [span('success', '✅ '), span('accent', measured.join(', ')), ...checksSpan(facts, tenths)]
  }
  return { lines: [first, ...out.lines], opens: out.opens }
}

/** A finished log_experiment from 1.9. */
function logResult(facts: ExperimentFacts): Line[] {
  const secondary = facts.secondary?.length ? [span('dim', `  ${facts.secondary.map(({ name, value, unit }) => `${name}=${formatNum(value, unit)}`).join(' ')}`)] : []
  return [[...loggedLine(facts, facts.wall === undefined ? null : tenths(facts.wall)), ...secondary], ...revisiting(facts)]
}

/** The row pi-autoresearch draws for one of its calls. With no facts, the result reads as the words the tool gave back. */
export function experimentRow(name: ExperimentTool, args: Record<string, unknown>, facts: ExperimentFacts | undefined, state: RowState): ExperimentRow {
  const call = experimentCall(name, args)
  if (state.running) {
    if (name !== 'run_experiment') return { call, lines: [], opens: false }
    const tail = lines(state.output).slice(-(state.opened ? RUNNING_LINES : PREVIEW_LINES)).join('\n')
    return { call, lines: [[span('warning', `⏳ Running${facts?.elapsed ? ` ${facts.elapsed}` : ''}…`)], ...(tail.trim() ? dimLines(tail) : [])], opens: !state.opened && lines(state.output).length > PREVIEW_LINES }
  }
  if (name === 'log_experiment' && facts?.status) return { call, lines: logResult(facts), opens: false }
  if (name === 'run_experiment' && facts && (facts.status || facts.incompatible)) return { call, ...runResult(facts, state.opened) }
  if (name === 'run_experiment' && facts && facts.logged === undefined && facts.wall !== undefined) return { call, ...ranOnly(facts, state.opened) }
  return { call, lines: state.output ? state.output.split('\n').map((line) => [span('text', line)]) : [], opens: false }
}
