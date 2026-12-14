import { ChevronRight, CircleHelp } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useStore } from 'zustand'
import type { ReviewStatus } from '#shared/review/status.ts'
import { Markdown } from '@/features/chat/markdown.ts'
import { useSession, useSessionStore } from '../state/context.tsx'
import { useModelRows } from '../story/use-model-checks.ts'
import { AskLink, InvestigationLink } from './AskLink.tsx'
import { startInvestigation, type AskReview } from './ask.ts'
import { investigationRevision, primaryDecision, unitInvestigationScope, type PrimaryDecision } from './investigate.ts'
import { InlineCode } from './InlineCode.tsx'
import { ModelChecks } from './ModelChecks.tsx'
import { ratingsOf, scoresLine } from './needs.ts'
import { panelSections } from './sections.ts'
import { ScoresLine } from './ScoresLine.tsx'
import type { UnitMatter, WhatMatters as Matters } from './sidebar.ts'

const HEADING = 'font-heading text-[12.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase'
/** How many units show before "more", so the panel stays short. */
const SHOWN = 4
const ACTION = 'rv-matter min-h-7 rounded-md px-2 font-heading text-[13px] font-semibold'

function DecisionBanner({ decision, ask }: { decision: PrimaryDecision; ask: AskReview | null }) {
  const store = useSessionStore()
  const ledger = useSession((session) => session.investigations)
  const { primaryAction: action, scope, evidenceTarget: target } = decision
  const entry = useStore(ledger, (state) => state.entries.findLast((attempt) => !attempt.stale && attempt.scopeKey === scope.key && attempt.actionId === action?.actionId))
  const viewEvidence = () => {
    const session = store.getState()
    if (!target) return
    if ('node' in target) session.reach(target.node)
    else {
      const step = session.view.stepOf[target.step]
      if (step != null) session.goTo(step)
    }
  }
  const inFlight = entry?.state === 'in-flight'
  const retry = entry?.state === 'cancelled' || entry?.state === 'failed'
  return (
    <section aria-label="Priority decision" data-verdict={decision.verdict} className="flex flex-col gap-1 rounded-lg border border-border bg-secondary/50 px-2.5 py-2">
      <h3 className={`font-heading text-[14px] font-semibold leading-snug ${decision.verdict === 'hold' ? 'text-warn-fg' : ''}`}>{decision.headline}</h3>
      <p className="text-[13px] leading-snug text-muted-foreground">{decision.observed}</p>
      {entry?.state === 'answered' ? <p role="status" className="text-xs text-muted-foreground">Sent to the review agent · not verified evidence</p> : null}
      {entry?.state === 'failed' ? <p role="status" className="text-xs text-muted-foreground">{entry.error}</p> : null}
      {entry?.state === 'cancelled' ? <p role="status" className="text-xs text-muted-foreground">Cancelled here; the agent may still receive it.</p> : null}
      <div className="-mx-1 flex flex-wrap items-center gap-1">
        {ask && action ? <button type="button" data-stop className={`${ACTION} bg-secondary`}
          onClick={() => inFlight ? ledger.getState().cancel(entry.request) : startInvestigation(store, scope, action.actionId, ask)}>
          {inFlight ? 'Cancel investigation' : retry ? `Retry · ${action.label}` : action.label}
        </button> : null}
        {target ? <button type="button" data-stop className={`${ACTION} text-muted-foreground`} onClick={viewEvidence}>View evidence</button> : null}
        {ask ? <InvestigationLink key={`${scope.revision}:${scope.key}`} scope={scope} ask={ask} /> : null}
      </div>
    </section>
  )
}

/**
 * Under the panel's header, the same on every step (the user, 2026-11-12: "Sidebar should be a constant explanation
 * of what this does. not long."): the five scores on one line (spec 058); then, in Free Roam only, since
 * the story's opening says it otherwise, what the change does, in three sentences at most; one line for each unit
 * that needs a look, its level and its claim, which goes to the step that tells it, with a quick link that asks hobkin
 * about it; and how many questions are open, which goes to the step of the first. The step itself is told on the
 * canvas. For a hobkin change, each TLA+ model and what TLC said of it at the reviewed head sits under what it does,
 * each opening its run.
 */
