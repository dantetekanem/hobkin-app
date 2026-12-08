import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { reportOutlineHttp, type ReportOutlineSeat } from '../src/report-outline-http.ts'

const harnessId = '11111111-1111-4111-8111-111111111111'
const token = 'synthetic-authentication-token'
const secret = 'SYNTHETIC_PRIVATE_DATA'
const at = '2026-01-02T03:04:05.000Z'
const session = { type: 'session', version: 3, id: 'pi-session-id' }
const report = { id: 'report', at, outcome: 'completed' }
const run = { id: 'run', kind: 'background', harness: 'pi', harnessId, status: 'completed', finishedAt: at, result: { sessionId: session.id } }
const row = (id: string, parentId: string | null, message: unknown) => ({ type: 'message', id, parentId, timestamp: '2026-01-02T04:04:05+01:00', message })
const encode = (rows: unknown[]) => [session, ...rows].map(x => JSON.stringify(x)).join('\n') + '\n'
async function fixture(t: TestContext) {
  const root = await realpath(mkdtempSync(join(tmpdir(), 'report-outline-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'jobs'))
  mkdirSync(join(root, 'runtime'))
  const file = join(root, 'jobs', `${harnessId}.jsonl`)
  writeFileSync(join(root, 'unrelated.jsonl'), secret)
  let reports: unknown[] = [report], mapping: Record<string, unknown> = { run: report }
  let runs: Record<string, typeof run> = { run }
  let epoch = 'epoch', stateReads = 0, rewire = () => {}
  const capture = (): ReportOutlineSeat => ({ home: root, dataRoot: root, epoch, snapshot: () => ({ reports, completedJobReports: mapping }), state: async () => { const state = { runs }; if (++stateReads === 2) rewire(); return state } })
  const handler = reportOutlineHttp(token, capture)
  const server = createServer((req, res) => { if (!handler(req, res)) res.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const address = server.address()
  assert(address && typeof address !== 'string')
  const request = async (body: object = { report: 'report' }, headers: Record<string, string> = {}) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/reports/saved-run`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(root), ...headers }, body: JSON.stringify(body) })
    const text = await response.text()
    assert(!text.includes(secret)); assert(!text.includes(token))
    return { status: response.status, body: JSON.parse(text) }
  }
  return { root, file, request, setReports: (value: unknown[]) => { reports = value }, setMapping: (value: Record<string, unknown>) => { mapping = value }, setRuns: (value: Record<string, typeof run>) => { runs = value }, changeEpoch: () => { epoch = 'different' }, onRecheck: (value: () => void) => { rewire = value; stateReads = 0 } }
}

test('projects only the canonical branch, fixed builtin tool names and normalized timestamps', async t => {
  const f = await fixture(t)
  writeFileSync(f.file, encode([
    row('u', null, { role: 'user', content: secret }),
    row('abandoned', 'u', { role: 'toolResult', toolName: 'write', content: secret }),
    row('a', 'u', { role: 'assistant', content: [{ type: 'thinking', thinking: secret }, { type: 'toolCall', name: 'read', arguments: { path: secret } }, { type: 'toolCall', name: secret, id: secret }] }),
    row('t', 'a', { role: 'toolResult', toolName: 'read', content: secret }),
    { type: 'custom', parentId: 't', id: 'c', timestamp: secret, content: secret },
  ]) + '{"type":')
  assert.deepEqual(await f.request(), { status: 200, body: { ok: true, home: f.root, report: 'report', source: 'saved-branch-outline', total: 6, omitted: 0, skippedFinal: true, entries: [
    { kind: 'user-message', at, tool: null }, { kind: 'assistant-message', at, tool: null }, { kind: 'tool-call', at, tool: 'read' }, { kind: 'tool-call', at, tool: 'other' }, { kind: 'tool-result', at, tool: 'read' }, { kind: 'other', at: null, tool: null },
  ] } })
})

test('rejects unlisted, deleted, ambiguous, active and unproven identities', async t => {
  const f = await fixture(t)
  writeFileSync(f.file, encode([row('u', null, { role: 'user' })]))
  assert.equal((await f.request({ report: 'unknown' })).status, 404)
  f.setReports([]); assert.equal((await f.request()).status, 404); f.setReports([report])
  f.setMapping({ run: report, alien: report }); assert.equal((await f.request()).status, 503); f.setMapping({ run: report })
  for (const patch of [{ status: 'running' }, { status: 'unknown' }, { kind: 'main' }, { legacy: true }, { hobkin: { id: 'durable' } }, { result: { sessionId: 'wrong' } }]) {
    f.setRuns({ run: { ...run, ...patch } }); assert.equal((await f.request()).status, 503)
  }
  f.setRuns({ run, other: { ...run, id: 'other' } }); assert.equal((await f.request()).status, 503)
  f.setRuns({ run }); writeFileSync(join(f.root, 'runtime', 'deleted-reports.json'), JSON.stringify({ version: 1, ids: ['report'] }), { mode: 0o600 }); assert.equal((await f.request()).status, 404)
})

test('refuses stale epochs and ownership, wrong home, origins, extra fields or oversized saved run', async t => {
  const f = await fixture(t)
  writeFileSync(f.file, encode([row('u', null, { role: 'user' })]))
  assert.equal((await f.request(undefined, { 'x-hobkin-home': 'different' })).status, 409)
  assert.equal((await f.request(undefined, { origin: 'https://example.invalid' })).status, 403)
  assert.equal((await f.request(undefined, { authorization: 'Bearer wrong' })).status, 401)
  assert.equal((await f.request({ report: 'report', path: 'unrelated.jsonl' })).status, 400)
  writeFileSync(f.file, 'X'.repeat(2 * 1024 * 1024 + 1)); assert.deepEqual(await f.request(), { status: 413, body: { ok: false, code: 'too-large' } })
  writeFileSync(f.file, encode([row('u', null, {})])); f.onRecheck(() => f.setReports([])); assert.equal((await f.request()).status, 409)
  f.setReports([report]); f.onRecheck(f.changeEpoch); assert.equal((await f.request()).status, 409)
})

test('limits projected outline entries to 256 and counts the omission', async t => {
  const f = await fixture(t)
  writeFileSync(f.file, encode(Array.from({ length: 300 }, (_, i) => row(String(i), i ? String(i - 1) : null, { role: 'user', content: secret }))))
  const result = await f.request()
  assert.equal(result.status, 200); assert.equal(result.body.total, 300); assert.equal(result.body.omitted, 44); assert.equal(result.body.entries.length, 256)
})
