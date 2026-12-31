import { useMemo, type ReactNode } from 'react'
import type { ReviewStatus } from '#shared/review/status.ts'
import { Markdown } from '@/features/chat/markdown.ts'
import { reviewMemory, useReviewMemory, useSession, useSessionStore } from '../state/context.tsx'
import type { ModelRow } from '../story/node-models.ts'
import { awayFrom } from '../story/pager.ts'
import { InvestigationButton, InvestigationLink } from './AskLink.tsx'
import { draftSafetyComment, safetyDraftAction, type AskReview } from './ask.ts'
import { briefSource, traceStep } from './brief.ts'
import { MAX_GUIDE_STEPS } from './defense.ts'
import { InlineCode } from './InlineCode.tsx'
import { differentRange, safetyCheck, safetyScope, unitInvestigationScope, type PrimaryDecision } from './investigate.ts'
import { ModelChecks } from './ModelChecks.tsx'
import { ratingsOf, scoresLine } from './needs.ts'
import { openEvidenceNode } from './open-evidence.ts'
import { panelSections } from './sections.ts'
import { ScoresLine } from './ScoresLine.tsx'
import type { WhatMatters as Matters } from './sidebar.ts'

const HEADING = 'font-heading text-[12.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase'
const ACTION = 'rv-matter min-h-7 rounded-md px-2 py-1 text-left font-heading text-[13px] font-semibold'

function SafetyComment({ decision, onFollow }: { decision: PrimaryDecision; onFollow?: () => void }) {
  const store = useSessionStore()
  const review = useSession((session) => session.review)
  const notes = useSession(session => session.notes)
  const editing = useSession((session) => session.editor != null)
  const draft = useReviewMemory((memory) => memory.of(review).draft)
  if (editing) return <p role="status" className="px-2 py-1 text-[13px] text-muted-foreground">Editing a draft. Nothing posted.</p>
  const action = safetyDraftAction(review, decision, draft, notes)
  if (action?.existing && onFollow) return null // The dialog already offers Edit on that note.
  if (!action) return draft ? <p className="px-2 text-[13px] text-muted-foreground">Finish your current draft before starting another.</p> : null
  return (
    <button type="button" data-stop className={`${ACTION} bg-secondary`} onClick={() => { if (draftSafetyComment(store, reviewMemory, decision)) onFollow?.() }}>
      {action.label}
    </button>
  )
}

export function DecisionActions({ decision, ask, proofListed, onFollow }: { decision: PrimaryDecision; ask: AskReview | null; proofListed?: boolean; onFollow?: () => void }) {
  const store = useSessionStore()
  const { primaryAction: action, scope, evidenceTarget: target } = decision
  const node = useSession((session) => target && 'node' in target ? session.nodeOf.get(target.node) : null)
  const step = useSession((session) => target && 'step' in target ? session.view.stepOf[target.step] : null)
  const editing = useSession((session) => session.editor != null)
  const held = decision.verdict === 'hold'
  return (
    <div className="-mx-2 flex flex-wrap items-start gap-1">
      {node ? (
        <button type="button" data-stop disabled={editing} className={ACTION} onClick={() => { onFollow?.(); openEvidenceNode(store, node.id) }}>
          Open {node.kind}{node.kind === 'test' && !decision.observed.includes(node.title) && !decision.nextCheck?.includes(node.title) ? <>: <InlineCode text={node.title} /></> : null}
        </button>
      ) : target && 'run' in target && !proofListed ? (
        <button type="button" data-stop data-proof-from="decision" className={ACTION} onClick={() => { onFollow?.(); store.getState().openProof(target.run, 'decision') }}>Open proof</button>
      ) : step != null ? (
        <button type="button" data-stop className={ACTION} onClick={() => { onFollow?.(); traceStep(store, step) }}>Open step</button>
      ) : null}
      {held ? <SafetyComment decision={decision} onFollow={onFollow} /> : null}
      {ask && held && !onFollow ? <InvestigationButton scope={safetyScope(decision)} ask={ask} action={safetyCheck.id} label={safetyCheck.label} /> : null}
      {ask && action ? <InvestigationButton scope={scope} ask={ask} action={action.actionId} label={`Ask agent: ${action.label}`} /> : null}
      {ask && !onFollow ? <InvestigationLink key={`${scope.revision}:${scope.key}`} scope={scope} ask={ask} /> : null}
    </div>
  )
}

/** Show the same stops as the pager, never an inventory of graph nodes. A detour
 * can return to its remembered step; it cannot acquire a new number. */
