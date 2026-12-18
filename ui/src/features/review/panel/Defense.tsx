import type { ReviewNode } from '#shared/review/types.ts'
import { useSession, useSessionStore } from '../state/context.tsx'
import { traceStep } from './brief.ts'
import type { defense } from './defense.ts'
import { openEvidenceNode } from './open-evidence.ts'
import { InlineCode } from './InlineCode.tsx'

const heading = 'font-heading text-[17px] font-semibold tracking-tight'
const section = 'flex flex-col gap-2 border-t border-border pt-4'
const reference = 'text-left text-[13px] text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground focus-visible:outline-ring'
type Plan = ReturnType<typeof defense>

function NodeLink({ node, label, muted = false }: { node: ReviewNode; label: string; muted?: boolean }) {
  const store = useSessionStore()
  return <button type="button" data-stop data-review-reference={node.id} title={node.subtitle}
    className={muted ? reference : 'text-left font-medium hover:underline focus-visible:outline-ring'}
    onClick={() => openEvidenceNode(store, node.id)}>{label}</button>
}

/** Keep statements from the same place together. A label names the first line in the group, not a new range. */
function Rules({ label, rows, oldSites }: { label: string; rows: Plan['after']; oldSites?: Plan['oldSites'] }) {
  const groups = new Map<ReviewNode, typeof rows>()
  for (const row of rows) groups.set(row.node, [...(groups.get(row.node) ?? []), row])
  return rows.length ? <div className="flex flex-col gap-1.5 border-l-2 border-border pl-3">
    <h4 className="font-heading text-sm font-semibold">{label}</h4>
    {[...groups].map(([node, facts]) => <p key={node.id}>
      <InlineCode text={facts.map(row => row.fact.text).join(' ')} />{' '}
      {(oldSites ? facts.flatMap(row => oldSites.get(row.fact.text) ?? [row]) : [facts[0]!]).slice(0, 4).map(({ node: site, fact }) => (
        <span key={`${site.id}:${fact.line}`}> <NodeLink muted node={site} label={`${site.subtitle?.split('/').slice(-2).join('/') || site.title}:${fact.line}`} /></span>
      ))}
    </p>)}
  </div> : null
}

function Example({ row }: { row: Plan['cases'][number] }) {
  const { node, observations, result } = row
  return <div>
    <NodeLink node={node} label={node.title} />
    {observations.map(fact => <p key={fact.line}><InlineCode text={fact.text} /></p>)}
    {result ? <p className={`text-sm ${node.runnerError || node.status === 'failed' ? 'text-warn-fg' : 'text-muted-foreground'}`}>{result}</p> : null}
  </div>
}

