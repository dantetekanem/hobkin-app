import { ArrowRight } from 'lucide-react'
import { useMemo } from 'react'
import type { ChangeAssessment } from '#shared/review/assessment.ts'
import type { ReviewStatus } from '#shared/review/status.ts'
import { openReviewActions } from '../keys.ts'
import { useSession, useSessionStore } from '../state/context.tsx'
import { BriefWindow } from '../story/BriefWindow.tsx'
import type { AskReview } from './ask.ts'
import { InvestigationButton } from './AskLink.tsx'
import { comparisonOf, type Comparison } from './comparison.ts'
import { TryExample } from './TryExample.tsx'
import { briefContext, purpose, reviewIdentity, traceStep } from './brief.ts'
import { Defense } from './Defense.tsx'
import * as reading from './defense.ts'
import { openEvidenceNode } from './open-evidence.ts'
import { InlineCode } from './InlineCode.tsx'
import * as investigations from './investigate.ts'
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

/** The first row is the distinguishing input. Keep that story fixed while the reader
 * tries alternatives. Even an older host can supply the two values without page prose. */
function explainRule(rule: Comparison | null, tiedToTest: boolean): { context?: string; example?: string } | undefined {
  if (rule?.kind !== 'rule') return
  if (rule.summary) return { example: rule.summary }
  const first = rule.choices[0]
  if (!first || !tiedToTest || !/^"(true|false|[01])"$/.test(first.input) ||
      !['Off', 'On'].includes(first.before) || !['Off', 'On'].includes(first.after) || first.before === first.after) return
  const stored = first.input.slice(1, -1)
  const when = `When “${rule.subject}” is saved as the text “${stored}”`
  const before = first.before.toLowerCase(), after = first.after.toLowerCase()
  // Only say the two formats now agree if we also evaluated the unchanged boolean.
  if ((stored === 'true' || stored === 'false') && rule.choices.some(row =>
    row.input === stored && row.before === first.after && row.after === first.after)) {
    return {
      context: `The old rule read the boolean ${stored} as ${after} but the text “${stored}” as ${before}. The new rule reads both as ${after}.`,
      example: rule.expectation && `${when}, ${rule.expectation.replace(/^The /, 'the ')}`,
    }
  }
  const contrast = `${when}, the old rule reads it as ${before}. The new rule reads it as ${after}.`
  return { example: rule.expectation ? `${contrast} ${rule.expectation}` : contrast }
}

