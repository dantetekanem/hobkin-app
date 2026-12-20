import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { readCanvas } from 'hobkin/src/cli/canvas.mjs'
import { answered, callTool, readyPart, stateOf, type Part } from './support.ts'
import type { RoutineClaim, RoutineRequest } from '../protocol.ts'

const site = 'https://listings.example.org'
const open = { do: 'open', url: `${site}/private-search` }
const read = { do: 'read', what: 'text' }
const run = 'morning:2026-12-15'

async function fixture(t: TestContext) {
  const controller = new AbortController()
  const grant = { run, origins: [site], signal: controller.signal }
  const app = { runner: { routineBrowserForAgent: (agent: string) => agent === run && !controller.signal.aborted ? grant : undefined } }
  const { part, root } = await readyPart(t, {}, { hobkin: () => app })
  t.after(() => part.close?.())
  return { controller, part, root }
}

async function pending(part: Part) {
  // A queued call runs in the microtask after the previous call finishes.
  await new Promise(resolve => setImmediate(resolve))
  const request = stateOf(part).routine?.find(seat => seat.id)
  assert.ok(request?.id, 'a request was sent to the independent routine bridge')
  return { lease: request.lease, id: request.id }
}

const claim = (part: Part, request: RoutineRequest) => answered<RoutineClaim | null>(part, 'browser.routine.claim', request)
const finish = (part: Part, request: RoutineRequest, text: string, handedOff = false) =>
  answered(part, 'browser.routine.finish', { ...request, text, handedOff })

test('a routine can open then read without a Canvas; only its current request can be claimed and answered', async t => {
  const { controller, part, root } = await fixture(t)
  const call = callTool(part, { steps: [open, read] }, run)
  const first = await pending(part)
  assert.deepEqual(stateOf(part), { routine: [first] })
  assert.equal(await claim(part, { ...first, lease: 'incorrect' }), null)
  await finish(part, first, 'too soon')
  assert.deepEqual(await claim(part, first), { origins: [site], step: open })
  assert.equal(await claim(part, first), null)
  await finish(part, first, 'opened')
  const second = await pending(part)
  assert.equal(first.lease, second.lease)
  assert.notEqual(first.id, second.id)
  await finish(part, first, 'stale')
  assert.deepEqual(await claim(part, second), { origins: [site], step: read })
  await finish(part, second, 'listing')
  assert.deepEqual(await call, { failed: false, text: 'opened\nlisting' })
  assert.equal(readCanvas(root, 'main').state.open, false)
  assert.deepEqual(stateOf(part), { routine: [{ lease: first.lease }] })
  controller.abort()
  assert.deepEqual(stateOf(part), {})
})

test('personal, credential and out-of-scope actions never enter the routine bridge, even later in a batch', async t => {
  const { part } = await fixture(t)
  for (const step of [
    { do: 'open', url: `${site}.invalid/` }, { do: 'open', url: 'http://listings.example.org/' },
    { do: 'open', url: 'https://cdn.example.org/front.jpg' },
    { do: 'open', file: '/tmp/secret.txt' },
    { do: 'signin' }, { do: 'upload', on: 'e1' }, { do: 'upload', on: 'e1', files: ['/tmp/a.pdf'] },
    { do: 'drop', on: 'e1', files: ['/tmp/a.pdf'] }, { do: 'paste', text: 'hi' },
    { do: 'check', on: 'e1' }, { do: 'uncheck', on: 'e1' },
    { do: 'dialog', action: 'accept' }, { do: 'downloads', wait: true },
    { do: 'pdf' }, { do: 'zoom', action: 'in' }, { do: 'find', text: 'a' }, { do: 'pages', action: 'list' },
    { do: 'click', x: 4, y: 3 }, { do: 'click', on: 'css:button' },
    { do: 'click', on: 'Next photo' }, { do: 'click', on: 'e1', clicks: 2 }, { do: 'click', on: 'e1', modifiers: ['ctrl'] },
    { do: 'select', on: 'css:select', option: 'Ready' }, { do: 'select', on: 'Status', option: 'Ready' },
    { do: 'select', on: 'e1', options: ['Ready', 'Done'] },
    { do: 'fill', on: 'e2', text: 'private' }, { do: 'press', key: 'Enter' },
    { do: 'screenshot', annotate: true }, { do: 'screenshot', full: true }, { do: 'screenshot', on: 'e1' },
  ]) {
    const refused = await callTool(part, { steps: [open, step] }, run)
    assert.equal(refused.failed, true)
    assert.match(refused.text, /routine/i)
    assert.deepEqual(stateOf(part), {})
  }
  assert.match((await callTool(part, read, 'other:2026-12-15')).text, /own canvas/)
  assert.equal((await callTool(part, { do: 'handoff' })).failed, true)
  assert.deepEqual(stateOf(part), {})
})

test('a routine can inspect a rendered gallery and click only the numbered control', async t => {
  const { part } = await fixture(t)
  const galleryRead = { do: 'read', what: 'all', within: '#gallery' }
  const click = { do: 'click', on: 'e7' }
  const call = callTool(part, { steps: [open, galleryRead, click] }, run)
  for (const [step, text] of [[open, 'opened'], [galleryRead, 'e7 clickable "+ 22 Photos"'], [click, 'clicked']] as const) {
    const request = await pending(part)
    assert.deepEqual(await claim(part, request), { origins: [site], step })
    await finish(part, request, text)
  }
  assert.deepEqual(await call, { text: 'opened\ne7 clickable "+ 22 Photos"\nclicked', failed: false })
})

test('human handoff stops the batch and later calls, even if the caller queued another open', async t => {
  const { part } = await fixture(t)
  const first = callTool(part, { steps: [open, read] }, run)
  const next = callTool(part, open, run)
  const request = await pending(part)
  assert.ok(await claim(part, request))
  await finish(part, request, 'Verification required; page shown.', true)
  assert.deepEqual(await first, { failed: true, text: 'Verification required; page shown.' })
  assert.match((await next).text, /handed off/i)
  assert.deepEqual(stateOf(part), {})
})

test('explicit handoff shows the existing lease, retires it, and never switches to the main browser', async t => {
  const { part } = await fixture(t)
  const call = callTool(part, { steps: [open, { do: 'handoff' }] }, run)
  const first = await pending(part)
  assert.ok(await claim(part, first))
  await finish(part, first, 'opened')
  const next = await pending(part)
  assert.equal(next.lease, first.lease)
  assert.deepEqual((await claim(part, next))?.step, { do: 'handoff' })
  await finish(part, next, 'shown', true)
  assert.deepEqual(await call, { text: 'opened\nshown', failed: false })
  assert.deepEqual(stateOf(part), {})
  assert.match((await callTool(part, read, run)).text, /handed off/i)
})

test('an interrupted call cannot be replayed, claimed after cancellation or continued by the next command', async t => {
  const { part } = await fixture(t)
  const caller = new AbortController()
  const call = callTool(part, open, run, caller.signal)
  const request = await pending(part)
  caller.abort()
  assert.equal((await call).failed, true)
  assert.equal(await claim(part, request), null)
  assert.deepEqual(stateOf(part), {})
  assert.equal((await callTool(part, read, run)).failed, true)
})

test('a cancelled routine revokes an outstanding claim and ignores late results', async t => {
  const { controller, part } = await fixture(t)
  const call = callTool(part, open, run)
  const request = await pending(part)
  assert.ok(await claim(part, request))
  controller.abort()
  await finish(part, request, 'late result')
  assert.equal((await call).failed, true)
  assert.equal(await claim(part, request), null)
  assert.deepEqual(stateOf(part), {})
})
