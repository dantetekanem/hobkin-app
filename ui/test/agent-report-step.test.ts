import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StepItem } from '../src/features/agent-activity/StepView.tsx'
import { AGENT_REPORT, type ActivityEntry } from '#shared/protocol/activity.ts'
import { doingNow, stepsOf } from '../src/features/agent-activity/steps.ts'

const report = (id: string, name: string, state: 'completed' | 'failed', summary: string, output: string): ActivityEntry => ({
  id: `tool:report-${id}`,
  kind: 'tool',
  name: AGENT_REPORT,
  state,
  input: JSON.stringify({ name, ok: state === 'completed', summary }),
  output,
})

test("a report one of the agent's agents sent back is a step of its own: who sent it, its summary and the report to open", () => {
  const entries: ActivityEntry[] = [
    { id: 'message:1:0', kind: 'assistant', text: 'Asking two agents.' },
    report('2', 'scout', 'completed', 'The redirect drops the session', '## Findings\nThe redirect drops the cookie.'),
    report('3', 'lint', 'failed', 'Could not run the linter', 'eslint is missing'),
  ]

  const steps = stepsOf(entries)

  assert.deepEqual(
    steps.map((step) => (step.kind === 'report' ? { kind: step.kind, from: step.from, ok: step.ok, summary: step.summary, text: step.text } : { kind: step.kind })),
    [
      { kind: 'says' },
      { kind: 'report', from: 'scout', ok: true, summary: 'The redirect drops the session', text: '## Findings\nThe redirect drops the cookie.' },
      { kind: 'report', from: 'lint', ok: false, summary: 'Could not run the linter', text: 'eslint is missing' },
    ],
  )
})

test('the folded report shows the handoff and measured usage without opening its details', () => {
  const entry = report('pet', 'pet-removal', 'completed', 'Custom pets can be removed.', 'Details only after opening.')
  entry.input = JSON.stringify({ ...JSON.parse(entry.input!), elapsedMs: 227497, tokens: 1617292 })
  const [step] = stepsOf([entry])
  const row = renderToStaticMarkup(createElement(StepItem, { step: step!, ended: true, timeOf: () => undefined }))
  for (const value of ['aria-expanded="false"', 'pet-removal', 'completed', 'Custom pets can be removed.', '3m 47s', '1,617,292 tokens']) assert.ok(row.includes(value), value)
  assert.doesNotMatch(row, /Details only after opening/)
})

test("an agent that came back in a group has no report of its own in the step, only where teams keeps it", () => {
  const member: ActivityEntry = {
    id: 'tool:report-run-1',
    kind: 'tool',
    name: AGENT_REPORT,
    state: 'completed',
    input: JSON.stringify({ name: 'logic-lab', ok: true, summary: '24 of 24 told apart', team: 'session-abc', file: 'logic-lab.md' }),
  }
  const alone = report('2', 'scout', 'completed', 'Found it', 'Body')

  const [grouped, single] = stepsOf([member, alone])

  assert.ok(grouped?.kind === 'report' && single?.kind === 'report')
  assert.deepEqual({ from: grouped.from, summary: grouped.summary, text: grouped.text, file: grouped.file }, {
    from: 'logic-lab',
    summary: '24 of 24 told apart',
    text: '',
    file: { team: 'session-abc', file: 'logic-lab.md' },
  })
  assert.equal(single.file, undefined, 'a report that came whole names no file')
})

test("the agent's line says whose report came in last, not that a tool was used", () => {
  const entries = [report('2', 'scout', 'completed', 'Found it', 'Body')]

  assert.deepEqual(doingNow(entries), { lead: 'Report from', subject: 'scout' })
})
