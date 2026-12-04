import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ActivityEntry } from '../../shared/protocol/activity.ts'
import type { RunPulse } from '../../shared/protocol/pulse.ts'
import { actionOf, FIRST_MS, restVerb, SETTLE_MS, settleAction, VARY_MS, VERB_MS, verbAt, waitingOn, workingLineOf } from '../src/features/pulse/working-line.ts'
import { DEFAULT_WORKING_VERBS, readWorkingVerbs, verbsOf } from '../src/features/settings/working-verbs.ts'

const STARTED = Date.parse('2026-12-03T10:00:00Z')
const SECOND = 1000
const NOW = STARTED + 123 * SECOND

const pulse = (fields: Partial<RunPulse> = {}): RunPulse => ({ startedAt: STARTED, lastTokenAt: NOW, phase: 'working', direction: 'down', tokens: 4_200, ...fields })
const bash = (id: string, command: string, state: ActivityEntry['state'] = 'running'): ActivityEntry => ({ id: `tool:${id}`, kind: 'tool', name: 'bash', state, input: JSON.stringify({ command }), at: STARTED })
const waiting = { id: 'tool:1', command: 'cd /app && bun test a.test.ts', started: NOW - 10 * SECOND }

test('the line says what the agent does: thinking while the model thinks, running while a command runs, working otherwise', () => {
  assert.equal(actionOf(pulse({ phase: 'thinking' }), null), 'thinking')
  assert.equal(actionOf(pulse(), null), 'working')
  assert.equal(actionOf(pulse({ phase: 'thinking' }), waiting), 'running', 'a command running is what it waits on')
})

test("an action's own word comes first, then its verbs one at a time, each held about eleven seconds, never on a beat or twice in a row", () => {
  const verbs = verbsOf(DEFAULT_WORKING_VERBS.thinking)
  assert.equal(verbAt(verbs, 'thinking', STARTED, STARTED + FIRST_MS - 1, STARTED), 'Thinking')
  const said: string[] = []
  const changes: number[] = []
  for (let at = STARTED + FIRST_MS; at < STARTED + FIRST_MS + 30 * VERB_MS; at += 250) {
    const verb = verbAt(verbs, 'thinking', STARTED, at, STARTED)
    if (verb !== said.at(-1)) { said.push(verb); changes.push(at) }
  }
  const holds = changes.slice(1).map((at, index) => at - changes[index]!)
  assert.ok(holds.every((hold) => hold >= VERB_MS - VARY_MS / 2 - 250 && hold <= VERB_MS + VARY_MS / 2 + 250), `holds ${holds.join(', ')}`)
  assert.ok(new Set(holds.map((hold) => Math.round(hold / 1000))).size > 1, 'the holds differ, so the changes keep no beat')
  assert.ok(said.every((verb, index) => index === 0 || verb !== said[index - 1]))
  assert.ok(!said.includes('Thinking'), 'its own word is said first, not again among the others')
  const others = verbs.filter((verb) => verb !== 'Thinking')
  assert.equal(new Set(said.slice(0, others.length)).size, others.length, 'every verb before one comes back')
  assert.equal(verbAt([], 'running', STARTED, NOW, STARTED), 'Running', 'an empty list says its own word')
})

test('a new action takes over once it has lasted a moment, and starts at its own word', () => {
  let held = settleAction(null, 'thinking', NOW, STARTED)
  assert.deepEqual(held.shown, { action: 'thinking', since: STARTED }, 'a line drawn first goes on from the turn start')
  held = settleAction(held, 'running', NOW + SECOND, STARTED)
  assert.equal(held.shown.action, 'thinking', 'a command of a moment does not flicker the word')
  held = settleAction(held, 'thinking', NOW + 2 * SECOND, STARTED)
  held = settleAction(held, 'running', NOW + 3 * SECOND, STARTED)
  held = settleAction(held, 'running', NOW + 3 * SECOND + SETTLE_MS, STARTED)
  assert.deepEqual(held.shown, { action: 'running', since: NOW + 3 * SECOND + SETTLE_MS })
  const line = workingLineOf({ pulse: pulse({ lastTokenAt: STARTED }), settled: held.shown, verbs: verbsOf(DEFAULT_WORKING_VERBS.running), now: held.shown.since })
  assert.deepEqual(line, { verb: 'Running…', count: '(2m 7s · ↓ 4.2k tokens)', notice: null, tone: 'plain' }, 'no quiet notice while a command runs')
})