/** No second session: every reference opens an existing graph node, and every topic the original step. */
export function Defense({ plan }: { plan: Plan }) {
  const store = useSessionStore()
  const review = useSession(state => state.review)
  const { change } = review
  const { unit, before, after, cases, path, topics, ci, models } = plan
  const [first, ...rest] = cases
  const watch = unit?.watch && unit.watch !== 'not assessed' ? unit.watch : null
  const undo = (watch?.undo && watch.undo.trim().toLowerCase() !== 'rollback' ? watch.undo : null) || (unit?.facts.undo.value === 'rollback' ? 'Rolling back the deploy restores the old code. Check separately for data already written.' : unit?.facts.undo.evidence)
  return (
    <div className="flex flex-col gap-5 text-[15px] leading-relaxed">
      <section className={section}>
        <h3 className={heading}>{plan.testOnly ? 'Only test files changed' : 'What changes'}</h3>
        {plan.intent ? <p><strong className="font-medium text-muted-foreground">Author’s intent · </strong><InlineCode text={plan.intent} /></p> : null}
        {first ? <div className="rounded-lg bg-surface-2 p-3">
          <h4 className="mb-1 font-heading text-[13px] font-semibold text-muted-foreground">Test expectation{plan.historical ? ' · historical' : ''}</h4>
          <Example row={first} />
        </div> : null}
        {plan.reading.length ? <p><strong className="font-medium text-muted-foreground">Review · </strong><InlineCode text={plan.reading.join(' ')} /></p> : null}
        {before.length || after.length ? (
          <>
            <p className="text-[13px] text-muted-foreground">Selected rules in the source, not a run. Open a location on the graph.</p>
            <Rules label="Before" rows={before} oldSites={plan.oldSites} />
            <Rules label="Now" rows={after} />
          </>
        ) : !plan.reading.length && !plan.main ? <p className="text-muted-foreground">No grounded explanation of the implementation is available for this comparison.</p> : null}
      </section>
      {plan.contrast.length || unit ? <section className={section}>
        <h3 className={heading}>{plan.contrast.length ? 'Why not the simpler version?' : 'After release'}</h3>
        {plan.contrast.map(text => <p key={text}><InlineCode text={text} /></p>)}
        {unit ? <div className="text-sm text-muted-foreground">
          {unit.facts.exposure.value === 'at-load' ? 'This takes effect at load time. ' : null}
          {undo ? <InlineCode text={undo} /> : null}{' '}
          {watch?.signals[0] ? `Watch ${watch.signals[0].name} at ${watch.signals[0].at}.` : watch?.gaps[0] ? <InlineCode text={`Monitoring gap: ${watch.gaps[0]}`} /> : null}
        </div> : null}
      </section> : null}
      <section className={section}>
        <h3 className={heading}>What the checks establish</h3>
        {path.length ? <div>
          <p className="text-sm text-muted-foreground">One path on the graph · static links, not a trace of what ran</p>
          {path.map((node, index) => <span key={node.id}>{index ? ' → ' : ''}<NodeLink muted node={node} label={node.title} /></span>)}
        </div> : null}
        {cases.length ? <>
          <p className="text-sm text-muted-foreground">{cases.length < plan.examples ? `${cases.length} of ${plan.examples} examples. ` : ''}A pass alone doesn’t tell you the old code would fail.</p>
          {rest.slice(0, 3).map(row => <Example key={row.node.id} row={row} />)}
          {rest.length > 3 ? <details>
            <summary className="cursor-pointer text-sm font-medium">{rest.length - 3} more examples</summary>
            <div className="flex flex-col gap-2 pt-2">{rest.slice(3).map(row => <Example key={row.node.id} row={row} />)}</div>
          </details> : null}
        </> : <p>No matching test in this selection. That leaves the behavior unconfirmed here.</p>}
        {!plan.historical && (
          <div className="flex flex-col gap-1 text-sm text-muted-foreground">
            {ci ? <p>Hosted CI · {ci.state}{ci.total ? ` · ${ci.total} reported checks` : ''}. This is separate from local runs.</p> : null}
            {models.length ? <p>{models.slice(0, 5).map(model => `${model.spec.split('/').at(-1)}: ${model.result}${model.unfired.length ? ' (incomplete)' : ''} · ${model.states} states`).join('; ')}. Model checks cover those states, not the implementation.</p> : null}
          </div>
        )}
      </section>
      <section className={section}>
        <h3 className={heading}>Whole comparison · {change.files} {change.files === 1 ? 'file' : 'files'}</h3>
        <p className="font-mono text-[13px] text-muted-foreground">{change.base.slice(0, 8)}..{change.head.slice(0, 8)} · Hobkin diff: +{change.additions} −{change.deletions}</p>
        {plan.partial ? <p className="text-sm text-muted-foreground">The map is partial. Other paths may exist.</p> : null}
        {topics.length ? <>
          <p>These changes are also in the comparison.</p>
          <ul>{topics.slice(0, 16).map(({ step, index }) => <li key={step.id}>
            <button type="button" data-stop data-review-topic={step.id} className="py-1 text-left hover:underline" onClick={() => traceStep(store, index)}>{step.title} <span aria-hidden>→</span></button>
          </li>)}</ul>
          {topics.length > 16 ? <p>Showing 16 of {topics.length}. Find any definition on the graph.</p> : null}
        </> : <p className="text-sm text-muted-foreground">{plan.areas.join(' · ')}</p>}
      </section>
    </div>
  )
}
