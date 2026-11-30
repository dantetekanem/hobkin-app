import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { IntegrationHost } from '../src/integration-host.ts'

const script = fileURLToPath(new URL('../../scripts/integration-source.ts', import.meta.url))

test('local and pinned GitHub folders stay outside discovery until the reviewed sample is moved in', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'integration-check-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const sample = join(root, 'examples', 'sample')
  const drops = join(root, 'integrations')
  mkdirSync(sample, { recursive: true })
  mkdirSync(drops)
  writeFileSync(join(sample, 'integration.ts'), `export default {id:'sample', name:'Sample', line:'Sample only', commands:{}, screens:[]}`)
  writeFileSync(join(sample, 'host.ts'), `export default () => ({state: () => 'sample loaded'})`)
  const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
  git('init', '--quiet', '--template=')
  git('add', 'examples')
  git('-c', 'user.name=Fixture', '-c', 'user.email=sample@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Own benign sample')
  const sha = git('rev-parse', 'HEAD')
  const url = 'https://github.com/example/sample-drops'
  // Exercise Git fetch and tree selection against our own objects. No network or third-party code.
  const env = {
    ...process.env,
    TMPDIR: root, TMP: root, TEMP: root,
    GIT_ALLOW_PROTOCOL: 'file',
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${pathToFileURL(root).href}.insteadOf`,
    GIT_CONFIG_VALUE_0: `${url}.git`,
  }
  const prepare = (source: string) => execFileSync(process.execPath, [script, source], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const slices = async () => {
    const unavailable = (): never => { throw new Error('No live service in the sample') }
    const host = await IntegrationHost.load({
      integrations: drops, live: false,
      changed() {}, connected: () => false,
      hobkin: unavailable, dataRoot: unavailable, snapshotWork: unavailable,
    })
    try { return host.slices() } finally { host.close() }
  }
  for (const source of [sample, `${url}/tree/${sha}/examples/sample`]) {
    const reviewed = prepare(source)
    assert.deepEqual(readdirSync(reviewed).sort(), ['host.ts', 'integration.ts'])
    assert.deepEqual(await slices(), {})
    const enabled = join(drops, 'sample')
    renameSync(reviewed, enabled)
    assert.deepEqual(await slices(), { sample: 'sample loaded' })
    rmSync(enabled, { recursive: true })
  }
  assert.throws(() => prepare(`${url}/tree/main/examples/sample`), /commit/i)
  symlinkSync(join(sample, 'host.ts'), join(sample, 'linked.ts'))
  assert.throws(() => prepare(sample), /link/i)
})
