import { ArrowUpRight } from 'lucide-react'
import { useSession, useSessionStore } from '../state/context.tsx'
import { inspectSide, selectExample, type Comparison } from './comparison.ts'

/** Switch inputs, not revisions. The recorded variant compares two existing runs of one named test. */
export function TryExample({ comparison, partial }: { comparison: Comparison; partial: boolean }) {
  const store = useSessionStore()
  const choice = useSession(s => s.exampleChoice)
  const snapshot = useSession(s => s.review.snapshot)
  const editing = useSession(s => !!s.editor)
  const example = comparison.kind === 'recorded' ? comparison.test : comparison
  const selected = choice?.example === example ? choice.index : 0
  const options = (labels: string[], title: string) => (
    <div className="rv-example-choices" role="group" aria-label={title}>
      {labels.map((label, i) => (
        <button type="button" data-stop key={label} aria-pressed={selected === i}
          onClick={() => selectExample(store, example, i)}>{label}</button>
      ))}
    </div>
  )
  if (comparison.kind === 'recorded') {
    const { kind, symbol } = comparison.run
    return (
      <section className="rv-example" aria-label="Compare recorded test results">
        <div className="rv-example-top"><strong>Recorded test</strong>
          {options(['As reviewed', kind === 'probe' ? 'Forced error' : 'One change reverted'], 'Compare recorded runs')}
        </div>
        <p aria-live="polite" aria-atomic="true">
          {selected === 0 ? <><strong>Passed</strong> on the reviewed code. What did the test catch?</> : kind === 'probe'
            ? <><strong>Failed</strong> when <code>{symbol}</code> was forced to throw. This shows the test reaches it, not what the old code did.</>
            : <><strong>Failed</strong> when only <code>{symbol}</code> was restored. The rest of the change was still in place.</>}
        </p>
      </section>
    )
  }
  const { kind, subject, choices, why } = comparison
  const row = choices[selected]!
  const inputs = choices.map(({ input }) => {
    if (kind === 'rule' && /^"(true|false|[01])"$/.test(input)) return `Text “${input.slice(1, -1)}”`
    if (kind === 'rule' && /^(true|false)$/.test(input)) return `Boolean ${input}`
    return input
  })
  // Label the setting, not the page outcome: “hide email” being on does not mean the email is visible.
  const setting = kind === 'rule' && choices.every(c => [c.before, c.after].every(v => v === 'On' || v === 'Off'))
    ? subject.charAt(0).toUpperCase() + subject.slice(1) : null
  const action = (side: 'base' | 'head', label: string, result: string) => (
    <div className="rv-example-outcome">
      <button type="button" data-stop className="rv-reading-example" disabled={editing}
        aria-label={`Open ${label.toLowerCase()} source at line ${comparison[side].line}`}
        onClick={() => inspectSide(store, comparison, side, snapshot)}>{label}<ArrowUpRight size={14} aria-hidden /></button>
      <strong>{setting ? `${setting}: ${result}` : result}</strong>
    </div>
  )
  return (
    <section className="rv-example" aria-label="Compare before and after">
      <div className="rv-example-top">
        <strong>{kind === 'prediction' ? subject : comparison.prompt ?? <>Try a value for <code>{subject}</code></>}</strong>
        {options(inputs, `Choose an input for ${subject}`)}
      </div>
      <div aria-live="polite" aria-atomic="true">
        <div className="rv-example-results">
          {action('base', 'Before', row.before)}
          {action('head', 'After', row.after)}
        </div>
        {partial && kind === 'rule' ? <p>Partial review · cited rule only.</p> : null}
        {row.expectation ? <p>Test expectation: {row.expectation}.</p> :
          choices.some(c => c.expectation) ? <p>No assertion for this input in the cited example.</p> : null}
      </div>
      <details className="rv-reader-extra">
        <summary>{kind === 'prediction' ? 'AI prediction · not run' : 'Calculated from code · not an app run'} · Why?</summary>
        <p>{why}</p>
      </details>
    </section>
  )
}