/** The opening spends no step visits on the reader's behalf. All departures use the normal review commands. */
export function DecisionPage({ matters, status, assessment, graph, decision, ask, left, right = 0, room = 1480 }: {
  assessment?: ChangeAssessment | null
  graph?: ReturnType<typeof reading.graphReading>
  matters: WhatMatters
  status: ReviewStatus | null
  decision: investigations.PrimaryDecision | null
  ask: AskReview | null
  left: number
  right?: number
  room?: number
}) {
  const store = useSessionStore()
  const review = useSession((session) => session.review)
  const steps = useSession((session) => session.view.story)
  const context = useMemo(() => briefContext(review, matters, steps), [review, matters, steps])
  const historical = investigations.differentRange(review, status)
  const identity = reviewIdentity(review, status)
  const title = review.change.title || context.request
  const excerpt = context.request !== title ? context.request : purpose(review.change.description)
  const described = useSession((session) => session.description)
  const risks = matters.units.filter((unit) => unit.level === 'high' && decision?.scope.key !== `unit:${unit.key}`)
  const walk = useSession((session) => session.walk.steps)
  const first = walk.findIndex((step) => step.kind === 'walk')
  const graphOnly = useMemo(() => graph === undefined ? reading.graphReading(review, steps, status, assessment, first !== -1) : graph,
    [graph, review, steps, status, assessment, first])
  const plan = useMemo(() => graphOnly?.plan ?? reading.defense(review, steps, status, assessment), [graphOnly, review, steps, status, assessment])
  const example = graphOnly?.example
  const target = decision?.evidenceTarget
  const targetId = target && 'node' in target ? target.node : undefined
  const related = targetId === example?.test?.node.id ? null : example?.test
  // During a deferred window reload the lazy screen can meet older helpers. An optional
  // example must never prevent the review from linking or offer an action the agent can't handle.
  const opening = useMemo(() => graphOnly ? null : reading.reviewOpening?.(review, plan, assessment, decision) ?? null,
    [graphOnly, review, plan, assessment, decision])
  const comparison = useMemo(() => comparisonOf(review, plan, opening, assessment), [review, plan, opening, assessment])
  const test = opening?.example
  // Keep the identity and purpose stable. An example illustrates the change; it is not its title.
  const sameRule = comparison?.kind === 'rule' && test && plan.facts.get(test.node.id)?.some(fact => fact.comparison === comparison)
  const illustration = explainRule(comparison, !!sameRule)
  const mechanism = context.change && opening?.answer.includes(context.change) ? context.mechanism : context.change
  const repeatsTitle = excerpt?.replace(/^Bumps /, 'Bump ').replace(/\.$/, '') === title.replace(/\.$/, '')
  const intent = review.change.description?.trim() && excerpt && !repeatsTitle && !opening?.answer.includes(excerpt) ? excerpt : null
  const detail = illustration?.context ?? (!graphOnly && (!illustration || context.step != null) && mechanism && mechanism !== title &&
    mechanism !== intent && mechanism !== decision?.observed && !opening?.answer.includes(mechanism)
    ? mechanism : null)
  const editing = useSession(session => !!session.editor)
  const request = !comparison && ask && !historical && !editing ? investigations.comparisonScope?.(review) : null
  const sameCase = test && test.node.id === targetId ? `“${test.node.title}”` : null
  const nextCheck = sameCase && decision?.nextCheck
    ? decision.nextCheck === sameCase ? null : decision.nextCheck.replace(`Verify ${sameCase}`, 'Verify this example')
    : decision?.nextCheck
  const jump = (index: number) => traceStep(store, index)
  const description = review.change.description?.trim() ? (
    <button type="button" className="font-semibold underline underline-offset-4 hover:text-sun-fg"
      aria-expanded={described} onClick={() => store.getState().toggleDescription()}>
      {identity.description} <span aria-hidden>→</span>
    </button>
  ) : <span className="text-sm text-muted-foreground">{identity.missing}</span>

  return (
    <BriefWindow label="Review brief" verdict={decision?.verdict ?? 'unknown'} left={left} right={right} room={room}>
      <div className="rv-step-body">
        <div className="rv-step-eyebrow">
          <span>{walk.length > 1 ? `Step 1 of ${walk.length}` : 'Brief'}</span>
          <span>{identity.kind} · {description}</span>
        </div>
        {historical ? <p className="text-warn-fg">Historical comparison. Don’t use its results for the current change.</p> : null}
        <div className="grid gap-2">
          <div role="heading" aria-level={2} className="rv-step-claim">
            <Excerpt text={title} />
          </div>
          {intent ? <div className="text-pretty"><Excerpt text={intent} /></div> : null}
          {detail ? <div className="text-pretty"><Excerpt text={detail} /></div> : null}
        </div>
        {opening || illustration ? <div className="grid gap-1.5">
          {opening?.question && !sameRule ? <p className="font-semibold">{opening.question}</p> : null}
          {opening && !test ? <p><strong className="font-semibold">AI review: </strong><InlineCode text={opening.answer} /></p> : null}
          {illustration?.example ? <p className="text-pretty"><strong className="font-semibold">Example: </strong>{illustration.example}</p> : null}
          {test ? (
            <div className="grid gap-1">
              {!(sameRule && illustration && comparison.expectation) ? <p><strong className="font-semibold">Test expectation: </strong>“{test.node.title}”</p> : null}
              <div className="flex flex-wrap items-baseline gap-x-3 text-sm text-muted-foreground">
                {comparison?.kind !== 'recorded' ? <span className={test.node.runnerError || test.node.status === 'failed' ? 'text-warn-fg' : ''}>{test.result}</span> : null}
                {test.node.id !== targetId ? (
                  <button type="button" data-stop data-review-reference={test.node.id} disabled={editing}
                    className="font-medium text-foreground underline underline-offset-4 hover:text-sun-fg"
                    title={test.node.subtitle} onClick={() => openEvidenceNode(store, test.node.id)}>Open example</button>
                ) : null}
              </div>
            </div>
          ) : null}
        </div> : null}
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
        {comparison ? <TryExample comparison={comparison} partial={plan.partial} /> : null}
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
          {decision && nextCheck ? (
            <div className="text-[15px] leading-relaxed text-pretty"><strong className="font-semibold">{decision.primaryAction?.actionId === 'test-error' ? 'Still unverified: ' : 'Next check: '}</strong><InlineCode text={nextCheck} /></div>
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
          {request && ask ? (
            <InvestigationButton ask={ask} scope={request} action="compare" label="Ask agent for an example" />
          ) : null}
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
