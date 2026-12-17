import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, realpathSync, renameSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseBlogIllustration } from '#shared/protocol/blog-illustration.ts'
import { nativeBlogIllustration } from '../src/blog-illustration.ts'
import type { AgentLaunchSeat } from '../src/agent-launch-http.ts'
import { temporaryDirectory } from './support.ts'

function fixture(t: Parameters<typeof temporaryDirectory>[0], start: AgentLaunchSeat['start']) {
  const home = realpathSync(temporaryDirectory(t))
  const cwd = join(home, 'Blog folder')
  mkdirSync(cwd)
  const seat = { home, dataRoot: home, epoch: randomUUID() }
  const now = 1_000_000
  const text = 'Illustrate the new article.\nKeep a violet palette and do not publish.'
  const frame = { id: randomUUID(), epoch: seat.epoch, submittedAt: now, request: `/illustrate ${cwd} :: ${text}` }
  const receive = nativeBlogIllustration({ capture: () => ({ ...seat }), start }, () => now)
  const submit = (patch: Record<string, unknown> = {}, signal = new AbortController().signal, current?: () => boolean) => receive(JSON.stringify({ ...frame, ...patch }), signal, current)
  return { cwd, home, seat, text, frame, submit }
}

test('only the exact typed illustration shape leaves Chat as a native launch request', () => {
  assert.deepEqual(parseBlogIllustration('/illustrate /a blog :: the cover\nUse violet.'), { cwd: '/a blog', text: 'the cover\nUse violet.' })
  for (const input of ['Start the Antigravity agent for the blog illustration', '"/illustrate /blog :: the cover"', '/illustrate ~ :: the cover', '/illustrate /blog', '/illustrate /blog :: ', '/illustrate /blog :: /deploy', '/illustrate /blog :: a\u202eb', '/illustrate /blog :: ' + 'a'.repeat(12_289)]) {
    assert.equal(parseBlogIllustration(input), null, input.slice(0, 80))
  }
})

test('a private submit launches exactly one local Antigravity turn with only its exact brief and folder', async t => {
  let starts = 0
  const f = fixture(t, (args, binding, plan, pin, signal, assertPlacement) => {
    starts++
    assert.deepEqual(args, { cwd: f.cwd, text: f.text, title: 'Blog illustration', engine: { kind: 'antigravity' } })
    assert.deepEqual(plan, { cwd: f.cwd, title: 'Blog illustration', engine: { kind: 'antigravity' }, firstMessage: 'send', grant: 'none', transfer: [] })
    assert.deepEqual(binding, f.seat)
    assert.equal(pin, undefined)
    assert.equal(signal.aborted, false)
    assert.equal(assertPlacement?.(), undefined)
    return { id: 'deadbeef', run: 'hobkin:deadbeef:1' }
  })
  const [started, replay, retarget] = await Promise.all([f.submit(), f.submit(), f.submit({ request: `/illustrate ${f.cwd} :: A different task` })])
  assert.deepEqual(started, { type: 'result', id: f.frame.id, ok: true, value: { id: 'deadbeef', run: 'hobkin:deadbeef:1' } })
  assert.equal(replay, null)
  assert.equal(retarget, null)
  assert.equal(starts, 1)
})

test('invalid, expired, wrong-owner, and cancelled frames do not launch; a symlink does not select a different folder', async t => {
  let starts = 0
  const f = fixture(t, () => { starts++; throw Error('unexpected effect') })
  symlinkSync(f.cwd, join(f.home, 'link'))
  assert.equal(await f.submit({ approved: true }), null)
  for (const patch of [
    { epoch: randomUUID() }, { submittedAt: f.frame.submittedAt - 60_001 }, { submittedAt: f.frame.submittedAt + 10_000 },
    { request: `/illustrate ${join(f.home, 'link')} :: wrong path` }, { request: `Start the Antigravity agent for the blog illustration` },
  ]) assert.equal((await f.submit({ id: randomUUID(), ...patch }))?.ok, false)
  assert.equal((await f.submit({}, AbortSignal.abort()))?.ok, false)
  assert.equal((await f.submit({}, new AbortController().signal, () => false))?.ok, false)
  assert.equal(starts, 0)
})

test('a replaced folder fails at native admission and cannot replay, even after definitive refusal', async t => {
  let starts = 0
  const f = fixture(t, (_args, _binding, _plan, _pin, _signal, assertPlacement) => {
    starts++
    renameSync(f.cwd, `${f.cwd} old`)
    mkdirSync(f.cwd)
    assert.throws(() => assertPlacement?.(), /folder changed/)
    throw Object.assign(Error('not admitted'), { code: 'LAUNCH_REFUSED' })
  })
  assert.equal((await f.submit())?.ok, false)
  assert.equal(await f.submit(), null)
  assert.equal(starts, 1)
})
