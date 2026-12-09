import { isReminderRequest, matchesReminderReceipt, type ReminderReceipt, type ReminderRequest, type ReminderRow } from 'hobkin/src/cli/reminder-window-contract.mjs'
import type { ReminderOccurrence } from '#shared/protocol/reminders.ts'
import { isNothingNewReport } from '#shared/reports/nothing-new.ts'
import { reminderState, resolveReminder, sameReminderOccurrence } from './reminders.ts'
import type { UiDriveResult } from './ui-drive.ts'

export interface ReminderSeat {
  home: string
  dataRoot: string
  epoch: string
  reportAvailable: (id: string) => boolean
}
/** Match the published inbox admission; the Reports adapter independently proves the native reader. */
export function reminderReportAvailable(rows: unknown, id: string): boolean {
  if (!Array.isArray(rows)) return false
  const matches = rows.filter(row => row && row.id === id)
  if (matches.length !== 1) return false
  const row = matches[0]
  return typeof row.title === 'string' && typeof row.body === 'string' && typeof row.outcome === 'string' &&
    (row.at === undefined || typeof row.at === 'string') && (row.scheduleId === undefined || typeof row.scheduleId === 'string') &&
    (row.category === undefined || typeof row.category === 'string') && !isNothingNewReport(row)
}
export type ReminderCode = 'invalid' | 'forbidden' | 'unauthorized' | 'unavailable' | 'stale' | 'not-found' | 'cancelled' | 'unconfirmed'
export type ReminderResult = ReminderReceipt | {ok:false;code:ReminderCode}
export const reminderFailure = (code: ReminderCode): ReminderResult => ({ok:false,code})
const sameSeat = (a: ReminderSeat, b: ReminderSeat | null): b is ReminderSeat => !!b && a.home === b.home && a.dataRoot === b.dataRoot && a.epoch === b.epoch
const row = (entry: ReminderOccurrence, seat: ReminderSeat): ReminderRow => ({id:entry.id,title:entry.title,dueAt:entry.dueAt,deliveredAt:entry.deliveredAt,status:entry.status,resolvedAt:entry.resolvedAt,supportingReport:seat.reportAvailable(entry.id) ? entry.id : null})

/** Approval is host-owned; no request argument can stand in for the native answer. */
interface ReminderOptions {
  capture: () => ReminderSeat | null
  confirm?: (prompt: string, signal: AbortSignal) => Promise<boolean>
  changed: () => void
  openReport: (home: string, id: string) => Promise<UiDriveResult>
}

export class ReminderOperator {
  private readonly options: ReminderOptions
  constructor(options: ReminderOptions) { this.options = options }

  async run(action: ReminderRequest, admitted: ReminderSeat, signal: AbortSignal): Promise<ReminderResult> {
    const capture = () => {
      const current = this.options.capture()
      return !signal.aborted && sameSeat(admitted,current) ? current : null
    }
    if (!isReminderRequest(action)) return reminderFailure('invalid')
    const current = capture()
    if (!current) return reminderFailure('stale')
    const entries = reminderState(current.dataRoot).entries.filter(entry => Date.parse(entry.deliveredAt) <= Date.now())
    if (action.op === 'list') return {ok:true,home:current.home,rows:entries.map(entry=>row(entry,current))}
    const before = entries.find(entry => entry.id === action.id)
    if (!before) return reminderFailure('not-found')
    const stillCurrent = () => {
      const seat = capture()
      if (!seat) return null
      const occurrence = reminderState(seat.dataRoot).entries.find(entry => entry.id === action.id)
      return occurrence && sameReminderOccurrence(occurrence,before) ? {seat,occurrence} : null
    }
    if (action.op === 'open') {
      if (!current.reportAvailable(before.id)) return reminderFailure('unavailable')
      const opened = await this.options.openReport(current.home,before.id)
      const now = stillCurrent()
      if (!now) return reminderFailure('stale')
      if (!opened.ok || opened.home !== now.seat.home || !now.seat.reportAvailable(before.id)) return reminderFailure('unavailable')
      const result: unknown = {ok:true,home:current.home,report:opened.view}
      return matchesReminderReceipt(action,result,current.home) ? result : reminderFailure('unconfirmed')
    }
    const requested = action.op
    const receipt = (entry: ReminderOccurrence, seat: ReminderSeat, result: 'already-resolved'|'resolved'): ReminderResult => ({ok:true,home:seat.home,occurrence:row(entry,seat),requested,result})
    if (before.status !== 'pending-confirmation') return receipt(before,current,'already-resolved')
    if (!this.options.confirm) return reminderFailure('unavailable')
    // The stable identity and date are plain text, independent of the user-provided title.
    const verb = action.op === 'done' ? 'Done' : 'Dismissed'
    const prompt = `Record this reminder as ${verb}?\n\nHome: ${current.home}\nOccurrence: ${before.id}\nDue: ${before.dueAt}\nTitle: ${JSON.stringify(before.title)}\n\nApprove only if this is your own choice.`
    if (!await this.options.confirm(prompt, signal)) return reminderFailure('cancelled')
    const now = stillCurrent()
    if (!now) return reminderFailure('stale')
    if (now.occurrence.status !== 'pending-confirmation') return receipt(now.occurrence, now.seat,'already-resolved')
    const resolved = resolveReminder(now.seat.dataRoot,before.id,action.op === 'done' ? 'done' : 'dismissed',before)
    this.options.changed()
    return receipt(resolved,now.seat,'resolved')
  }
}
