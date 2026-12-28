import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { initialize } from 'hobkin/src/cli/config.mjs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { readShortReports } from 'hobkin/src/cli/short-reports.mjs'
import { readCatchUp, setCatchUp, tickCatchUp } from 'hobkin/src/cli/catch-up.mjs'
import { reportSettingsHttp } from '../src/report-settings-http.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
const exec = promisify(execFile)

test('report settings public CLI uses independent guarded approval and never leaves a manual request', { timeout: 120000 }, async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'report-settings-fixture-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  initialize(home, { cwd: home })
  const token = 'a'.repeat(43)
  let epoch = 'fixture', approvals = 0
  let approve: () => boolean = () => true
  const serve = reportSettingsHttp(token, () => ({ home, dataRoot: home, epoch }), async () => { approvals++; return approve() })
  const server = createServer((req, res) => { if (!serve(req, res)) res.writeHead(404).end() })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close() })
  const address = server.address()
  assert(address && typeof address !== 'string')
  mkdirSync(join(home, 'client'), { recursive: true, mode: 0o700 })
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ token, port: address.port, pid: process.pid }), { mode: 0o600 })
  async function cli(...words: string[]) {
    const { stdout } = await exec(process.execPath, [entry, 'reports', ...words, '--home', home])
    return JSON.parse(stdout)
  }
  // Every read/malformed form stays distinct from the intentional one-shot request.
  const queue = join(home, 'runtime', 'catch-up-asked.json')
  assert.equal((await cli('catch-up', 'status')).state, 'unavailable')
  for (const words of [['catch-up','--title','not-a-request'], ['catch-up','--plain'], ['--plain','catch-up'], ['catch-up','status','--title','no'], ['catch-up','config','--title','no']]) {
    await assert.rejects(cli(...words), /Usage|unknown/i)
    assert.equal(existsSync(queue), false)
  }
  const short = await cli('settings', 'get')
  assert.deepEqual(short.settings, { on: false, since: null })
  const changed = await cli('settings', 'set', '--short-reports', 'on', '--if-version', short.version)
  assert.equal(changed.status, 'saved')
  assert.deepEqual(changed.effective, { status: 'read-on-next-report', shortFirst: 'when-saved' })
  assert.deepEqual(readShortReports(home), changed.settings)
  let config = await cli('catch-up', 'config')
  assert.equal(approvals, 1)
  assert.deepEqual(config.settings, { daily: '08:00', pileUp: 8, running: false, lastAt: null, uncovered: 0, kept: { daily: '08:00', pileUp: 8 } })
  const patch = (...args: string[]) => cli('catch-up', 'config', ...args, '--if-version', config.version)
  config = await patch('--daily', '17:20', '--pile-up', '35')
  assert.deepEqual(config.effective, { status: 'pending-next-tick', triggers: null })
  config = await patch('--daily', 'off')
  assert.equal((await readCatchUp(home)).daily, null)
  assert.equal((await readCatchUp(home)).pileUp, 35)
  config = await patch('--pile-up', 'off')
  tickCatchUp(home, { snapshot: { reports: [] }, now: () => 0 });
  config = await cli('catch-up', 'config');
  assert.deepEqual(config.effective, { status: 'applied', triggers: { daily: null, pileUp: null } });
  config = await patch('--daily', 'restore')
  assert.equal(config.settings.daily, '17:20')
  assert.equal(config.settings.pileUp, null)
  config = await patch('--pile-up', 'restore')
  assert.equal(config.settings.pileUp, 35)
  const count = approvals
  await assert.rejects(patch('--pile-up', '1001'), /Usage/)
  await assert.rejects(patch('--daily', 'off', '--daily', 'restore'), /Usage/)
  await assert.rejects(patch('--daily', '24:00'), /Usage/)
  await assert.rejects(patch('--daily', 'off', '--home', home), /duplicate/)
  await assert.rejects(patch('--daily', 'off', '--plain'), /Usage/)
  assert.equal(approvals, count)
  approve = () => false
  await assert.rejects(patch('--daily', 'off'), /declined/)
  assert.equal((await readCatchUp(home)).daily, '17:20')
  approve = () => { setCatchUp(home, { pileUp: 40 }); return true }
  await assert.rejects(patch('--daily', 'off'), /stale/)
  assert.equal((await readCatchUp(home)).daily, '17:20')
  assert.equal((await readCatchUp(home)).pileUp, 40)
  config = await cli('catch-up', 'config')
  approve = () => { epoch = 'replacement'; return true }
  await assert.rejects(patch('--daily', 'off'), /stale/)
  assert.equal((await readCatchUp(home)).daily, '17:20')
  assert.equal(existsSync(join(home, 'runtime', 'catch-up-asked.json')), false)
  assert.equal(existsSync(join(home, 'runtime', 'catch-up.json')), false)
  assert.equal(readShortReports(home).on, true)
})
