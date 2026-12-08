import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test, type TestContext } from 'node:test'
import type { LudicrousRun, LudicrousState } from '#shared/protocol/ludicrous.ts'
import { ludicrousPlanHttp, type LudicrousPlanSeat } from '../src/ludicrous-plan-http.ts'

const home = '/synthetic/home'
const token = 'synthetic-host-token'
const privateData = 'SYNTHETIC_PRIVATE_DATA'
const publicRun = (id: string) => ({
  id, slug: 'example', name: 'Example project', phase: 'plan-ready' as const, planned: true, tier: 30 as const,
  plan: {
    areas: [{ id: 'foundation', name: `Foundation for ${id}`, depends: [], summary: null }],
    questions: [{ id: 'scope', question: 'Which scope?', options: [{ id: 'small', label: 'Small' }, { id: 'large', label: 'Large' }], pick: 'small', why: 'Start small' }],
  },
})
function state(run: string): LudicrousState {
  const projected = publicRun(run)
  const privateRun = {
    ...projected, idea: privateData, branch: privateData, lines: [privateData], privateMetadata: privateData,
    plan: {
      areas: [{ ...projected.plan.areas[0]!, checks: [privateData] }],
      questions: [{ ...projected.plan.questions[0]!, options: projected.plan.questions[0]!.options.map(option => ({ ...option, command: privateData })), privateMetadata: privateData }],
      checkCommands: [privateData],
    },
  }
  return { run: privateRun as unknown as LudicrousRun, machine: { picked: 30, checks: 0, perAgentMb: 0, spareMb: 0, tiers: [] } }
}

async function fixture(t: TestContext) {
  let seat: LudicrousPlanSeat | null = { home, epoch: 'first', state: state('first') }
  let capture = () => seat
  const route = ludicrousPlanHttp(token, () => capture())
  const server = createServer((req, res) => { if (!route(req, res)) res.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const address = server.address()
  assert(address && typeof address === 'object')
  const request = async (body: object = { run: 'first' }, headers: Record<string, string> = {}, method = 'POST') => {
    const response = await fetch(`http://127.0.0.1:${address.port}/ludicrous/plan/show`, { method, headers: { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home), ...headers }, ...(method === 'POST' ? { body: JSON.stringify(body) } : {}), redirect: 'error' })
    const text = await response.text()
    assert(!text.includes(privateData)); assert(!text.includes(token)); assert.equal(response.headers.get('cache-control'), 'no-store'); assert.equal(response.headers.get('location'), null)
    return { status: response.status, body: JSON.parse(text) }
  }
  return { request, publish: (next: LudicrousState | undefined) => { seat = { home, epoch: 'first', state: next } }, loseOwner: () => { seat = null }, capture: (next: () => LudicrousPlanSeat | null) => { capture = next } }
}

test('shows only the exact current published plan and never returns private command fields', async t => {
  const f = await fixture(t)
  assert.deepEqual(await f.request(), { status: 200, body: { ok: true, home, run: publicRun('first') } })
  assert.equal((await f.request({ run: 'second' })).status, 404)
  const next = state('second')
  f.publish(next)
  const before = JSON.stringify(next)
  assert.equal((await f.request()).status, 404)
  assert.deepEqual(await f.request({ run: 'second' }), { status: 200, body: { ok: true, home, run: publicRun('second') } })
  assert.equal(JSON.stringify(next), before, 'read did not alter the published view')
  next.run!.phase = 'stopped'
  assert.deepEqual(await f.request({ run: 'second' }), { status: 200, body: { ok: true, home, run: { ...publicRun('second'), phase: 'stopped' } } })
})

test('refuses ineligible or unavailable publication and stale owner capture', async t => {
  const f = await fixture(t)
  const next = state('first')
  f.publish(next)
  next.run!.planned = false
  assert.equal((await f.request()).status, 503)
  next.run!.planned = true
  next.run!.phase = 'planning'
  assert.equal((await f.request()).status, 503)
  next.run!.phase = 'plan-ready'
  next.run!.plan = null
  assert.equal((await f.request()).status, 503)
  f.publish(undefined)
  assert.equal((await f.request()).status, 503)
  f.loseOwner()
  assert.equal((await f.request()).status, 503)
  let captures = 0
  f.capture(() => ({ home, epoch: String(++captures), state: state('first') }))
  assert.deepEqual(await f.request(), { status: 409, body: { ok: false, code: 'stale' } })
  f.capture(() => { throw Error(privateData) })
  assert.equal((await f.request()).status, 503)
})

test('requires exact request, loopback authority, no Origin, authentication and matching selected home', async t => {
  const f = await fixture(t)
  assert.equal((await f.request(undefined, { 'x-hobkin-home': '/wrong' })).status, 409)
  assert.equal((await f.request(undefined, { origin: 'https://example.invalid' })).status, 403)
  assert.equal((await f.request(undefined, { authorization: 'Bearer wrong' })).status, 401)
  assert.equal((await f.request(undefined, {}, 'GET')).status, 405)
  assert.equal((await f.request({ run: 'first', path: 'unrelated' })).status, 400)
  assert.equal((await f.request({ run: '../first' })).status, 400)
  assert.equal((await f.request({ run: 'x'.repeat(4096) })).status, 413)
})
