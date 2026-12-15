import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as store from 'hobkin/src/cli/work/store.mjs'
import * as workCommands from 'hobkin/src/cli/work/commands.mjs'
import { planWork } from 'hobkin/src/cli/work/plan.mjs'
import type { HobkinSnapshot } from 'hobkin/src/cli/application.mjs'
import { outsidePaused, queueInSight } from '../../ui/src/features/work/queue-rows.ts'
import { workFrom } from '../src/work.ts'
import { workInspectHttp, type WorkInspectSeat } from '../src/work-inspect-http.ts'
import { wholeQueue } from '../src/work-queue.ts'
import { itemsReader } from '../src/work-items.ts'

const { chooseProject, fileItem, setProjectPaused, updateItem, readMode, workloadOf } = store
const { writeMode, requestAllowance } = store as unknown as {
  writeMode(root: string, change: Record<string, unknown>): unknown
  requestAllowance(root: string, request: { limit: number; proposed: number; used: number }): unknown
}

function fileContents(root: string) {
  return Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => {
    const path = join(entry.parentPath, entry.name)
    return [path, readFileSync(path).toString('base64')]
  }))
}

test('named Work GETs inspect the full canonical queue, workload and allowance without touching the owner or files', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-work-read-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, 'data')
  mkdirSync(root)
  const repo = join(home, 'repo')
  mkdirSync(repo)
  execFileSync('git', ['init', '-q', repo])
  const { slug } = chooseProject(root, repo, 'important')
  const key = (id: string) => `item:${slug}:${id}`
  const fixture = { kind: 'fix', brief: 'Fixture only.', urgent: true }
  const items = Array.from({ length: 55 }, (_, i) => fileItem(root, slug, { ...fixture, key: `task-${i}`, title: `Task ${i}` }))
  const linked = fileItem(root, slug, { key: 'linked', kind: 'fix', title: 'Linked task', brief: 'Fixture only.', issue: { repo: 'fixture/repo', number: 3 } } as never)
  updateItem(root, slug, linked.id, { pr: 'https://github.com/fixture/repo/pull/9' })
  const skipped = key(items[0]!.id)
  const picked = key(items[1]!.id)
  writeMode(root, { enabled: true, pausedAt: new Date().toISOString(), queueSkipped: [skipped], queueNext: [picked], agents: 4, dailyTokens: 500, changesADay: 2, reviewPulls: 'both' })
  requestAllowance(root, { limit: 500, proposed: 1000, used: 500 })
  const before = fileContents(root)
  const workers = [{ id: 'work:test', slug, item: items[2]!.id, startedAt: new Date().toISOString() }]
  const outlook = () => ({ running: workers, checks: 0, lastStartAt: null })
  const app = { director: { outlook } }
  let seat: WorkInspectSeat | null = { home, dataRoot: root, epoch: 'fixture-epoch', app }
  let replaceOnCapture = false
  let calls = 0
  const token = 'named-nonce-work-read-fixture'
  const handler = workInspectHttp(token, () => {
    calls++
    if (replaceOnCapture && calls === 2 && seat) return { ...seat, epoch: 'new-epoch' }
    return seat
  })
  const server = createServer((request, response) => { if (!handler(request, response)) response.writeHead(404).end() })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())))
  const port = (server.address() as AddressInfo).port
  const get = (path: string, options: RequestInit = {}) => fetch(`http://127.0.0.1:${port}${path}`, { ...options, headers: { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home), ...options.headers } })
  const queueResponse = await get('/work/queue')
  assert.equal(queueResponse.status, 200)
  const queue = await queueResponse.json()
  assert.equal(queue.enabled, true)
  const expected = wholeQueue(planWork(root, outlook()), itemsReader(() => root))
  assert.deepEqual(queue.rows.map((row: { paused: boolean; actions: string[] }) => { const { paused, actions, ...canonical } = row; assert.equal(paused, false); return canonical }), expected.rows)
  assert.ok(queue.rows.length > 50)
  assert.deepEqual(queue.rows.find((row: { key: string }) => row.key === skipped).actions, ['back'])
  assert.equal(queue.rows.find((row: { key: string }) => row.key === picked).picked, true)
  assert.equal(queue.rows.some((row: { key: string }) => row.key === key(items[2]!.id)), false)
  assert.equal(queue.previewKeys.length, 5, 'blocked P0s do not expand the preview')
  const link = queue.rows.find((row: { key: string }) => row.key === key(linked.id))
  assert.equal(link.issue.url, 'https://github.com/fixture/repo/issues/3')
  assert.equal(link.pr, 'https://github.com/fixture/repo/pull/9')
  const scoped = await (await get(`/work/queue?project=${encodeURIComponent(slug)}`)).json()
  assert.deepEqual(scoped.rows, queue.rows.filter((row: { slug: string }) => row.slug === slug))
  assert.equal((await get('/work/queue?project=similarly-named')).status, 404)
  assert.equal((await get(`/work/queue?project=${slug}&project=${slug}`)).status, 400)
  const workloadResponse = await get('/work/workload')
  assert.equal(workloadResponse.status, 200)
  const workload = await workloadResponse.json()
  assert.deepEqual(workload.workload, workloadOf(readMode(root)))
  assert.equal(workload.holding.kind, 'paused')
  assert.equal(workload.allowance.at, (readMode(root).allowanceRequest as { at: string }).at)
  assert.equal(workload.allowance.proposed, 1000)
  assert.equal((await get('/work/workload', { method: 'POST' })).status, 405)
  assert.equal((await get('/work/queue', { headers: { authorization: 'Bearer wrong' } })).status, 401)
  assert.equal((await get('/work/queue', { headers: { origin: 'http://localhost' } })).status, 403)
  assert.equal((await get('/work/queue', { headers: { 'x-hobkin-home': 'other' } })).status, 409)
  calls = 0
  replaceOnCapture = true
  assert.equal((await get('/work/queue')).status, 409)
  replaceOnCapture = false
  assert.deepEqual(fileContents(root), before)
  assert.equal(workers.length, 1)
  setProjectPaused(root, slug, true)
  const paused = await (await get(`/work/queue?project=${slug}`)).json()
  assert.ok(paused.rows.every((row: { paused: boolean }) => row.paused))
  assert.deepEqual(paused.previewKeys, [])
  assert.ok(paused.queued > 0, 'paused is distinct from empty')
  writeMode(root, { allowanceRequest: { ...(readMode(root).allowanceRequest as object), day: 'Expired fixture day' } })
  assert.equal((await (await get('/work/workload')).json()).allowance, null)
  writeMode(root, { enabled: false })
  const off = await (await get('/work/workload')).json()
  assert.equal(off.enabled, false)
  assert.equal(off.holding.kind, 'off')
  assert.equal(off.allowance, null)

  // The more urgent paused project alone has enough work to fill the status cut. Its skipped item still survives.
  const readyRepo = join(home, 'ready')
  execFileSync('git', ['init', '-q', readyRepo])
  const readyProject = chooseProject(root, readyRepo, 'casual')
  writeMode(root, { enabled: true, pausedAt: null, autoPick: true, dailyTokens: 10_000_000 })
  workers.length = 0
  const { workStatus } = workCommands as unknown as { workStatus: (root: string, outlook: Record<string, unknown>) => HobkinSnapshot['work'] }
  const status = workFrom({ work: workStatus(root, outlook()), waiting: null })
  assert.ok(status)
  assert.equal(status.queue.filter(row => !row.skipped).length, 50)
  assert.equal(status.queue[0]?.key, `study:${readyProject.slug}`, 'runnable work survives the cut')
  assert.equal(status.queue[0]?.waiting, null)
  assert.equal(status.queue.at(-1)?.key, skipped)
  const page = queueInSight(outsidePaused(status.queue, new Set([slug])).rows, false)
  const ranked = await (await get('/work/queue')).json()
  assert.equal(ranked.rows[0]?.key, `study:${readyProject.slug}`)
  assert.deepEqual(ranked.previewKeys, page.rows.map(row => row.key))

  setProjectPaused(root, slug, false)
  writeMode(root, { queueSkipped: [skipped, `study:${slug}`] }) // Skip the study so its urgent items can run.
  const manyReady = workFrom({ work: workStatus(root, outlook()), waiting: null })
  assert.ok(manyReady)
  const preview = queueInSight(manyReady.queue.filter(row => row.slug === slug), false).rows
  const scopedReady = await (await get(`/work/queue?project=${encodeURIComponent(slug)}`)).json()
  assert.equal(preview.length, 50, 'ready P0s stay in sight past five, up to the status cut')
  assert.ok(scopedReady.rows.length > preview.length, 'the CLI still lists the full queue')
  assert.deepEqual(scopedReady.previewKeys, preview.map(row => row.key))
  seat = null
  assert.equal((await get('/work/workload')).status, 503)
})
