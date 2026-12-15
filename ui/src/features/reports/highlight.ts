import type { ChatMessage } from '#shared/protocol/snapshot.ts'
import { sha256 } from '#shared/review/sha256.ts'
import { summaryLine } from '@/lib/summary-line.ts'
import type { WaitingRow } from '../actions/items.ts'
import { readDigest, reportsByNotice } from '../chat/digest.ts'
import type { Dismissals } from '../home/dismissals.ts'
import type { Inbox } from './inbox.ts'
import { kindOf, plainLine, triageOf, type Report } from './report.ts'
import { timeOf } from './time.ts'

const DAY = 24 * 60 * 60_000
const words = (text: string) => plainLine(text).toLowerCase().replace(/[.!?]+$/, '')

interface Input {
  inbox: Inbox
  home: string | null
  now: number
  messages: readonly ChatMessage[]
  waiting: readonly WaitingRow[]
  dismissed: Readonly<Dismissals>
}

/** Match producer identities, never a routine's title. A digest can carry either the report or its original notice ID. */
function inChat(reports: Report[], messages: readonly ChatMessage[]) {
  const byNotice = reportsByNotice(reports)
  const told = new Set<string>()
  const include = (id: string) => {
    const report = byNotice.get(id)
    if (report) told.add(report.id)
  }
  for (const message of messages) {
    if (message.role === 'notice') {
      include(message.id)
      for (const line of readDigest(message)?.lines ?? []) {
        if (line.reportId) told.add(line.reportId)
        if (line.id) include(line.id)
      }
    } else if (message.role === 'assistant' && 'coveredReports' in message && Array.isArray(message.coveredReports)) {
      for (const id of message.coveredReports) if (typeof id === 'string') include(id)
    }
  }
  return told
}

/** Only the original, completed report can nominate a finding. A run failure is not a finding about the project. */
function finding(report: Report, now: number) {
  const at = timeOf(report.at)
  if (at === null || at > now || at <= now - DAY) return null
  const triage = triageOf(report)
  if (!triage?.message || (triage.level !== 'critical' && triage.level !== 'blocked')) return null
  if (kindOf(report) === 'catch-up') {
    // catch-up.mjs adds these for the historical backlog and for its automatic worker-failure tally.
    if (report.body.endsWith('These are historical reports, not verified current issues.')) return null
    if (triage.level === 'blocked' && report.body.includes('\n## Worker runs\n')) return null
  }
  const text = summaryLine(plainLine(triage.message))
  if (!text || text === '…') return null
  return { report, at, level: triage.level, text, key: words(text), next: triage.next && words(triage.next) }
}

/** A single quiet pointer, never another inbox. Reading, dismissing or delivering a finding quiets its repeats too. */
export function reportHighlight({ inbox, home, now, messages, waiting, dismissed }: Input) {
  const recent = inbox.reports.map(report => finding(report, now)).filter(row => row !== null)
  if (!recent.length) return null
  const told = inChat(recent.map(row => row.report), messages)
  const decisions = new Set<string>()
  const blockedRoutines = new Set<string>()
  for (const row of waiting) {
    const to = row.item?.answerTo
    if ((to?.kind === 'routine' || to?.kind === 'action') && typeof to.id === 'string') blockedRoutines.add(to.id)
    for (const text of [row.summary, row.question.question, row.question.tldr]) if (text) decisions.add(words(text))
  }
  // A dismissal clears the slot, not just the top row of a queue. New findings can still appear.
  const prefix = `report-highlight:${sha256(home ?? '')}:`
  let since = now - DAY
  for (const [id, at] of Object.entries(dismissed)) if (id.startsWith(prefix)) since = Math.max(since, at)
  const quiet = new Set(decisions)
  for (const { report, key } of recent) {
    // Coverage clears the source's mark but doesn't mean anyone saw the catch-up.
    const seen = inbox.read.has(report.id) && report.readState !== 'caught-up'
    if (seen || told.has(report.id) || dismissed[`problem:${report.id}`] || dismissed[prefix + report.id]) quiet.add(key)
  }
  const best = recent
    .filter(({ report, at, key, next, level }) => at > since && !inbox.read.has(report.id) && !quiet.has(key) && !(next && decisions.has(next))
      && !(level === 'blocked' && report.scheduleId && blockedRoutines.has(report.scheduleId)))
    .sort((a, b) => a.level === b.level ? b.at - a.at : a.level === 'critical' ? -1 : 1)[0]
  return best ? { report: best.report, at: best.at, text: best.text, level: best.level, dismissId: prefix + best.report.id } : null
}