function BriefContents() {
  const store = useSessionStore()
  const { steps, index } = useSession(session => session.walk)
  const aside = useSession(session => awayFrom(session.story) || briefSource(session) === 'reference')
  if (steps.length < 2 || steps[0]?.kind !== 'outcome') return null
  // Show every stop in a guided review (up to 15). Longer authored walkthroughs keep their pager
  // and list only the decision and nearby destinations here.
  const stops = steps.length <= MAX_GUIDE_STEPS ? steps.map((_, at) => at)
    : [0, ...[index - 1, index, index + 1].filter(at => at > 0 && at < steps.length)]
  return (
    <nav aria-label="In this brief" className="rv-guide">
      <h3 className={HEADING}>In this brief</h3>
      <ol>
        {stops.map(at => {
          const step = steps[at]!
          const current = at === index
          const name = at === 0 ? 'Decision' : step.title
          return (
            <li key={step.id}>
              <button type="button" data-guide-stop={at} aria-current={current && !aside ? 'step' : undefined}
                onClick={(event) => {
                  // Hand the arrow keys back to the walk. A focused sidebar button would pin the panel over the graph.
                  event.currentTarget.closest<HTMLElement>('[data-rv-root]')?.focus({ preventScroll: true })
                  const state = store.getState()
                  if (state.code) state.closeCode()
                  store.getState().walkTo(at)
                }}>
                <span>{at + 1}</span>
                <span>{current && aside ? 'Return to: ' : null}<InlineCode text={name} /></span>
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}

/** On the opening, the main page already gives the decision and its actions. Keep the checks in the same place. */
export function WhatMatters({ matters, ask, status, decision, models, checks, brief }: {
  matters: Matters
  ask: AskReview | null
  status: ReviewStatus | null
  decision: PrimaryDecision | null
  models: readonly ModelRow[]
  checks?: ReactNode
  brief?: boolean
}) {
  const store = useSessionStore()
  const mode = useSession((session) => session.mode)
  const review = useSession((session) => session.review)
  const steps = useSession((session) => session.view.story)
  const { head } = review.change
  const historical = differentRange(review, status)
  const { yours, hobkins } = useMemo(() => ratingsOf(status, head), [status, head])
  const line = useMemo(() => scoresLine({ yours, hobkins, head, underWay: false }), [yours, hobkins, head])
  const { does } = matters
  const shows = panelSections({ mode, does, notices: 0, notes: 0 })
  const risks = brief || historical ? [] : matters.units.filter(unit => unit.level === 'high' && decision?.scope.key !== `unit:${unit.key}`)
  const target = decision?.evidenceTarget
  const proofListed = target && 'run' in target && models.some(model => model.run === target.run)

  return (
    <section aria-label="What matters" className="flex flex-col gap-3 border-t border-border px-4 py-3 [overflow-wrap:anywhere]">
      {mode === 'story' ? <BriefContents /> : null}
      {!brief && decision ? (
        <section aria-label="Priority decision" data-verdict={decision.verdict} className="flex flex-col gap-1.5">
          <h3 className={`font-heading text-[15px] font-semibold leading-snug ${decision.verdict === 'hold' ? 'text-warn-fg' : ''}`}><InlineCode text={decision.headline} /></h3>
          <p className="text-sm leading-snug"><InlineCode text={decision.observed} /></p>
          {decision.nextCheck ? <p className="text-sm leading-snug"><strong className="font-semibold">{decision.primaryAction?.actionId === 'test-error' ? 'Still unverified: ' : 'Next check: '}</strong><InlineCode text={decision.nextCheck} /></p> : null}
          {!historical ? <DecisionActions decision={decision} ask={ask} proofListed={!!proofListed} /> : null}
        </section>
      ) : null}
      {checks}
      {models.length > 0 && models.every(model => model.tone === 'ok' && !model.run) ? (
        <details>
          <summary className="cursor-pointer font-heading text-sm font-medium">TLA+ · {models.length} {models.length === 1 ? 'model holds' : 'models hold'} in this comparison</summary>
          <ModelChecks rows={models} heading={HEADING} />
        </details>
      ) : models.length > 0 ? <ModelChecks rows={models} heading={HEADING} /> : null}
      {shows.does && does ? (
        <div className="flex flex-col gap-1.5">
          <h3 className={HEADING}>What this change does</h3>
          <div className="text-sm leading-normal text-pretty"><Markdown text={does} /></div>
        </div>
      ) : null}
      {risks.length || !line.quiet ? (
        <details>
          <summary className="cursor-pointer font-heading text-sm font-medium">{risks.length ? `${risks.length} other ${risks.length === 1 ? 'risk' : 'risks'} in this comparison` : 'Review scores'}</summary>
          {risks.length ? (
            <ul aria-label="High risks" className="mt-2 flex flex-col gap-1 text-sm">
              {risks.map(unit => {
                const { node, step } = unit
                const open = step != null ? () => traceStep(store, step) : node ? () => openEvidenceNode(store, node) : null
                const title = <><strong className="font-semibold text-warn-fg">{unit.critical ? 'Critical' : 'Risk'}: </strong><InlineCode text={unit.text} /></>
                return (
                  <li key={unit.key}>
                    {open ? (
                      <button type="button" data-stop className="rv-matter -mx-2 rounded-md px-2 py-1 text-left" onClick={open}>
                        {title}
                        <span className="mt-1 block font-heading text-[13px] font-semibold underline underline-offset-2">
                          {step != null ? 'Review risk' : 'Show on graph'} <span aria-hidden>→</span>
                        </span>
                      </button>
                    ) : title}
                    {ask ? <InvestigationButton scope={unitInvestigationScope(review, unit, steps)} ask={ask} action={safetyCheck.id} label={safetyCheck.label} /> : null}
                  </li>
                )
              })}
            </ul>
          ) : null}
          {!line.quiet ? <div className="mt-2"><ScoresLine line={line} /></div> : null}
        </details>
      ) : null}
    </section>
  )
}
