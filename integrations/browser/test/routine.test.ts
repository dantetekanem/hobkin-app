import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { readCanvas } from 'hobkin/src/cli/canvas.mjs'
import { browserSteps } from '../host/steps.ts'
import { answered, callTool, readyPart, stateOf, type Part } from './support.ts'
import type { RoutineClaim, RoutineRequest } from '../protocol.ts'

const site = 'https://listings.example.org'
const open = { do: 'open', url: `${site}/private-search` }
const read = { do: 'read', what: 'text' }
const run = 'morning:2026-12-15'

async function fixture(t: TestContext) {
  const controller = new AbortController()
  const grant = { run, origins: [site], signal: controller.signal }
  const link = { connected: true, grant }
  const app = { runner: { routineBrowserForAgent: (agent: string) => agent === run && !controller.signal.aborted ? link.grant : undefined } }
  const { part, root } = await readyPart(t, {}, { hobkin: () => app, connected: () => link.connected })
  t.after(() => part.close?.())
  return { controller, part, root, link }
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

test('cancellation before dispatch stops queued work without publishing a lease', async t => {
  const { part } = await fixture(t)
  const caller = new AbortController()
  const call = callTool(part, open, run, caller.signal)
  const next = callTool(part, open, run)
  caller.abort()
  assert.equal((await call).failed, true)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(stateOf(part), {})
  assert.match((await next).text, /do not retry/i)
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

async function timed(t: TestContext) {
  const f = await fixture(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  t.after(() => t.mock.timers.reset())
  const advance = async (ms: number) => {
    t.mock.timers.tick(ms)
    await new Promise(resolve => setImmediate(resolve))
  }
  const idle = () => assert.ok(!stateOf(f.part).routine?.some(s => s.id), 'no command during backoff')
  const take = async (step: object) => {
    const request = await pending(f.part)
    assert.deepEqual(await claim(f.part, request), { origins: [site], step })
    return request
  }
  return { ...f, advance, idle, take }
}

test('a declined click ends the batch without replay and permits only a fresh full read before new input', async t => {
  const { part, take, idle } = await timed(t)
  const full = { do: 'read', what: 'all' }
  const begin = callTool(part, { steps: [open, full] }, run)
  await finish(part, await take(open), 'opened')
  await finish(part, await take(full), 'controls')
  await begin
  const steps = Array.from({ length: 13 }, (_, i) => ({ do: 'click', on: 'e' + (i + 1) }))
  const batch = callTool(part, { steps, json: true }, run)
  const queued = callTool(part, open, run)
  for (const step of steps.slice(0, 10)) await finish(part, await take(step), 'clicked')
  const stale = await take(steps[10]!)
  await answered(part, 'browser.routine.finish', { ...stale, failed: true, handedOff: false, staleClick: true, text: 'No click' })
  const result = JSON.parse((await batch).text)
  assert.equal(result.ok, false)
  assert.equal(result.steps.length, 11)
  assert.equal(result.steps.filter((s: { ok: boolean }) => s.ok).length, 10)
  assert.equal(result.steps.at(-1).code, 'routine_page_changed')
  assert.equal((await queued).failed, true)
  for (const refused of [read, steps[10]!, { ...full, within: '#filters' }, { steps: [full, steps[12]] }]) {
    assert.equal((await callTool(part, refused, run)).failed, true)
    idle()
  }
  const refresh = callTool(part, full, run)
  const key = await take(full)
  assert.equal(key.lease, stale.lease)
  assert.notEqual(key.id, stale.id)
  await finish(part, stale, 'stray')
  await finish(part, key, 'fresh refs')
  assert.equal((await refresh).failed, false)
  const next = { do: 'click', on: 'e25' }
  const click = callTool(part, next, run)
  await finish(part, await take(next), 'clicked once')
  assert.equal((await click).text, 'clicked once')
})

test('a challenge on the fresh read still blocks every action except human handoff', async t => {
  const { part, take } = await timed(t)
  const click = { do: 'click', on: 'e1' }
  const first = callTool(part, { steps: [open, click] }, run)
  await finish(part, await take(open), 'opened')
  await answered(part, 'browser.routine.finish', { ...await take(click), failed: true, handedOff: false,
    staleClick: true, text: 'Declined' })
  assert.equal((await first).failed, true)
  const full = { do: 'read', what: 'all' }
  const refresh = callTool(part, full, run)
  await finish(part, await take(full), 'Verify you are human')
  assert.equal((await refresh).failed, true)
  assert.match((await callTool(part, full, run)).text, /blocked.*do not retry/i)
  const show = callTool(part, { do: 'handoff' }, run)
  await finish(part, await take({ do: 'handoff' }), 'shown', true)
  assert.equal((await show).failed, false)
  assert.deepEqual(stateOf(part), {})
})

test('neither stale-looking text nor conflicting receipts authorize recovery; a challenge still permits handoff only', async t => {
  for (const extra of [{}, { text: 'That control is disabled.' }, { text: 'The control is covered. Nothing was clicked.' },
    { staleClick: true, timeout: 'read' },
    { staleClick: true, text: 'Do not retry.' }, { staleClick: true, text: 'Verify you are human' }]) {
    const { part } = await fixture(t)
    const call = callTool(part, { steps: [open, { do: 'click', on: 'e1' }] }, run)
    const first = await pending(part)
    await claim(part, first)
    await finish(part, first, 'opened')
    const ref = await pending(part)
    await claim(part, ref)
    await answered(part, 'browser.routine.finish', { ...ref, failed: true, handedOff: false,
      text: 'The canvas page changed. Read it again.', ...extra })
    assert.equal((await call).failed, true)
    assert.match((await callTool(part, { do: 'read', what: 'all' }, run)).text, /do not retry/i)
    if (extra.text === 'Verify you are human') {
      const show = callTool(part, { do: 'handoff' }, run)
      const hand = await pending(part)
      await claim(part, hand)
      await finish(part, hand, 'shown', true)
      assert.equal((await show).failed, false)
    }
    assert.deepEqual(stateOf(part), {})
  }
})

test('one lookup has separate claim/reply clocks, one shared retry budget and never reopens a confirmed page', async t => {
  const { part, advance, idle, take } = await timed(t)
  const call = callTool(part, { steps: [open, read], json: true }, run)
  const missed = await pending(part)
  await advance(45_000)
  assert.equal(await claim(part, missed), null)
  await advance(59_999); idle()
  await advance(1)
  const second = await pending(part)
  assert.notEqual(second.id, missed.id)
  await advance(44_999)
  assert.deepEqual(await take(open), second)
  await advance(44_999)
  await finish(part, second, 'opened')
  const late = await take(read)
  await advance(45_000)
  await finish(part, late, 'stale during backoff')
  await advance(119_999); idle()
  await advance(1)
  const third = await take(read)
  assert.equal(third.lease, second.lease)
  assert.notEqual(third.id, late.id)
  await finish(part, late, 'stale during retry')
  assert.deepEqual(await pending(part), third)
  await finish(part, third, 'current')
  assert.deepEqual(JSON.parse((await call).text), { ok: true, steps: [
    { do: 'open', text: 'opened', ok: true }, { do: 'read', text: 'current', ok: true, attempts: 3 },
  ] })
  const next = callTool(part, read, run)
  await finish(part, await take(read), 'still open')
  assert.equal((await next).text, 'still open')
  assert.ok(part.heard.logs.some(line => line.includes('unclaimed')))
  assert.ok(part.heard.logs.some(line => line.includes('claimed') && line.includes('read')))
  assert.ok(part.heard.logs.every(line => !line.includes(site) && !line.includes(third.lease)))
})

test('a claimed open with a missing reply can only check that exact issued navigation, never navigate twice', async t => {
  const { part, take, advance, idle } = await timed(t)
  const call = callTool(part, { steps: [open, read], json: true }, run)
  const original = await take(open)
  await advance(45_000); idle()
  await advance(60_000)
  const confirmation = await take({ do: 'confirmopen', id: original.id, url: open.url })
  assert.equal(confirmation.lease, original.lease)
  assert.notEqual(confirmation.id, original.id)
  await finish(part, original, 'old success')
  await finish(part, confirmation, 'confirmed')
  await finish(part, await take(read), 'listing')
  const result = JSON.parse((await call).text)
  assert.equal(result.ok, true)
  assert.deepEqual(result.steps.map((s: { text: string }) => s.text), ['confirmed', 'listing'])
  assert.equal(result.steps[1].attempts, 2)
})

test('the full 540s bound includes all four claim and reply windows; three attempts stop queued work', async t => {
  const { part, advance, idle, take } = await timed(t)
  const call = callTool(part, { steps: [open, read], json: true }, run)
  const queued = callTool(part, open, run)
  await pending(part)
  await advance(44_999)
  const first = await take(open)
  await advance(44_999)
  await finish(part, first, 'opened')
  for (const pause of [60_000, 120_000, 0]) {
    await advance(44_999)
    await take(read)
    await advance(45_000); idle()
    if (pause) await advance(pause)
  }
  const result = JSON.parse((await call).text)
  assert.equal(result.ok, false)
  const last = result.steps.at(-1)
  assert.equal(last.do, 'read')
  assert.equal(last.attempts, 3)
  assert.equal(last.code, 'routine_timeout')
  assert.match(last.text, /not verified.*do not retry/i)
  assert.match((await queued).text, /do not retry/i)
  assert.deepEqual(stateOf(part), {})
})

test('disconnected attempts cost budget, reconnect rechecks the grant and only retries the missing read', async t => {
  const { part, link, take, advance, idle } = await timed(t)
  const call = callTool(part, { steps: [open, read] }, run)
  await finish(part, await take(open), 'opened')
  const stale = await take(read)
  link.connected = false
  await advance(45_000); idle()
  await advance(60_000); idle()
  link.connected = true
  await advance(119_999); idle()
  await advance(1)
  const current = await take(read)
  assert.equal(current.lease, stale.lease)
  await finish(part, current, 'result')
  assert.deepEqual(await call, { failed: false, text: 'opened\nresult' })
})

test('typed native timeouts share backoff; no WebKit or page text can authorize a retry', async t => {
  const { part, advance, idle, take } = await timed(t)
  const call = callTool(part, { steps: [open, read] }, run)
  const first = await take(open)
  await answered(part, 'browser.routine.finish', { ...first, failed: true, handedOff: false, timeout: 'load', text: 'The page is still loading.' })
  await advance(59_999); idle()
  await advance(1)
  await finish(part, await take({ do: 'confirmopen', id: first.id, url: open.url }), 'confirmed')
  await answered(part, 'browser.routine.finish', { ...await take(read), failed: true, handedOff: false, timeout: 'read', text: 'WebKit read timed out.' })
  await advance(119_999); idle()
  await advance(1)
  await finish(part, await take(read), 'The page is still loading.')
  assert.deepEqual(await call, { failed: false, text: 'confirmed\nThe page is still loading.' })
})

for (const action of [{ do: 'click', on: 'e1' }, { do: 'select', on: 'e2', option: 'A' }, { do: 'scroll', by: 1 }, { do: 'screenshot' }, { do: 'close' }, { do: 'handoff' }]) {
  test(`ambiguous ${action.do} never replays, continues or admits a queued open`, async t => {
    const { part, take, advance } = await timed(t)
    const call = callTool(part, { steps: [open, action, ...(action.do === 'handoff' ? [] : [read])] }, run)
    const queued = callTool(part, open, run)
    await finish(part, await take(open), 'opened')
    const uncertain = await take(action)
    await advance(45_000)
    await finish(part, uncertain, 'late')
    await advance(300_000)
    assert.equal((await call).failed, true)
    assert.match((await queued).text, /do not retry/i)
    assert.deepEqual(stateOf(part), {})
  })
}

test('an explicit stop, a failed handoff and ambiguous native writes remain terminal', async t => {
  for (const action of [{ do: 'click', on: 'e4' }, { do: 'handoff' }, read]) {
    const { part } = await fixture(t)
    const call = callTool(part, { steps: [open, action] }, run)
    const initial = await pending(part)
    await claim(part, initial)
    await finish(part, initial, 'opened')
    const current = await pending(part)
    await claim(part, current)
    await answered(part, 'browser.routine.finish', { ...current, failed: true, handedOff: false, text: 'Stopped. Do not retry.' })
    assert.equal((await call).failed, true)
    assert.deepEqual(stateOf(part), {})
    assert.match((await callTool(part, open, run)).text, /do not retry/i)
  }
})

test('no fresh permission or navigation can be inferred from a missing native receipt', async t => {
  const { part, advance, take } = await timed(t)
  const call = callTool(part, { steps: [open, read] }, run)
  const first = await take(open)
  await advance(45_000)
  await advance(60_000)
  const check = { do: 'confirmopen', id: first.id, url: open.url }
  const probe = await take(check)
  await answered(part, 'browser.routine.finish', { ...probe, failed: true, handedOff: false, text: 'The original navigation is unconfirmed. Do not retry.' })
  assert.equal((await call).failed, true)
  assert.deepEqual(stateOf(part), {})
  assert.throws(() => browserSteps(check, []), /confirmopen/, 'the internal receipt check is not an agent verb')
  assert.match((await callTool(part, open, run)).text, /do not retry/i)
})

test('a read timeout inside a mixed batch does not retry or run a later write', async t => {
  const { part, take, advance } = await timed(t)
  const call = callTool(part, { steps: [open, read, { do: 'click', on: 'e1' }] }, run)
  await finish(part, await take(open), 'opened')
  await take(read)
  await advance(45_000)
  assert.deepEqual(stateOf(part), {})
  assert.equal((await call).failed, true)
})

for (const stop of ['cancel', 'revoke', 'replace', 'close', 'late handoff', 'late challenge']) {
  test(`backoff cannot outlive ${stop}`, async t => {
    const { part, controller, link, advance, take } = await timed(t)
    const caller = new AbortController()
    const call = callTool(part, { steps: [open, read] }, run, caller.signal)
    await finish(part, await take(open), 'opened')
    const previous = await take(read)
    await advance(45_000)
    if (stop === 'cancel') caller.abort()
    if (stop === 'revoke') controller.abort()
    if (stop === 'replace') link.grant = { ...link.grant }
    if (stop === 'close') await part.close?.()
    if (stop === 'late handoff') await finish(part, previous, 'Handed off', true)
    if (stop === 'late challenge') await finish(part, previous, 'Verify you are human')
    await advance(60_000)
    assert.ok(!stateOf(part).routine?.[0]?.id)
    assert.equal((await call).failed, true)
    assert.equal(await claim(part, previous), null)
    if (stop === 'cancel' || stop.startsWith('late')) assert.match((await callTool(part, open, run)).text, /do not retry/i)
  })
}

test('an automation block stops even a successful read before a click, leaving only human handoff', async t => {
  const { part, take } = await timed(t)
  const call = callTool(part, { steps: [open, read, { do: 'click', on: 'e1' }] }, run)
  await finish(part, await take(open), 'opened')
  await finish(part, await take(read), 'Access denied. Automated requests are blocked.')
  assert.equal((await call).failed, true)
  assert.match((await callTool(part, open, run)).text, /do not retry/i)
  const handoff = callTool(part, { do: 'handoff' }, run)
  await finish(part, await take({ do: 'handoff' }), 'shown', true)
  assert.equal((await handoff).failed, false)
  assert.deepEqual(stateOf(part), {})
})

test('failure text alone, even an exact timeout message, never authorizes a retry', async t => {
  const { part, take } = await timed(t)
  const call = callTool(part, { steps: [open, read] }, run)
  await finish(part, await take(open), 'opened')
  await answered(part, 'browser.routine.finish', { ...await take(read), handedOff: false, failed: true, text: 'The page is still loading.' })
  assert.equal((await call).failed, true)
  assert.ok(!stateOf(part).routine?.[0]?.id)
})
