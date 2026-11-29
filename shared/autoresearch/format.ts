/**
 * pi-autoresearch's way of writing numbers, durations and timings (`formatNum`, `formatDuration` and `timingSummary` in
 * its `extensions/pi-autoresearch`), so hobkin's rows and dashboard read as its own (_specs/080-autoresearch). Pure.
 */

/** pi's theme colors as pi-autoresearch uses them, which the window maps onto its own. */
export type Tone = 'title' | 'text' | 'muted' | 'dim' | 'accent' | 'success' | 'warning' | 'error' | 'border'

/** A run of text in one color, as pi-autoresearch writes it with `theme.fg`, and bold with `theme.bold`. */
export interface Span {
  text: string
  tone: Tone
  bold?: boolean
}

export type Line = readonly Span[]

export const span = (tone: Tone, text: string, bold = false): Span => (bold ? { text, tone, bold } : { text, tone })

/** Whole thousands with commas: 15586 is "15,586". */
function commas(value: number): string {
  const digits = String(Math.round(value))
  const parts: string[] = []
  for (let end = digits.length; end > 0; end -= 3) parts.unshift(digits.slice(Math.max(0, end - 3), end))
  return parts.join(',')
}

function withCommas(value: number, decimals = 0): string {
  if (decimals === 0) return commas(value)
  const whole = Math.floor(Math.abs(value))
  const fraction = (Math.abs(value) - whole).toFixed(decimals).slice(1)
  return `${value < 0 ? '-' : ''}${commas(whole)}${fraction}`
}

/** A metric with its unit: whole numbers as they are, fractions with two decimals, and none as a dash. */
export function formatNum(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined) return '—'
  return value === Math.round(value) ? `${withCommas(value)}${unit}` : `${withCommas(value, 2)}${unit}`
}

/** Whole seconds, then minutes and hours: "42s", "7m 2s", "1h 3m 9s". */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.round(seconds)
  if (total < 60) return `${total}s`
  if (total < 3600) return `${Math.floor(total / 60)}m ${total % 60}s`
  return `${Math.floor(total / 3600)}h ${Math.floor(total / 60) % 60}m ${total % 60}s`
}

/** A loop's timing, in seconds, as hobkin keeps it from pi-autoresearch's `ExperimentTiming`. */
export interface LoopTiming {
  loop?: number
  run: number
  checks: number
  longest?: { name: string; seconds: number }
}

/** "Loop 7m 2s · run 32s · checks 10s · longest: agent/other 6m 20s", as pi-autoresearch sums a loop up. */
export function timingSummary(timing: LoopTiming): string {
  const loop = timing.loop === undefined ? '' : `Loop ${formatDuration(timing.loop)} · `
  const checks = timing.checks ? ` · checks ${formatDuration(timing.checks)}` : ''
  const longest = timing.longest ? ` · longest: ${timing.longest.name} ${formatDuration(timing.longest.seconds)}` : ''
  return `${loop}run ${formatDuration(timing.run)}${checks}${longest}`
}

/** How a run ended, in pi-autoresearch's colors: kept green, discarded yellow, a crash or a failed check red. */
export function statusTone(status: string): Tone {
  if (status === 'keep') return 'success'
  if (status === 'crash' || status === 'checks_failed') return 'error'
  return 'warning'
}
