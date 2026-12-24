import { CalendarClock, Newspaper, Workflow, type LucideIcon } from 'lucide-react'
import { cn } from '@/lib/utils.ts'
import { kindOf, triageOf, type Report, type ReportKind, type Tone } from './report.ts'

/** Each tone in words, for the eye and for a screen reader. */
export const TONE_NAME: Record<Tone, string> = {
  critical: 'Critical',
  blocked: 'Blocked',
  useful: 'Useful',
  nothing: 'Nothing new',
  plain: 'Report',
}

/** The tones as the conversation colors its notices. */
export const TONE_FILL: Record<Tone, string> = {
  critical: 'bg-bad',
  blocked: 'bg-warn',
  useful: 'bg-ok',
  nothing: 'bg-border-strong',
  plain: 'bg-border-strong',
}

const TONE_RING: Record<Tone, string> = {
  critical: 'border-bad',
  blocked: 'border-warn',
  useful: 'border-ok',
  nothing: 'border-border-strong',
  plain: 'border-border-strong',
}

export const TONE_TEXT: Record<Tone, string> = {
  critical: 'text-bad-fg',
  blocked: 'text-warn-fg',
  useful: 'text-ok-fg',
  nothing: 'text-muted-foreground',
  plain: 'text-muted-foreground',
}

export const KIND_ICON: Record<ReportKind, LucideIcon> = { scheduled: CalendarClock, done: Workflow, 'catch-up': Newspaper }
export const KIND_NAME: Record<ReportKind, string> = { scheduled: 'Routine', done: 'Work done', 'catch-up': 'Catch-up' }

const OUTCOME_WORD: Record<string, string> = { failed: 'Failed', incomplete: 'Stopped early', interrupted: 'Interrupted', cancelled: 'Cancelled' }

/** What makes a report stand out in the list: a problem it found, or a run that went wrong. */
export function warningOf(report: Report): { word: string; tone: Tone } | null {
  const triage = triageOf(report)
  if (triage?.level === 'critical' || triage?.level === 'blocked') return { word: TONE_NAME[triage.level], tone: triage.level }
  const word = OUTCOME_WORD[report.outcome]
  return word ? { word, tone: report.outcome === 'failed' ? 'critical' : 'blocked' } : null
}

export function kindIconOf(report: Report): LucideIcon {
  return KIND_ICON[kindOf(report)]
}

/**
 * A report's mark in the list: a gold ball while it is unread, and nothing once it is read. A report that needs the
 * user has a red or orange ball instead, which reading empties to a ring. No word says so on screen, so a screen
 * reader is told.
 */
export function ReportMark({ warning, unread, className }: { warning: ReturnType<typeof warningOf>; unread: boolean; className?: string }) {
  return (
    <span className={cn('relative block size-[9px] shrink-0', className)}>
      {warning ? <span aria-hidden="true" className={cn('absolute inset-0 rounded-full border-2', TONE_RING[warning.tone])} /> : null}
      <span
        aria-hidden="true"
        className={cn(
          'absolute inset-0 rounded-full transition-[opacity,transform] duration-[220ms] ease-out',
          warning ? TONE_FILL[warning.tone] : 'bg-primary',
          unread ? 'scale-100 opacity-100' : 'scale-50 opacity-0',
        )}
      />
      <span className="sr-only">{[warning?.word, unread ? 'Unread' : null].filter(Boolean).join(', ')}</span>
    </span>
  )
}

/** A tone as a mark: filled while there is something unread to it. The Briefing draws it. */
export function ToneMark({ tone, unread, className }: { tone: Tone; unread: boolean; className?: string }) {
  const small = tone === 'nothing'
  return (
    <span className={cn('relative grid shrink-0 place-items-center', small ? 'size-[8px]' : 'size-[10px]', className)}>
      <span aria-hidden="true" className={cn('absolute inset-0 rounded-full border-[1.5px]', TONE_RING[tone])} />
      <span
        aria-hidden="true"
        className={cn(
          'absolute inset-0 rounded-full transition-[opacity,transform] duration-[220ms] ease-out',
          TONE_FILL[tone],
          unread ? 'scale-100 opacity-100' : 'scale-50 opacity-0',
        )}
      />
      <span className="sr-only">
        {TONE_NAME[tone]}
        {unread ? ', unread' : ''}
      </span>
    </span>
  )
}
