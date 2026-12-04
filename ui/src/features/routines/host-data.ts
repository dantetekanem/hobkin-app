import { isWorkflowRow } from '../../integration/workflows.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import { checkTimes, checkWindow } from './edit.ts'
import { RECURRENCES, type Routine, type RoutinesData, type RoutineTemplate } from './types.ts'

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object'
const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === 'string')
const isTime = (value: unknown): value is string => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value)
const isDate = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value))
/** How a routine names its template, as hobkin's loader holds it: the template's id, then its version. */
const TEMPLATE_KEY = /^[a-z0-9]+(?:-[a-z0-9]+)*@[1-9]\d*$/

// Intl lists primary zone names, not every accepted alias or offset. An unlisted name
// still goes through the formatter so the platform decides whether it is valid.
let primaryZones: Set<string> | undefined
function isPrimaryZone(zone: string): boolean {
  primaryZones ??= new Set(Intl.supportedValuesOf?.('timeZone'))
  return primaryZones.has(zone)
}

/** The host validates files; this boundary rejects shapes the screen cannot safely draw. */
function isRoutine(row: unknown, zones: Map<string, boolean>): row is Routine {
  if (!isRecord(row)) return false
  if (!['id', 'title', 'timezone', 'effort', 'cwd', 'path', 'prompt'].every((key) => typeof row[key] === 'string')) return false
  if (!row.id || typeof row.enabled !== 'boolean' || row.harness !== 'pi') return false
  if (!(row.model === null || typeof row.model === 'string') || !isStringArray(row.context)) return false
  if (!RECURRENCES.some((cadence) => cadence === row.cadence)) return false
  const zone = row.timezone as string
  if (!isPrimaryZone(zone) && !zones.has(zone)) {
    try {
      new Intl.DateTimeFormat('en', { timeZone: zone })
      zones.set(zone, true)
    } catch {
      zones.set(zone, false)
    }
  }
  if (zones.get(zone) === false) return false

  if (row.window !== undefined) {
    if (row.at !== undefined || !isRecord(row.window)) return false
    const window = row.window
    if (!isTime(window.start) || !isTime(window.end) || !Number.isInteger(window.everyMinutes)) return false
    if (!checkWindow({ start: window.start, end: window.end, everyMinutes: String(window.everyMinutes) }).ok) return false
  } else if (Array.isArray(row.at)) {
    if (!row.at.every(isTime) || !checkTimes(row.at.join(',')).ok) return false
  } else if (!isTime(row.at)) return false
  if (row.cadence === 'annual' && (!isTime(row.at) || !Array.isArray(row.events) || !row.events.length ||
    !row.events.every(event => isRecord(event) && typeof event.id === 'string' && typeof event.label === 'string' &&
      typeof event.date === 'string' && Number.isInteger(event.daysBefore) && isDate(event.scheduledSince)))) return false
  if (row.cadence === 'weekly') {
    const days = Array.isArray(row.weekday) ? row.weekday : [row.weekday]
    if (!days.length || days.some((day) => !Number.isInteger(day) || day < 0 || day > 6)) return false
  }
  if (row.cadence === 'monthly' && !(typeof row.day === 'number' && Number.isInteger(row.day) && row.day >= 1 && row.day <= 31)) return false
  if (row.cadence === 'once' && !(isDate(row.date) && /^\d{4}-\d{2}-\d{2}$/.test(row.date))) return false
  if (row.template !== undefined && !(typeof row.template === 'string' && TEMPLATE_KEY.test(row.template))) return false
  if (row.nextRun !== undefined) {
    if (!isRecord(row.nextRun) || typeof row.nextRun.state !== 'string') return false
    if (!(row.nextRun.at === null || isDate(row.nextRun.at))) return false
    const { calendar, occasion, until } = row.nextRun
    if (until !== undefined && !isDate(until)) return false
    if (occasion !== undefined && !(isRecord(occasion) && typeof occasion.label === 'string')) return false
    if (calendar !== undefined && !(Array.isArray(calendar) && calendar.every(slot => isRecord(slot) && typeof slot.id === 'string' &&
      isDate(slot.scheduledAt) && isDate(slot.localDate) && isRecord(slot.occasion) && typeof slot.occasion.label === 'string'))) return false
    if (row.nextRun.reason !== undefined && typeof row.nextRun.reason !== 'string') return false
  }
  return true
}

const EFFORTS: readonly unknown[] = ['low', 'medium', 'high']

/** A template row the screen can draw: its words, its version and where it comes from. */
function isTemplate(row: unknown): row is RoutineTemplate {
  if (!isRecord(row)) return false
  const words = ['id', 'title', 'summary', 'recurrence', 'fits'].every((key) => typeof row[key] === 'string' && row[key] !== '')
  if (!words || !Number.isInteger(row.version) || (row.source !== 'hobkin' && row.source !== 'yours')) return false
  if (!isStringArray(row.goals) || !isStringArray(row.needs) || !EFFORTS.includes(row.effort)) return false
  return row.asks === null || typeof row.asks === 'string'
}

/** The templates in hobkin's answer to `routine.templates`, without a row the screen cannot draw. */
export function templatesFromHost(answer: unknown): RoutineTemplate[] {
  const rows = isRecord(answer) && Array.isArray(answer.templates) ? answer.templates : []
  return rows.filter(isTemplate)
}

/** Schedules and definition errors come from the snapshot, and the templates as hobkin listed them. History and memory stay unknown. */
export function routinesFromHost(snapshot: WireSnapshot, templates: RoutineTemplate[] = []): RoutinesData {
  const data: RoutinesData = {
    routines: [],
    errors: [],
    logs: {},
    memory: {},
    reports: {},
    running: {},
    changedAt: {},
    templates,
  }
  for (const error of Array.isArray(snapshot.errors) ? snapshot.errors : []) {
    if (isRecord(error) && typeof error.path === 'string' && typeof error.message === 'string') {
      data.errors.push({ path: error.path, message: error.message })
    }
  }
  const seen = new Set<string>()
  const zones = new Map<string, boolean>()
  for (const [index, row] of (Array.isArray(snapshot.schedules) ? snapshot.schedules : []).entries()) {
    // An integration's workflow is listed apart, in its own group (`Workflows.tsx`).
    if (isWorkflowRow(row)) continue
    if (isRoutine(row, zones) && !seen.has(row.id)) {
      data.routines.push(row)
      seen.add(row.id)
    } else {
      data.errors.push({
        path: isRecord(row) && typeof row.path === 'string' ? row.path : `Host routine ${index + 1}`,
        message: 'This routine has an invalid or unsupported definition for this screen.',
      })
    }
  }
  return data
}
