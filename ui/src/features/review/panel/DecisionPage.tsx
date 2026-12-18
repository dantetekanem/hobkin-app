import { ArrowRight } from 'lucide-react'
import { useMemo } from 'react'
import type { ChangeAssessment } from '#shared/review/assessment.ts'
import type { ReviewStatus } from '#shared/review/status.ts'
import { openReviewActions } from '../keys.ts'
import { useSession, useSessionStore } from '../state/context.tsx'
import { BriefWindow } from '../story/BriefWindow.tsx'
import type { AskReview } from './ask.ts'
import { briefContext, purpose, reviewIdentity, traceStep } from './brief.ts'
import { Defense } from './Defense.tsx'
import { defense, graphReading } from './defense.ts'
import { openEvidenceNode } from './open-evidence.ts'
import { InlineCode } from './InlineCode.tsx'
import { differentRange, type PrimaryDecision } from './investigate.ts'
import type { WhatMatters } from './sidebar.ts'
import { DecisionActions } from './WhatMatters.tsx'

/** Keep the rest of a long observation accessible without cutting off a qualification invisibly. */
function Excerpt({ text }: { text: string }) {
  if (text.length <= 180) return <InlineCode text={text} />
  const end = Math.max(text.lastIndexOf(' ', 156), 100)
  return (
    <details className="group">
      <summary className="cursor-pointer">
        <span className="group-open:hidden"><InlineCode text={text.slice(0, end)} />… </span>
        <span className="text-sm font-medium underline underline-offset-2 group-open:hidden">Read more</span>
        <span className="hidden text-sm font-medium group-open:inline">Show less</span>
      </summary>
      <InlineCode text={text} />
    </details>
  )
}

