import { Check, GitCommitHorizontal, Hand, Inbox, RefreshCw, TriangleAlert, Wrench } from 'lucide-react'
import type { CSSProperties, ReactNode } from 'react'
import { Button } from '@/components/ui/button.tsx'
import { NO_VERDICT, type HeaderBadge, type HeaderFix } from './sidebar.ts'

/**
 * The assessment, when there is no more specific decision. Rated: Risky to
 * deploy or Safe to deploy, Critical beside it when something is, what hobkin does about a risky answer on its own
 * change, and why in a sentence under it. Under way: how far along it is, the badge filling as it goes, and what it is
 * doing. Failed: why, in plain words, and a way to try again. None: "Not reviewed", or "No deployment verdict" with why
 * under it and a way to run the review again. A change that merged says "Merged" beside it, whatever it says.
 * `rerun` runs the review again, null where it is not offered: a sample, a change that lands, or a run under way.
 */
export function Risk({ badge, merged, rerun, onOpenAction, hasDecision }: {
  hasDecision: boolean
  badge: HeaderBadge
  merged: boolean
  rerun: (() => void) | null
  /** Opens an Action Item by its id, or Action Items as a whole for null. */
  onOpenAction: (action: string | null) => void
}) {
  const landed = merged ? <MergedChip /> : null
  if (badge.kind === 'rated') {
    if (hasDecision && !badge.critical && !landed && !badge.fix && !badge.again) return null
    return (
      <div className="mt-2 flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-1.5">
          {!hasDecision ? (
            <span className="rv-risk" data-level={badge.deploy === 'risky' ? 'high' : 'safe'} title="The review's answer for the whole change">
              {badge.label}
            </span>
          ) : null}
          {badge.critical ? <span className="rv-risk rv-risk-critical">Critical</span> : null}
          {landed}
          {badge.fix?.opens ? <ActionItemButton action={badge.fix.opens.action} onOpen={onOpenAction} /> : null}
        </div>
        {badge.fix ? <FixLine fix={badge.fix} /> : null}
        {!hasDecision ? <p className="text-[13.5px] leading-snug text-pretty [overflow-wrap:anywhere]">{badge.why}</p> : null}
        {!hasDecision && badge.since ? <p className="text-[12.5px] leading-snug text-pretty text-muted-foreground [overflow-wrap:anywhere]">{badge.since}</p> : null}
        {badge.again ? <p className="text-[12.5px] text-muted-foreground">{badge.again}</p> : null}
      </div>
    )
  }
  if (badge.kind === 'reviewing') {
    const { percent } = badge
    return (
      <Status
        badge={
          <>
            <span className="rv-risk" data-level="none" data-progress={percent != null} style={percent != null ? ({ '--rv-progress': `${percent}%` } as CSSProperties) : undefined}>
              {badge.label}
            </span>
            {landed}
          </>
        }
      >
        {badge.now ? (
          <p className="flex min-w-0 text-[13px] text-muted-foreground">
            <span className="truncate" title={badge.now}>
              {badge.now}
            </span>
          </p>
        ) : null}
      </Status>
    )
  }
  if (badge.kind === 'failed') {
    return (
      <div className="mt-2 flex flex-col gap-1.5" role="status">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rv-risk gap-1.5" data-level="none">
            <TriangleAlert aria-hidden="true" className="size-3.5" />
            {badge.label}
          </span>
          {landed}
          {rerun ? <RunAgain label="Try again" onClick={rerun} /> : null}
        </div>
        <p className="text-[13.5px] leading-snug text-pretty text-bad-fg [overflow-wrap:anywhere]">{badge.reason}</p>
      </div>
    )
  }
  if (hasDecision && badge.label !== NO_VERDICT) return landed
  return (
    <Status
      badge={
        <>
          <span className="rv-risk" data-level="none">
            {badge.label}
          </span>
          {landed}
          {/* hobkin's own review gave no answer, as when its tests could not run: the user may run it again. */}
          {badge.label === NO_VERDICT && rerun ? <RunAgain label="Run again" onClick={rerun} /> : null}
        </>
      }
    >
      {/* Why, under the badge, so the badge stays one short line in the panel. */}
      {!hasDecision && badge.why ? <p className="text-[13.5px] leading-snug text-pretty text-muted-foreground [overflow-wrap:anywhere]">{badge.why}</p> : null}
    </Status>
  )
}

/** The way to run the review again, beside a badge that says it stopped or gave no answer. */
function RunAgain({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button size="sm" variant="outline" data-stop className="h-7 px-2.5 text-[13px]" onClick={onClick}>
      <RefreshCw />
      {label}
    </Button>
  )
}

const FIX_ICON = { fixing: Wrench, fixed: GitCommitHorizontal, waiting: Hand } as const

/** What hobkin does about a risky answer on its own change, right under the answer: fixing it with the round, fixed in a newer commit, or waiting on the user. */
function FixLine({ fix }: { fix: HeaderFix }) {
  const Icon = FIX_ICON[fix.state]
  return (
    <p className="flex min-w-0 items-start gap-1.5 text-[13.5px] leading-snug font-medium text-pretty [overflow-wrap:anywhere]" role="status">
      <Icon aria-hidden="true" className="mt-[3px] size-3.5 shrink-0 text-muted-foreground" />
      <span>{fix.words}</span>
    </p>
  )
}

/** Once the change is the user's, its Action Item is a click away, beside the answer as "Try again" is beside a failed one. */
function ActionItemButton({ action, onOpen }: { action: string | null; onOpen: (action: string | null) => void }) {
  return (
    <Button size="sm" variant="outline" data-stop className="h-7 px-2.5 text-[13px]" onClick={() => onOpen(action)}>
      <Inbox />
      Open in Action Items
    </Button>
  )
}

/** "Merged", beside the risk: calm, with the check of a change that is done. */
function MergedChip() {
  return (
    <span className="rv-risk gap-1.5" data-level="none">
      <Check aria-hidden="true" className="size-3.5 text-ok-fg" />
      Merged
    </span>
  )
}

/** A badge row, and what is said under it. */
function Status({ badge, children }: { badge: ReactNode; children?: ReactNode }) {
  return (
    <div className="mt-2 flex min-w-0 flex-col gap-1.5" role="status">
      <div className="flex flex-wrap items-center gap-1.5">{badge}</div>
      {children}
    </div>
  )
}
