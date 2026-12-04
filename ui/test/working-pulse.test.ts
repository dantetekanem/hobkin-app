import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readViews } from './view-draws.ts'

/**
 * The working line over a talk box, drawn as the window draws it (`WorkingPulse`, inside `WorkingLine` › `Talk`). The
 * window crashed with "text.split is not a function" when the verbs setting held another shape than the line expected:
 * the one list an earlier build kept, the three lists of this one, or anything a stale or broken store held.
 */

const STARTED = Date.parse('2026-12-03T10:00:00Z')
const NOW = STARTED + 123_000
const pulse = { startedAt: STARTED, lastTokenAt: NOW, phase: 'thinking', direction: 'down', tokens: 4_200 }
const settings: { workingVerbs: unknown } = { workingVerbs: undefined }
const host = { snapshot: { pulses: { 'run-1': pulse } } }
/** Settings' Movement, as `useStill` reads it, and whether nobody has touched the window lately (`useResting`). */
const motion = { still: true, resting: false }

readViews({
  'lib/host/index.ts': { useHost: (select: (state: typeof host) => unknown) => select(host) },
  'features/agent-activity/use-agent-activity.ts': { useAgentActivityOf: () => null },
  'features/settings/store.ts': { useSettings: (select: (state: typeof settings) => unknown) => select(settings) },
  'features/chat/use-now.ts': { useNow: () => NOW },
  'app/still.ts': { useStill: () => motion.still, useResting: () => motion.resting },
})
const { WorkingPulse } = await import('../src/features/pulse/Pulse.tsx')
const { DEFAULT_WORKING_VERBS } = await import('../src/features/settings/working-verbs.ts')
const draw = () => renderToStaticMarkup(createElement(WorkingPulse, { run: 'run-1', fallback: 'Thinking' }))

test('the working line draws whatever shape the verbs setting holds, and keeps its time and tokens', () => {
  for (const shape of [
    { thinking: 'Pondering', running: 'Crunching', working: 'Crafting' },
    'Brewing\nMulling',
    undefined,
    null,
    42,
    { thinking: 7, running: ['a'], working: { nested: true } },
  ]) {
    settings.workingVerbs = shape
    const html = draw()
    // A thinking turn says Thinking or one of its thinking verbs: the user's own, or the defaults where it held none.
    const verb = /tabular-nums">([^<…]+)…/.exec(html)?.[1]
    assert.ok(verb && ['Thinking', 'Pondering', ...DEFAULT_WORKING_VERBS.thinking.split('\n')].includes(verb), `${JSON.stringify(shape)}: ${verb}`)
    assert.match(html, /\(2m 3s · ↓ 4\.2k tokens\)/, JSON.stringify(shape))
  }
})

test('while nobody touches the window the line says its verb without the moving light, and gets the light back once touched', () => {
  settings.workingVerbs = undefined
  motion.still = false
  motion.resting = false
  assert.match(draw(), /class="pulse-shine"/, 'touched, a light sweeps across the verb')
  motion.resting = true
  const resting = draw()
  assert.doesNotMatch(resting, /pulse-shine/, 'resting, nothing of the line moves')
  assert.match(resting, /tabular-nums">[^<…]+…/, 'and it still says what the agent does')
  assert.match(resting, /\(2m 3s · ↓ 4\.2k tokens\)/)
  motion.still = true
  motion.resting = false
})
