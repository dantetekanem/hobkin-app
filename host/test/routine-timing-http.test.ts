import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, realpathSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { routineTimingHttp, type RoutineTimingSeat } from '../src/routine-timing-http.ts'
import { runRoutineTiming } from 'hobkin/src/cli/routine-timing.mjs'
import { initialize } from 'hobkin/src/cli/config.mjs'
// @ts-expect-error The JS native writer is intentionally not exposed as a host API.
import { changeSchedule } from 'hobkin/src/cli/schedules.mjs'

test('authenticated timing endpoint previews and discards without write, rejects denial and stale seat, saves only confirmed exact edit', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'routine-timing-http-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  initialize(home, { cwd: home })
  const folder = join(home, 'routines', 'daily')
  mkdirSync(folder, { recursive: true })
  const path = join(folder, 'exact.md')
  const original = `---\n${JSON.stringify({ id: 'exact', title: 'Exact', enabled: false, at: '07:00', timezone: 'UTC', effort: 'low', harness: 'pi', cwd: home, context: [] })}\n---\nPrivate body, do not disclose.\n`
  writeFileSync(path, original)
  let approvals = 0, writes = 0, mode = 'decline', epoch = 'first'
  const seat = (): RoutineTimingSeat => ({ home, dataRoot: home, epoch, save: async (id, edit) => { writes++; return changeSchedule(home, id, edit) } })
  const token = 'fixture-private-token'
  const serve = routineTimingHttp(token, seat, async () => { approvals++; if (mode === 'switch') epoch = 'other'; return mode !== 'decline' })
  const server = createServer((req, res) => { if (!serve(req, res)) res.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  mkdirSync(join(home, 'client'), { recursive: true })
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port: address.port, token }))
  const run = (...args: string[]) => runRoutineTiming(home, ['times', 'exact', ...args, '--json'])
  const raw = (authorization: string, root: string) => fetch(`http://127.0.0.1:${address.port}/routine-timing`, {
    method: 'POST', headers: { authorization, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(root) },
    body: JSON.stringify({ args: ['times', 'exact'] }),
  })
  assert.equal((await raw('Bearer wrong-token', home)).status, 401)
  assert.equal((await raw(`Bearer ${token}`, `${home}/other`)).status, 409)
  const preview = JSON.parse(await run('--at', '08:00'))
  assert.equal(preview.status, 'draft')
  assert.equal(preview.timing.at, '08:00')
  await run('--discard')
  assert.equal(approvals, 0)
  assert.equal(writes, 0)
  assert.equal(readFileSync(path, 'utf8'), original)
  const save = ['--at', '08:00', '--expected-definition', preview.expectedDefinition, '--save']
  await assert.rejects(run(...save), /declined/)
  mode = 'switch'
  await assert.rejects(run(...save), /stale/)
  assert.equal(writes, 0)
  assert.equal(readFileSync(path, 'utf8'), original)
  mode = 'allow'
  const saved = JSON.parse(await run(...save))
  assert.equal(saved.status, 'saved')
  assert.equal(saved.enabled, false)
  assert.equal(saved.timing.at, '08:00')
  assert.equal(saved.nextOccurrence, null)
  assert.equal(saved.previewOccurrences.length, 5)
  assert.equal(writes, 1)
  assert.equal(approvals, 3)
  assert.match(readFileSync(path, 'utf8'), /Private body, do not disclose\./)
  assert.equal(JSON.stringify(saved).includes('Private body'), false)
  await assert.rejects(run(...save), /stale/)
  assert.equal(writes, 1)
  assert.equal(approvals, 3)
})
