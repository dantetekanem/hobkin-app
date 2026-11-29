import { OWN_BOARD, type ClockWidget, type WidgetSize, type WidgetTone } from 'hobkin/src/cli/widget-shapes.mjs'
import type { Battery, Pool, SystemMetrics } from '#shared/protocol/system.ts'
import type { WidgetsState } from '#shared/protocol/widgets.ts'
import { formatBytes } from '../settings/backup.ts'

/**
 * Home's board (078-home-widgets): the widgets it draws in order, each at its size. The host reads the board from
 * hobkin's home and runs its command widgets; the window only lays them out, ticks the clocks and reads this Mac.
 */

/** The host's board, or hobkin's own sections from a host from before boards and before it has said. */
export function boardOf(state: WidgetsState | null): WidgetsState {
  return state ?? { widgets: OWN_BOARD.map((widget) => ({ ...widget })), values: {}, running: [], problem: null }
}

/**
 * Each size's share of Home's six columns. A narrow Home draws every widget full width, and one of middling width a
 * third as a half, so a clock never squeezes.
 */
export const SPAN: Record<WidgetSize, string> = {
  full: 'col-span-6',
  half: 'col-span-6 @min-[760px]:col-span-3',
  third: 'col-span-6 @min-[760px]:col-span-3 @min-[1000px]:col-span-2',
  sixth: 'col-span-6 @min-[760px]:col-span-3 @min-[1000px]:col-span-1',
}

export interface ClockFace {
  /** "11:42", or "23:42" where the clock is a 24-hour one. */
  time: string
  /** "PM", or nothing on a 24-hour clock. */
  period: string
  /** "Sat, Nov 28". */
  date: string
  /** What the clock is called: its title, or its zone's city. */
  place: string
  /** How far it is from this Mac's time, such as "3 h ahead", or null in the same time. */
  offset: string | null
}

/** "Europe/Lisbon" is Lisbon, "America/Argentina/Buenos_Aires" is Buenos Aires. */
const cityOf = (zone: string) => (zone.split('/').at(-1) ?? zone).replaceAll('_', ' ')

/** A zone's distance from UTC at a moment, in minutes: "GMT+5:30" is 330. */
function offsetMinutes(now: number, zone: string): number {
  const format = new Intl.DateTimeFormat('en-US', { timeZone: zone, timeZoneName: 'shortOffset' })
  const name = format.formatToParts(now).find((part) => part.type === 'timeZoneName')?.value ?? ''
  const match = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(name)
  if (!match) return 0
  const sign = match[1] === '-' ? -1 : 1
  return sign * (Number(match[2]) * 60 + Number(match[3] ?? 0))
}

/** "5 h 30 min ahead" or "7 h behind", or null in the same time. */
function distance(minutes: number): string | null {
  if (minutes === 0) return null
  const hours = Math.floor(Math.abs(minutes) / 60)
  const rest = Math.abs(minutes) % 60
  const span = [hours ? `${hours} h` : '', rest ? `${rest} min` : ''].filter(Boolean).join(' ')
  return `${span} ${minutes > 0 ? 'ahead' : 'behind'}`
}

/** What a clock shows at `now`, in its zone or this Mac's (`here`). */
export function clockFace(
  now: number,
  widget: Pick<ClockWidget, 'zone' | 'title'>,
  here = Intl.DateTimeFormat().resolvedOptions().timeZone,
  locale?: string,
): ClockFace {
  const zone = widget.zone ?? here
  const parts = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', timeZone: zone }).formatToParts(now)
  const period = parts.find((part) => part.type === 'dayPeriod')?.value ?? ''
  const time = parts.filter((part) => part.type !== 'dayPeriod').map((part) => part.value).join('').trim()
  const date = new Intl.DateTimeFormat(locale, { weekday: 'short', month: 'short', day: 'numeric', timeZone: zone }).format(now)
  return {
    time,
    period,
    date,
    place: widget.title ?? cityOf(zone),
    offset: widget.zone ? distance(offsetMinutes(now, zone) - offsetMinutes(now, here)) : null,
  }
}

