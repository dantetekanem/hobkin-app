import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { copyFileSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('real CLI saves one visual scalar by exact version in the running host', async t => {
  const directory = temporaryDirectory(t)
  const home = join(directory, 'home')
  const host = await hostFor(t, { root: home, integrationFolder: [], keychain: false, scripted: { reply: () => ({ text: 'Fixture' }) } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const path = join(home, 'ui-settings.json')
  const run = (args: string[], root = home) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, [entry, 'settings', ...args, '--json', '--home', root], { cwd: directory, timeout: 15_000, env: { ...process.env, HOBKIN_HOME: home } }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
  })
  const revision = async () => {
    const result = await run(['revision'])
    assert.equal(result.code, 0, result.stderr)
    return JSON.parse(result.stdout).version as string
  }
  const set = (key: string, value: string, version: string, root = home) => run(['set', key, value, '--if-version', version], root)
  assert.equal(await revision(), 'missing')
  const created = await set('movement', 'still', 'missing')
  assert.equal(created.code, 0, created.stderr)
  assert.deepEqual(JSON.parse(created.stdout), { source: 'saved window preferences', status: 'saved', key: 'movement', value: 'still', version: await revision() })
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { movement: 'still' })
  writeFileSync(path, JSON.stringify({ movement: 'still', sound: false, newHobkin: { draft: 'private' }, futureKey: { private: 123 } }), { mode: 0o600 })
  const initial = await revision()
  const alias = join(directory, 'alias')
  symlinkSync(home, alias)
  const competing = await Promise.all([set('fontSize', 'large', initial, alias), set('backgroundOpacity', '0.5', initial)])
  assert.equal(competing.filter(result => result.code === 0).length, 1)
  assert.match(competing.find(result => result.code === 1)!.stderr, /conflict|stale/i)
  const saved = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(saved.sound, false)
  assert.deepEqual(saved.newHobkin, { draft: 'private' })
  assert.deepEqual(saved.futureKey, { private: 123 })
  const wrong = join(directory, 'wrong')
  mkdirSync(join(wrong, 'client'), { recursive: true })
  copyFileSync(join(home, 'config.json'), join(wrong, 'config.json'))
  writeFileSync(join(wrong, 'client', 'host.json'), readFileSync(join(home, 'client', 'host.json')), { mode: 0o600 })
  for (const [key, input, typed] of [['movement', 'system', 'system'], ['animationIdleSeconds', '90', 90], ['messageReveal', 'blocks', 'blocks'], ['typeFace', 'figtree', 'figtree'], ['fontSize', 'small', 'small'], ['backgroundOpacity', '0.1', 0.1]] as const) {
    const updated = await set(key, input, await revision())
    assert.equal(updated.code, 0, updated.stderr)
    assert.equal(JSON.parse(updated.stdout).value, typed)
    assert.equal(JSON.parse(readFileSync(path, 'utf8'))[key], typed)
  }
  const latest = await revision()
  const before = readFileSync(path)
  const endpoint = `http://127.0.0.1:${host.port}/settings/set`
  const headers = { authorization: `Bearer ${host.token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(home) }
  const body = { key: 'movement', value: 'still', version: latest }
  for (const [override, requestBody, status] of [[{ origin: 'http://localhost' }, body, 403], [{ authorization: 'Bearer nope' }, body, 401], [{ 'x-hobkin-data-root': 'wrong' }, body, 409], [{}, { ...body, key: 'sound', value: true }, 400], [{}, { ...body, key: 'animationIdleSeconds', value: '90' }, 400], [{}, { ...body, extra: 'private' }, 400]] as const) {
    const response = await fetch(endpoint, { method: 'POST', headers: { ...headers, ...override }, body: JSON.stringify(requestBody) })
    assert.equal(response.status, status)
    assert.equal(response.headers.get('access-control-allow-origin'), null)
    const text = await response.text()
    assert.ok(!text.includes(host.token) && !text.includes('private'))
  }
  for (const result of await Promise.all([set('sound', 'true', latest), set('newHobkin', 'private', latest), set('movement', '"still"', latest), set('animationIdleSeconds', '2.5', latest), set('backgroundOpacity', '0.01', latest), set('backgroundOpacity', '0.099999999999999999', latest), set('animationIdleSeconds', '90\n', latest), set('movement', 'lively', latest, wrong)])) {
    assert.equal(result.code, 1)
    assert.equal(result.stdout, '')
    assert.ok(!result.stderr.includes('private'))
  }
  assert.deepEqual(readFileSync(path), before)
  writeFileSync(path, '{private', { mode: 0o600 })
  assert.equal((await run(['revision'])).code, 1)
  assert.equal((await set('movement', 'lively', latest)).code, 1)
  assert.equal(readFileSync(path, 'utf8'), '{private')
  rmSync(path)
  rmSync(join(home, 'client', 'host.json'))
  assert.equal(await revision(), 'missing')
  const offline = await set('movement', 'still', 'missing')
  assert.equal(offline.code, 1)
  assert.match(offline.stderr, /No verified running Hobkin host/)
  assert.equal(await revision(), 'missing')
  let requests = 0
  const uncertain = createServer((request, response) => {
    requests++
    request.resume()
    response.writeHead(200, { 'content-type': 'application/json', connection: 'close' }).end(JSON.stringify({ status: 'saved', version: host.token, private: 'do not print' }))
  })
  await new Promise<void>(resolve => uncertain.listen(0, '127.0.0.1', resolve))
  afterTest(t, () => uncertain.close())
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port: (uncertain.address() as AddressInfo).port, token: host.token, pid: process.pid }), { mode: 0o600 })
  const lost = await set('movement', 'still', 'missing')
  assert.equal(lost.code, 1)
  assert.match(lost.stderr, /indeterminate after dispatch/)
  assert.ok(!lost.stderr.includes('do not print') && !lost.stderr.includes(host.token))
  assert.equal(lost.stdout, '')
  assert.equal(requests, 1)
  assert.equal(await revision(), 'missing')
})
