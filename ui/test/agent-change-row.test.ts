import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { test } from 'node:test'

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ActivityEntry } from '#shared/protocol/activity.ts'

// Settings are kept in the window's storage, which is empty here. Nothing listens to the window: nothing here is drawn on a page.
const storage = { getItem: () => null, setItem() {}, removeItem() {} }
const ignore = () => {}
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: storage, addEventListener: ignore, removeEventListener: ignore } })
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })

const calls = { diffOf: 0, unifiedRows: 0, colors: 0 }
const { diffOf: originalDiff, unifiedRows } = await import('../src/features/review/code/diff-rows.ts')
const diffOf: typeof originalDiff = (...args) => { calls.diffOf++; return originalDiff(...args) }
mock.module('@/features/review/code/diff-rows.ts', () => ({
  diffOf, unifiedRows: (...args: Parameters<typeof unifiedRows>) => { calls.unifiedRows++; return unifiedRows(...args) },
}))
const { useColors } = await import('../src/features/agent-activity/use-colors.ts')
mock.module('@/features/agent-activity/use-colors.ts', () => ({ useColors: (...args: Parameters<typeof useColors>) => { calls.colors++; return useColors(...args) } }))
const { useSettings } = await import('../src/features/settings/store.ts')
const said = { openByDefault: {} as Record<string, boolean> }
mock.module('@/features/settings/store.ts', () => ({ useSettings: Object.assign((select: (s: object) => unknown) => select({ ...useSettings.getState(), ...said }), useSettings) }))
const { stepsOf } = await import('../src/features/agent-activity/steps.ts')
const { StepItem } = await import('../src/features/agent-activity/StepView.tsx')


const edit = (id: string, oldText: string, newText: string): ActivityEntry => ({ id: `tool:${id}`, kind: 'tool', name: 'edit', state: 'completed', input: JSON.stringify({ path: 'src/a.ts', edits: [{ oldText, newText }] }) })
const [step] = stepsOf([edit('1', 'const a = 1\nconst b = 2', 'const a = 3\nconst b = 2\nconst c = 4'), edit('2', 'return x', 'return y')])

/** Draws the change as the agent's page does, arriving open or closed, and says what it asked of diffs and colors. */
function drawn(open: boolean) {
  said.openByDefault = { change: open, shell: false, looks: false, other: false }
  Object.assign(calls, { diffOf: 0, unifiedRows: 0, colors: 0 })
  const html = renderToStaticMarkup(createElement(StepItem, { step: step!, timeOf: () => undefined, ended: false }))
  return { html, ...calls }
}

test('a sparsity call stays folded through updates and completion, and previews output when opened', () => {
  said.openByDefault = { other: false }
  const input = JSON.stringify({ cwd: '/project', target: 'ui/theme.ts:120', max_depth: 3, vicinity_check: 20 })
  const call: ActivityEntry = { id: 'tool:collect', kind: 'tool', name: 'sparsity_collect', input, state: 'running' }
  const draw = (...entries: ActivityEntry[]) => renderToStaticMarkup(createElement(StepItem, { step: stepsOf(entries)[0]!, timeOf: () => undefined, ended: false }))
  const start = draw(call)
  assert.match(start, /ui\/theme\.ts:120/)
  assert.match(start, /depth 3/)
  assert.match(start, /vicinity 20/)
  assert.match(start, /running/i)
  const partial = { ...call, output: 'Reading the anchor' }
  assert.doesNotMatch(draw(partial), /Reading the anchor/)
  assert.doesNotMatch(draw({ id: 'tool:outer', kind: 'tool', name: 'codemode', state: 'running' }, { ...partial, parent: 'tool:outer' }), /Reading the anchor/)
  const output = Array.from({ length: 40 }, (_, index) => `anchor line ${index + 1}`).join('\n')
  const completed = { ...call, output, state: 'completed' } as const
  assert.doesNotMatch(draw(completed), /anchor line 1</)
  said.openByDefault = { other: true }
  const done = draw(completed)
  assert.match(done, /anchor line 1</)
  assert.doesNotMatch(done, /anchor line 40</)
  assert.match(done, /Show all 40 lines/)
})


test('a running edit is one folded row from its start, and a failed one keeps its reason folded', () => {
  const call: ActivityEntry = { ...edit('slow', 'old text', 'new text'), state: 'running' }
  const draw = (entry: ActivityEntry) => stepsOf([entry]).map(step => renderToStaticMarkup(createElement(StepItem, { step, timeOf: () => undefined, ended: false }))).join('')
  said.openByDefault = { change: false, other: false }
  const running = draw(call)
  assert.match(running, />Edit</, 'one present verb while it runs')
  assert.match(running, /aria-expanded="false"/)
  assert.doesNotMatch(running, /new text/)
  const complete = draw({ ...call, state: 'completed' })
  assert.match(complete, />Edit</, 'and the same once done')
  assert.match(complete, /aria-expanded="false"/)
  assert.doesNotMatch(complete, /new text/)
  const failed = draw({ ...call, state: 'failed', output: 'Could not locate old text' })
  assert.match(failed, /Could not change/)
  assert.match(failed, /aria-expanded="false"/)
  assert.doesNotMatch(failed, /Could not locate old text/)
})

test('a closed change is one row that says what changed, and builds no diff, no rows and no colors', () => {
  const closed = drawn(false)
  assert.match(closed.html, />Edit</)
  assert.match(closed.html, /\+4/)
  assert.match(closed.html, /−3/)
  assert.match(closed.html, /2 edits/)
  assert.doesNotMatch(closed.html, /aa-diff/)
  assert.deepEqual({ diffOf: closed.diffOf, unifiedRows: closed.unifiedRows, colors: closed.colors }, { diffOf: 0, unifiedRows: 0, colors: 0 })
})

test('an open change builds each place once and colors what it draws, with the same counts', () => {
  const open = drawn(true)
  assert.match(open.html, /aa-diff/)
  assert.match(open.html, /\+4/)
  assert.deepEqual({ diffOf: open.diffOf, unifiedRows: open.unifiedRows }, { diffOf: 2, unifiedRows: 2 })
  assert.ok(open.colors > 0)
})
