import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { main } from 'hobkin/src/cli/main.mjs'
import { SKILLS_UNKNOWN } from '#shared/pi-resources/wire.ts'
import { createToken } from '../src/access.ts'
import { catalogReader } from '../src/catalog-read.ts'
import { writeHostFile } from '../src/host-file.ts'
import { UiDrive } from '../src/ui-drive.ts'
import { uiDriveHttp } from '../src/ui-drive-http.ts'
import { afterTest, temporaryDirectory } from './support.ts'

test('catalog reads use fresh local data with no attached window, including inside a background turn', async t => {
  const home = temporaryDirectory(t), token = createToken()
  let epoch = 'first', head = 'a'.repeat(40), reads = 0
  const drive = new UiDrive({ root: home, captureEpoch: () => epoch })
  const reader = catalogReader({
    capture: () => ({ home, epoch, dataRoot: home }), work: () => null, pulls: () => null,
    reviews: { list: () => {
      reads++
      return { reviews: [{ id: 'pr:fixture/repo/186', kind: 'pull', title: 'Fixture', project: 'fixture/repo',
        state: 'preparing', head, phase: 'queued', updatedAt: '2026-01-01T00:00:00Z', error: null }] }
    } },
    skills: { state: SKILLS_UNKNOWN, read: async () => assert.fail('no file requested'), refresh: async () => {
      epoch = 'replacement'
      return { ...SKILLS_UNKNOWN, settings: '/fixture/settings.json', readAt: '2026-01-01T00:00:00.000Z', error: null }
    } },
  })
  const routes: string[] = []
  let oldHost = false
  const serve = uiDriveHttp(token, drive, undefined, reader)
  const server = createServer((req, res) => {
    routes.push(req.url ?? '')
    if (oldHost || !serve(req, res)) res.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  afterTest(t, () => { drive.close(); server.close() })
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  writeHostFile(home, { token, port: address.port, pid: process.pid })
  const cli = async (...args: string[]) => {
    let out = ''
    await main([...args, '--home', home], { write: text => { out += text } }, { env: { HOBKIN_TURN: 'fixture' } })
    return JSON.parse(out)
  }
  const list = await cli('reviews', 'list', '--project', 'fixture/repo')
  assert.equal(list.view.reviewJourney.rows[0].head, head)
  assert.equal(list.view.reviewJourney.rows[0].standing, 'waits')
  head = 'b'.repeat(40)
  const show = await cli('reviews', 'show', 'pr:fixture/repo/186', '--json')
  assert.equal(show.view.reviewJourney.rows[0].head, head)
  assert.equal(show.source, 'live-host')
  assert.deepEqual((await cli('reviews', 'list', '--saved')).rows, [])
  await assert.rejects(cli('skills', 'search', 'rails'), /catalog unavailable/i, 'owner changed during the read')
  await assert.rejects(cli('reviews', 'show', 'pr:fixture/repo/186', '--part', 'overview', '--repo', 'fixture/repo', '--head', head, '--layer', '#186'), /operator details/)
  assert.deepEqual(routes, ['/catalog/read', '/catalog/read', '/catalog/read'])

  const post = async (path: string, action: object, root = home, key = token) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`,
        'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(root) },
      body: JSON.stringify({ v: 1, action }),
    })
    assert.ok(!(await response.text()).includes(token))
    return response.status
  }
  const lookup = { kind: 'review-journey', op: 'list' }
  assert.equal(await post('/catalog/read', lookup, home, 'wrong'), 401)
  assert.equal(await post('/catalog/read', lookup, '/other'), 503)
  assert.equal(await post('/catalog/read', { kind: 'skills-drive', op: 'open' }), 400)
  assert.equal(await post('/ui/run', lookup), 400)
  assert.equal(await post('/ui/run', { kind: 'skills-drive', op: 'show', path: '/fixture/SKILL.md' }), 400)
  assert.equal(reads, 2)

  oldHost = true
  routes.length = 0
  await assert.rejects(cli('reviews', 'list'), /unavailable.*--saved.*history/i)
  await assert.rejects(cli('skills', 'list'), /catalog unavailable/i)
  assert.deepEqual(routes, ['/catalog/read', '/catalog/read'], 'no retry through the visible window')
})

test('no host means unavailable, never an implicit history read or a window request', async t => {
  const home = temporaryDirectory(t)
  const cli = (...args: string[]) => main([...args, '--home', home], { write: () => assert.fail('unexpected result') })
  await assert.rejects(cli('reviews', 'list'), /live review queue unavailable.*--saved.*history/i)
  await assert.rejects(cli('reviews', 'show', 'pr:fixture/repo/186'), /live review queue unavailable/i)
  await assert.rejects(cli('skills', 'search', 'rails'), /catalog unavailable/i)
})