/** The opening spends no step visits on the reader's behalf. All departures use the normal review commands. */
export function DecisionPage({ matters, status, assessment, graph, decision, ask, left, right = 0, room = 1480 }: {
  assessment?: ChangeAssessment | null
  graph?: ReturnType<typeof graphReading>
  matters: WhatMatters
  status: ReviewStatus | null
  decision: PrimaryDecision | null
  ask: AskReview | null
  left: number
  right?: number
  room?: number
}) {
  const store = useSessionStore()
  const review = useSession((session) => session.review)
  const steps = useSession((session) => session.view.story)
  const context = useMemo(() => briefContext(review, matters, steps), [review, matters, steps])
  const historical = differentRange(review, status)
  const identity = reviewIdentity(review, status)
  const title = review.change.title || context.request
  const excerpt = context.request !== title ? context.request : purpose(review.change.description)
  const described = useSession((session) => session.description)
  const risks = matters.units.filter((unit) => unit.level === 'high' && decision?.scope.key !== `unit:${unit.key}`)
  const walk = useSession((session) => session.walk.steps)
  const first = walk.findIndex((step) => step.kind === 'walk')
  const graphOnly = useMemo(() => graph === undefined ? graphReading(review, steps, status, assessment, first !== -1) : graph,
    [graph, review, steps, status, assessment, first])
  const plan = useMemo(() => graphOnly?.plan ?? defense(review, steps, status, assessment), [graphOnly, review, steps, status, assessment])
  const example = graphOnly?.example
  const target = decision?.evidenceTarget
  const related = target && 'node' in target && target.node === example?.test?.node.id ? null : example?.test
  const jump = (index: number) => traceStep(store, index)

  return (
    <BriefWindow label="Review brief" verdict={decision?.verdict ?? 'unknown'} left={left} right={right} room={room}>
      <div className="rv-step-body">
        <div className="rv-step-eyebrow">
          <span>{walk.length > 1 ? `Step 1 of ${walk.length}` : 'Brief'}</span>
          <span>{identity.kind}</span>
        </div>
        {historical ? <p className="text-warn-fg">Historical comparison. Don’t use its results for the current change.</p> : null}
        <div role="heading" aria-level={2} className="rv-step-claim">
          <Excerpt text={title} />
        </div>
        {review.change.description?.trim() ? (
          <div className="text-[15px] leading-relaxed">
            <button type="button" className="font-semibold underline underline-offset-4 hover:text-sun-fg"
              aria-expanded={described} onClick={() => store.getState().toggleDescription()}>
              {identity.description} <span aria-hidden>→</span>
            </button>
            {excerpt && excerpt !== title ? <> <Excerpt text={excerpt} /></> : null}
          </div>
        ) : <p className="text-sm text-muted-foreground">{identity.missing}</p>}
        {graphOnly ? (
          <section className="flex flex-col gap-1 text-[15px] leading-relaxed">
            <strong className="font-semibold">{status?.assessment?.state === 'running' || status?.assessment?.state === 'queued'
              ? 'AI review pending' : 'No AI review for this revision'}</strong>
            {example ? <>
              <p><strong>From the code · </strong><code>{example.node.title}</code><br /><InlineCode text={example.fact.plain ?? example.fact.text} /></p>
              {example.fact.contrast ? <p><InlineCode text={example.fact.contrast} /></p> : null}
              <button type="button" className="self-start text-left text-sm underline underline-offset-4 [overflow-wrap:anywhere]"
                onClick={() => openEvidenceNode(store, example.node.id, 'source')}>{example.location}</button>
              {related ? <p>Related test: {related.node.title} · {related.result}.{' '}
                <button type="button" className="underline underline-offset-4"
                  onClick={() => openEvidenceNode(store, related.node.id)}>Open test</button>
              </p> : null}
            </> : null}
          </section>
        ) : null}
        {!graphOnly && context.change && context.change !== title && context.change !== excerpt && context.change !== decision?.observed ? (
          <div className="text-[16px] leading-relaxed text-pretty">
            {!context.change.startsWith('Author’s description:') ? <strong className="font-semibold">Implementation: </strong> : null}
            <Excerpt text={context.change} />
          </div>
        ) : null}
        <div className="rv-reader-decision">
          {decision?.ratingRules ? (
            <details>
              <summary className="cursor-pointer font-heading text-[17px] leading-snug font-semibold">{decision.headline}</summary>
              <ul className="my-2 flex flex-col gap-1 text-sm text-muted-foreground">
                {decision.ratingRules.map((rule, index) => <li key={index}><InlineCode text={rule} /></li>)}
              </ul>
            </details>
          ) : (
            <div className={`font-heading text-[17px] leading-snug font-semibold ${decision?.verdict === 'hold' ? 'text-warn-fg' : ''}`}>
              <Excerpt text={decision?.headline ?? 'No decision yet'} />
            </div>
          )}
          <div className="text-[15px] leading-relaxed text-pretty"><InlineCode text={decision?.observed ?? 'There is no assessment for this revision. Check the evidence before deciding.'} /></div>
          {decision?.nextCheck ? (
            <div className="text-[15px] leading-relaxed text-pretty"><strong className="font-semibold">{decision.primaryAction?.actionId === 'test-error' ? 'Still unverified: ' : 'Next check: '}</strong><InlineCode text={decision.nextCheck} /></div>
          ) : null}
          {decision ? <DecisionActions decision={decision} ask={historical ? null : ask} /> : null}
        </div>
        {risks.length > 0 && !historical ? (
          <details className="rv-reader-extra" open={risks.some(risk => risk.critical) || undefined}>
            <summary>{risks.length} other {risks.length === 1 ? 'risk' : 'risks'} in this comparison</summary>
            <ul>{risks.map(risk => (
              <li key={risk.key}>
                {risk.node || risk.step != null ? (
                  <button type="button" className="py-1 text-left text-foreground hover:underline"
                    onClick={() => risk.step != null ? jump(risk.step) : risk.node && store.getState().reach(risk.node)}>
                    <InlineCode text={risk.text} /> <span aria-hidden>→</span>
                  </button>
                ) : <InlineCode text={risk.text} />}
              </li>
            ))}</ul>
          </details>
        ) : null}
        <div className="rv-reader-foot">
          <details key={review.snapshot} className="rv-reader-extra">
            <summary>Sources and checks</summary>
            <Defense plan={plan} />
          </details>
          {first > 0 ? (
            <button type="button" className="rv-reader-next" onClick={() => store.getState().walkTo(first)}>
              Walk through the change <ArrowRight aria-hidden size={16} />
            </button>
          ) : (
            <button type="button" className="rv-reader-next" onClick={event => openReviewActions(event.currentTarget)}>
              Review actions <ArrowRight aria-hidden size={16} />
            </button>
          )}
        </div>
      </div>
    </BriefWindow>
  )
}