export interface MeterRow {
  label: string
  value: number
  max: number
  note?: string
  tone?: WidgetTone
}

/** Over 90% of a pool is a warning, and nearly all of it a problem. */
const fullness = (share: number): WidgetTone | undefined => (share >= 0.97 ? 'bad' : share >= 0.9 ? 'warn' : undefined)
/** A CPU this busy stands out. */
const CPU_BUSY = 85

function cpuRow(busy: number): MeterRow {
  return {
    label: 'CPU',
    value: busy,
    max: 100,
    note: `${Math.round(busy)}%`,
    ...(busy >= CPU_BUSY ? { tone: 'warn' as const } : {}),
  }
}

function poolRow(label: string, pool: Pool): MeterRow {
  const tone = fullness(pool.usedBytes / pool.totalBytes)
  return {
    label,
    value: pool.usedBytes,
    max: pool.totalBytes,
    note: `${formatBytes(pool.usedBytes)} of ${formatBytes(pool.totalBytes)}`,
    ...(tone ? { tone } : {}),
  }
}

/** A battery on its own power is low at 20% and nearly flat at 10%. */
function batteryRow({ percent: level, charging }: Battery): MeterRow {
  let tone: WidgetTone | undefined
  if (!charging && level <= 10) tone = 'bad'
  else if (!charging && level <= 20) tone = 'warn'
  return {
    label: 'Battery',
    value: level,
    max: 100,
    note: `${Math.round(level)}%${charging ? ', charging' : ''}`,
    ...(tone ? { tone } : {}),
  }
}

/** This Mac as meters: CPU, memory and disk, and the battery when there is one. What could not be read is left out. */
export function computerRows(metrics: SystemMetrics): MeterRow[] {
  const rows: MeterRow[] = []
  if (metrics.cpuPercent !== null) rows.push(cpuRow(metrics.cpuPercent))
  for (const [label, pool] of [['Memory', metrics.memory], ['Disk', metrics.disk]] as const) {
    if (pool && pool.totalBytes > 0) rows.push(poolRow(label, pool))
  }
  if (metrics.battery) rows.push(batteryRow(metrics.battery))
  return rows
}

/** How long this Mac has been up, in the largest whole unit: "up 3 days". */
export function uptimeWords(seconds: number): string {
  const units: [number, string][] = [[86_400, 'day'], [3600, 'hour'], [60, 'minute']]
  for (const [size, unit] of units) {
    const count = Math.floor(seconds / size)
    if (count >= 1) return `up ${count} ${unit}${count === 1 ? '' : 's'}`
  }
  return 'just started'
}

/** "every 15 minutes", from a widget's "15m". */
export function everyWords(every: string): string {
  const match = /^(\d+)([smhd])$/.exec(every)
  if (!match) return `every ${every}`
  const count = Number(match[1])
  const unit = { s: 'second', m: 'minute', h: 'hour', d: 'day' }[match[2] as 's' | 'm' | 'h' | 'd']
  return count === 1 ? `every ${unit}` : `every ${count} ${unit}s`
}

/** What "Ask hobkin" puts in the composer for a widget that failed. The user reads it, and sends it if they want. */
export const askAboutWidget = (title: string, id: string, error: string) =>
  `The "${title}" widget on Home (id ${id}) fails: ${error.replace(/\.?$/, '.')} Please fix it.`

/** What "Ask hobkin" puts in the composer for a board file with a problem. */
export const askAboutBoard = (problem: string) => `Home's widgets file has a problem: ${problem.replace(/\.?$/, '.')} Please fix it.`

/** What the end of Home puts in the composer, for the user to finish in their own words. */
export const ASK_FOR_WIDGET = 'Add a widget to Home that shows '
