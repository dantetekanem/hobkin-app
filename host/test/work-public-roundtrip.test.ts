import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chooseProject, fileItem, readMode, readItems } from 'hobkin/src/cli/work/store.mjs'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('headless public Work reads and exact Start now denial use the actual application host, without starting Work', { timeout: 60_000 }, async t => {
  const directory = temporaryDirectory(t)
  const home = join(directory, 'home')
  const project = join(directory, 'harbor')
  const other = join(directory, 'other')
  mkdirSync(project)
  mkdirSync(other)
  const { slug } = chooseProject(home, project, 'important')
  const second = chooseProject(home, other, 'important').slug
  const { id } = fileItem(home, slug, { key: 'fixture', kind: 'fix', title: 'Twin fixture', brief: 'Read only.' })
  const twin = fileItem(home, second, { key: 'fixture', kind: 'fix', title: 'Twin fixture', brief: 'Read only.' }).id
  const key = `item:${slug}:${id}`
  const twinKey = `item:${second}:${twin}`
  let modelCalls = 0
  const host = await hostFor(t, { root: home, integrationFolder: [], keychain: false, scripted: { reply: () => { modelCalls++; return { text: 'Unexpected model call' } } } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  // This protocol client observes the owner but supplies no UI drive or confirmation window.
  const run = (...args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, [entry, ...args, '--home', home], { cwd: directory, timeout: 15_000, env: { HOME: directory, HOBKIN_HOME: home, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' } }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
  })
  const success = async (...args: string[]) => {
    const result = await run('work', ...args)
    assert.equal(result.code, 0, `${result.stdout}\n${result.stderr}`)
    return JSON.parse(result.stdout)
  }
  const get = async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${host.port}${path}`, { headers: { authorization: `Bearer ${host.token}`, 'x-hobkin-home': encodeURIComponent(home) } })
    assert.equal(response.status, 200, `actual host did not serve ${path}`)
    return response.json()
  }
  const capture = () => ({ mode: readMode(home), items: [readItems(home, slug), readItems(home, second)], modelCalls })
  const assertOff = async () => {
    const { on, running } = await success('status')
    assert.deepEqual({ on, running }, { on: false, running: 0 })
    assert.equal(modelCalls, 0)
  }
  await assertOff()
  const before = capture()
  const queue = await get('/work/queue')
  assert.equal(queue.home, home)
  assert.equal(queue.enabled, false)
  assert.ok(queue.rows.some((row: { key: string }) => row.key === key))
  assert.ok(queue.rows.some((row: { key: string }) => row.key === twinKey))
  const details = await success('queue', '--details', '--project', slug)
  assert.equal(details.epoch, queue.epoch)
  assert.equal(details.project, slug)
  assert.ok(details.rows.some((row: { key: string }) => row.key === key))
  assert.ok(details.rows.every((row: { slug: string }) => row.slug === slug))
  assert.equal((await success('queue-row', key)).row.key, key)
  const missing = await run('work', 'queue-row', `item:${slug}:missing`)
  assert.notEqual(missing.code, 0)
  assert.match(`${missing.stdout}\n${missing.stderr}`, /exact.*row not found/i)
  const load = await get('/work/workload')
  assert.equal(load.enabled, false)
  assert.equal(load.epoch, queue.epoch)
  assert.deepEqual((await success('workload', 'show')).workload, load.workload)
  assert.deepEqual(capture(), before, 'inspection is read-only')
  const preview = await success('start-now', key, '--preview')
  assert.equal(preview.status, 'preview')
  assert.deepEqual(capture(), before)
  const denied = await run('work', 'start-now', key)
  if (denied.code === 0) {
    const receipt = JSON.parse(denied.stdout)
    assert.equal(receipt.status, 'held')
    assert.ok(receipt.reason)
  } else {
    assert.match(`${denied.stdout}\n${denied.stderr}`, /cancelled|unavailable/i)
  }
  await assertOff()
  assert.deepEqual(capture(), before, 'the scripted owner must not authorize or spend on this exact row')
})