export function WhatMatters({ matters, ask, status }: { matters: Matters; ask: AskReview | null; status: ReviewStatus | null }) {
  const store = useSessionStore()
  const [whole, setWhole] = useState(false)
  const models = useModelRows()
  const mode = useSession((session) => session.mode)
  const review = useSession((session) => session.review)
  const steps = useSession((session) => session.view.story)
  const { head, base } = review.change
  const investigate = status?.stale || (status?.head && status.head !== head) || (status?.startsAt && status.startsAt !== base) ? null : ask
  const decision = useMemo(() => primaryDecision(review, matters, status, steps), [review, matters, status, steps])
  const assessment = status?.assessment?.state
  const underWay = status?.state === 'preparing' || assessment === 'queued' || assessment === 'running'
  const { yours, hobkins } = useMemo(() => ratingsOf(status, head), [status, head])
  const line = useMemo(() => scoresLine({ yours, hobkins, head, underWay }), [yours, hobkins, head, underWay])
  const { does, questions } = matters
  const shows = panelSections({ mode, does, notices: 0, notes: 0 })
  const units = whole ? matters.units : matters.units.slice(0, SHOWN)
  const go = (unit: UnitMatter) => {
    if (unit.step != null) store.getState().goTo(unit.step)
    else if (unit.node) store.getState().focusOn(unit.node)
  }

  return (
    <section aria-label="What matters" className="flex flex-col gap-2.5 border-t border-border px-4 pt-3 pb-3">
      {decision ? <DecisionBanner decision={decision} ask={investigate} /> : null}
      <ScoresLine line={line} />

      {shows.does && does ? (
        <div className="flex flex-col gap-1.5">
          <h3 className={HEADING}>What this change does</h3>
          <div className="text-[15px] leading-[1.55] text-pretty [overflow-wrap:anywhere]">
            <Markdown text={does} />
          </div>
        </div>
      ) : null}

      {models.length > 0 ? <ModelChecks rows={models} heading={HEADING} /> : null}

      {units.length > 0 ? (
        <div className="flex flex-col gap-0.5">
          <h3 className={HEADING}>Needs a look</h3>
          <ul className="-mx-2 flex flex-col">
            {units.map((unit) => {
              const where = unit.step != null ? `step ${unit.step + 1}` : unit.node ? 'its node' : null
              return (
                <li key={unit.key} className="flex items-center gap-0.5">
                  <button
                    type="button"
                    data-stop
                    disabled={!where}
                    title={where ? `${unit.text} (go to ${where})` : unit.text}
                    onClick={() => go(unit)}
                    className="rv-matter flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 text-left"
                  >
                    {/* A part that can break is marked, and a changed contract nothing shows working, short, its words whole
                        in its tooltip. The rest are worth a look, and say why in their own words. */}
                    {unit.level === 'high' ? (
                      <span className="rv-level shrink-0" data-level="high" data-critical={unit.critical}>
                        Breaks
                        {unit.critical ? <span className="sr-only">, and needs a fix</span> : null}
                      </span>
                    ) : unit.mark ? (
                      <span className="rv-level shrink-0" data-level="mid" title={unit.mark}>
                        Contract
                      </span>
                    ) : null}
                    <span className="min-w-0 flex-1 truncate text-[14px]">
                      <InlineCode text={unit.text} />
                    </span>
                  </button>
                  <AskLink iconOnly words={unit.asks} ask={ask} />
                  {investigate ? <InvestigationLink key={investigationRevision(review)} iconOnly scope={unitInvestigationScope(review, unit, steps)} ask={investigate} /> : null}
                </li>
              )
            })}
          </ul>
          {matters.units.length > SHOWN ? (
            <button type="button" data-stop onClick={() => setWhole((before) => !before)} className="self-start font-heading text-[13px] font-semibold text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
              {whole ? 'Show fewer' : `Show ${matters.units.length - SHOWN} more`}
            </button>
          ) : null}
        </div>
      ) : null}

      {questions.count > 0 ? (
        <button
          type="button"
          data-stop
          disabled={questions.step == null}
          onClick={() => questions.step != null && store.getState().goTo(questions.step)}
          className="rv-matter -mx-2 flex h-8 items-center gap-2 rounded-lg px-2 text-left"
        >
          <CircleHelp aria-hidden="true" className="size-4 shrink-0 text-sun-fg" />
          <span className="min-w-0 flex-1 truncate text-[14px]">{questions.count === 1 ? '1 open question' : `${questions.count} open questions`}</span>
          {questions.step != null ? (
            <span className="flex shrink-0 items-center gap-0.5 font-heading text-[12.5px] font-semibold text-muted-foreground">
              Step {questions.step + 1}
              <ChevronRight aria-hidden="true" className="size-3.5" />
            </span>
          ) : null}
        </button>
      ) : null}
    </section>
  )
}
