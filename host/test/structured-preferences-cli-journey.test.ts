import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { initialize } from 'hobkin/src/cli/config.mjs'
import { DEFAULT_WORKING_VERBS } from 'hobkin/src/cli/structured-preferences.mjs'
import { createToken } from '../src/access.ts'
import { uiPreferencesHttp } from '../src/ui-preferences-http.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('CLI versioned tool-color and working-verbs saves travel through the pinned HTTP owner', async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'structured-cli-')))
  const home = join(directory, 'home')
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  initialize(home, { cwd: directory })
  mkdirSync(join(home, 'client'), { recursive: true, mode: 0o700 })
  const path = join(home, 'ui-settings.json')
  const initial = {
    toolColors: { Bash: '#222222', 'custom:other': '#345678' },
    workingVerbs: { thinking: 'Ponder', running: 'Race', working: 'Craft' },
    future: { untouched: true },
  }
  writeFileSync(path, JSON.stringify(initial), { mode: 0o600 })
  const token = createToken()
  const requests: string[] = []
  let observations = 0
  const serve = uiPreferencesHttp(token, () => ({ home, dataRoot: home, epoch: 'fixture-owner' }), () => { observations++; return 'applied' })
  serve.pin(home, home)
  const server = createServer((request, response) => {
    requests.push(`${request.method} ${request.url}`)
    if (!serve(request, response)) response.writeHead(404).end()
  })
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port: (server.address() as AddressInfo).port, token, pid: process.pid }), { mode: 0o600 })

  const cli = (words: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, [entry, ...words, '--json', '--home', home], {
      cwd: directory, timeout: 15_000,
      env: { PATH: process.env.PATH, HOME: directory, HOBKIN_HOME: home },
    }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
  })
  const revision = () => createHash('sha256').update(readFileSync(path)).digest('hex')
  const bytes = () => readFileSync(path)
  const disk = () => JSON.parse(bytes().toString('utf8'))
  const observed = { status: 'not observed' }
  const succeeded = async (words: string[]) => {
    const result = await cli(words)
    assert.equal(result.code, 0, `${words.slice(0, 2).join(' ')}: ${result.stderr}`)
    const receipt = JSON.parse(result.stdout)
    assert.equal(receipt.source, 'saved window preferences')
    assert.equal(receipt.version, revision())
    assert.deepEqual(receipt.window, observed)
    assert.deepEqual(receipt.effective, observed)
    return receipt
  }
  const save = async (words: string[], version: string) => {
    const receipt = await succeeded([...words, '--if-version', version])
    assert.equal(receipt.status, 'saved')
    assert.notEqual(receipt.version, version)
    return receipt.version as string
  }

  // Two independent readers base their edits on the same file revision. Show is local and read-only.
  const startingBytes = bytes()
  const colors = await succeeded(['tool-color', 'show'])
  const verbs = await succeeded(['working-verbs', 'show'])
  assert.deepEqual(colors.values, { bash: '#222222', 'custom:other': '#345678' })
  assert.deepEqual(verbs.values, initial.workingVerbs)
  assert.equal(colors.version, verbs.version)
  assert.deepEqual(bytes(), startingBytes)
  assert.deepEqual(requests, [])

  const tool = 'custom:vendor.tool'
  const colorVersion = await save(['tool-color', 'set', 'Custom:Vendor.Tool', '#A1B2C3'], colors.version)
  assert.deepEqual(disk(), { ...initial, toolColors: { ...initial.toolColors, [tool]: '#a1b2c3' } })
  assert.deepEqual((await succeeded(['tool-color', 'show', tool])).values, { [tool]: '#a1b2c3' })

  // The other reader's attempted write must be refused, with the already committed bytes unchanged.
  const committed = bytes()
  const stale = await cli(['working-verbs', 'set', 'running', 'Stale draft', '--if-version', verbs.version])
  assert.equal(stale.code, 1)
  assert.equal(stale.stdout, '')
  assert.match(stale.stderr, /version conflict.*stale/i)
  assert.deepEqual(bytes(), committed)

  const resetVersion = await save(['tool-color', 'reset', 'CUSTOM:VENDOR.TOOL'], colorVersion)
  assert.deepEqual(disk(), initial)
  const removed = await succeeded(['tool-color', 'show', tool])
  assert.equal(removed.status, 'unset')
  assert.deepEqual(removed.values, {})
  const current = await succeeded(['working-verbs', 'show', 'running'])
  assert.equal(current.version, resetVersion)
  assert.deepEqual(current.values, { running: initial.workingVerbs.running })

  const text = 'Executing\nChurning!'
  const listVersion = await save(['working-verbs', 'set', 'running', text], current.version)
  const expectedLists = { ...initial.workingVerbs, running: text }
  assert.deepEqual(disk(), { ...initial, workingVerbs: expectedLists })
  assert.deepEqual((await succeeded(['working-verbs', 'show'])).values, expectedLists)
  await save(['working-verbs', 'reset', 'running'], listVersion)
  const resetLists = { ...initial.workingVerbs, running: DEFAULT_WORKING_VERBS.running }
  assert.deepEqual(disk(), { ...initial, workingVerbs: resetLists })
  assert.deepEqual((await succeeded(['working-verbs', 'show'])).values, resetLists)

  // Four saves and the stale write all used the real route. No renderer acknowledgment was made.
  assert.deepEqual(requests, Array(5).fill('POST /settings/structured'))
  assert.equal(observations, 0)
})