test('while nobody touches the window the line keeps its verb, says a new action at once, and goes on once touched', () => {
  const pondering = { action: 'thinking' as const, verb: 'Pondering…' }
  const mulling = { action: 'thinking' as const, verb: 'Mulling…' }
  const running = { action: 'running' as const, verb: 'Running…' }
  assert.deepEqual(restVerb(null, mulling, true), mulling, 'a line drawn while resting says its verb')
  assert.deepEqual(restVerb(pondering, mulling, true), pondering, 'resting, the same action keeps the verb it said')
  assert.deepEqual(restVerb(pondering, running, true), running, 'a new action shows at once, so the line never says what the agent stopped doing')
  assert.deepEqual(restVerb(pondering, mulling, false), mulling, 'touched, the verbs go on')
})

test('the line keeps the time, the tokens and the quiet notice, and without a pulse the place shows what it showed before', () => {
  const settled = { action: 'working' as const, since: NOW }
  assert.deepEqual(workingLineOf({ pulse: pulse({ lastTokenAt: STARTED }), settled, verbs: [], now: NOW }), {
    verb: 'Working…', count: '(2m 3s · ↓ 4.2k tokens)', notice: 'agent is taking a while...', tone: 'warn',
  })
  assert.equal(workingLineOf({ pulse: null, settled, verbs: [], now: NOW }), null)
})

test('the turn waits on a command only while its newest running step is one', () => {
  const read: ActivityEntry = { id: 'tool:r', kind: 'tool', name: 'read', state: 'running', input: '{"path":"a.ts"}' }
  assert.deepEqual(waitingOn([bash('1', 'bun test a', 'completed'), bash('2', 'git status')]), { id: 'tool:2', command: 'git status', started: STARTED })
  assert.equal(waitingOn([bash('1', 'bun test a'), read]), null, 'a read started after it is the newest')
  assert.equal(waitingOn([read, bash('1', 'bun test a')])?.id, 'tool:1')
  assert.equal(waitingOn([bash('1', 'bun test a', 'completed'), { id: 'message:1:0', kind: 'assistant', text: 'Tests pass.' }]), null, 'nothing runs')
  assert.equal(waitingOn([bash('1', 'bun test a', 'failed')]), null)
  assert.equal(waitingOn([bash('1', '  ')]), null, 'a command with no words is nothing to wait on')
  const script: ActivityEntry = { id: 'tool:s', kind: 'tool', name: 'codemode', state: 'running', input: '{}' }
  assert.equal(waitingOn([script, { ...bash('2', 'bun test b'), parent: 'tool:s' }])?.command, 'bun test b', "a script's command is waited on too")
  assert.equal(waitingOn([bash('1', 'bun test a')], () => ({ started: STARTED + 5 * SECOND }))?.started, STARTED + 5 * SECOND, "the window's own start, where it has one")
})

test("each action's verbs are its list's lines, without blanks, spaces or a typed ellipsis, and storage holding anything else reads as the defaults", () => {
  assert.deepEqual(verbsOf('  Pondering \r\n\nBrewing...\nMulling…\n'), ['Pondering', 'Brewing', 'Mulling'])
  assert.equal(verbsOf('x'.repeat(100))[0]!.length, 40, 'a verb fits the line')
  assert.deepEqual(readWorkingVerbs({ evil: true }), DEFAULT_WORKING_VERBS)
  assert.deepEqual(readWorkingVerbs({ ...DEFAULT_WORKING_VERBS, running: 'Sprinting' }), { ...DEFAULT_WORKING_VERBS, running: 'Sprinting' })
  assert.deepEqual(readWorkingVerbs('Brewing\nMulling'), { ...DEFAULT_WORKING_VERBS, working: 'Brewing\nMulling' }, "an earlier build's own list is its working verbs")
})
