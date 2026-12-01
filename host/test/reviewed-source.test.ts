import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { IntegrationHost } from '../src/integration-host.ts'
import { afterTest, Client, hostFor } from './support.ts'

const script = fileURLToPath(new URL('../../scripts/integration-source.ts', import.meta.url))
const setting = 'HOBKIN_REVIEWED_INTEGRATIONS'

test('only the real Mac desktop uses its saved approvals, and an explicit launch list wins', async () => {
  const { reviewedAtLaunch } = await import('../src/reviewed-source.ts')
  const approval = JSON.stringify([{ folder: '/approved', sha256: 'a'.repeat(64), screens: true }])
  let reads = 0
  const saved = () => {
    reads++
    return approval
  }
  assert.equal(reviewedAtLaunch(false, undefined, saved), undefined)
  assert.equal(reviewedAtLaunch(true, '[]', saved), '[]')
  assert.equal(reviewedAtLaunch(true, '', saved), '')
  assert.equal(reads, 0)
  assert.equal(reviewedAtLaunch(true, undefined, saved), approval)
  assert.equal(reads, 1)
})

function example(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'integration-check-'))
  const previous = process.env[setting]
  delete process.env[setting]
  afterTest(t, () => {
    if (previous === undefined) delete process.env[setting]; else process.env[setting] = previous
    rmSync(root, { recursive: true, force: true })
  })
  const sample = join(root, 'examples', 'sample')
  const marker = join(root, 'manifest-imported')
  mkdirSync(sample, { recursive: true })
  writeFileSync(join(sample, 'integration.ts'), `
    import { writeFileSync } from 'node:fs'
    import { Type } from 'typebox'
    import { defineIntegration } from '#shared/integration/manifest.ts'
    writeFileSync(${JSON.stringify(marker)}, 'imported')
    export default defineIntegration({id:'sample', name:'Sample', line:'Test', screens:[], commands:{
      'sample.value': {description:'Read value', runs:'host', args:Type.Object({})}
    }})`)
  writeFileSync(join(sample, 'host.ts'), `export default () => ({handlers:{'sample.value':async () => (await import('./value.ts')).value}})`)
  writeFileSync(join(sample, 'value.ts'), `export const value = 'reviewed'`)
  const url = 'https://github.com/example/sample-drops'
  // Only our own blobs are fetched; Git cannot use the network in this test.
  const env = { ...process.env, TMPDIR: root, TMP: root, TEMP: root, GIT_ALLOW_PROTOCOL: 'file', GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `url.${pathToFileURL(root).href}.insteadOf`, GIT_CONFIG_VALUE_0: `${url}.git` }
  const cli = (...args: string[]) => execFileSync(process.execPath, [script, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const pinned = () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
    git('init', '--quiet', '--template=')
    git('add', 'examples')
    git('-c', 'user.name=Fixture', '-c', 'user.email=sample@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'Own benign sample')
    return `${url}/tree/${git('rev-parse', 'HEAD')}/examples/sample`
  }
  const review = (source: string) => JSON.parse(cli('--review', source)) as { review: string; registration: { folder: string; sha256: string } }
  return { sample, marker, pinned, cli, review }
}

async function discovered() {
  const log: string[] = []
  const host = await IntegrationHost.load({ live: false, log: line => log.push(line), changed() {}, connected: () => false,
    hobkin() { throw Error('No live service') }, dataRoot() { throw Error('No live home') }, snapshotWork: () => null })
  try { return { ids: host.ids(), log: log.join('\n') } } finally { host.close() }
}

for (const kind of ['local', 'pinned GitHub']) {
  test(`the desktop host runs only reviewed ${kind} bytes, including later imports`, async t => {
    const { sample, marker, pinned, review } = example(t)
    const { registration, review: inspected } = review(kind === 'local' ? sample : pinned())
    assert.equal(registration.folder, kind === 'local' ? sample : inspected)
    assert.ok(!(await discovered()).ids.includes('sample'))
    assert.equal(existsSync(marker), false)
    process.env[setting] = JSON.stringify([registration])
    const host = await hostFor(t)
    const client = await Client.connect(host)
    try {
      writeFileSync(join(registration.folder, 'value.ts'), `export const value = 'changed'`)
      assert.equal(await client.run('sample.value', {}), 'reviewed')
    } finally { client.close(); await host.close() }
    rmSync(marker)
    const refused = await discovered()
    assert.ok(!refused.ids.includes('sample'))
    assert.match(refused.log, /changed.*review/i)
    assert.equal(existsSync(marker), false, 'refused before importing the manifest')
    process.env[setting] = JSON.stringify([review(registration.folder).registration])
    const accepted = await discovered()
    assert.ok(accepted.ids.includes('sample'), accepted.log)
  })
}

test('a reviewed host part with an unsupported import is refused before its manifest runs', async t => {
  const { sample, marker, review } = example(t)
  writeFileSync(join(sample, 'host.ts'), `export default async () => import('/outside-reviewed-tree.ts')`)
  process.env[setting] = JSON.stringify([review(sample).registration])
  const result = await discovered()
  assert.match(result.log, /Unsupported import from a reviewed folder/)
  assert.ok(!result.ids.includes('sample'))
  assert.equal(existsSync(marker), false)
})

test('a changed source cannot make the desktop host copy an unbounded file', async t => {
  const { sample, marker, review } = example(t)
  process.env[setting] = JSON.stringify([review(sample).registration])
  truncateSync(join(sample, 'value.ts'), 64 * 1024 * 1024 + 1)
  assert.match((await discovered()).log, /size limit/)
  assert.equal(existsSync(marker), false)
})

test('review alone remains inert; links, window code and floating URLs cannot be registered', async t => {
  const { sample, marker, cli, review } = example(t)
  assert.deepEqual(readdirSync(cli(sample)).sort(), ['host.ts', 'integration.ts', 'value.ts'])
  assert.throws(() => cli('--review', 'https://github.com/example/sample/tree/main/examples/sample'), /commit/i)
  writeFileSync(join(sample, 'window.tsx'), 'export default {}')
  process.env[setting] = JSON.stringify([review(sample).registration])
  assert.match((await discovered()).log, /window part/)
  symlinkSync(join(sample, 'value.ts'), join(sample, 'linked.ts'))
  assert.match((await discovered()).log, /links/i)
  assert.throws(() => cli(sample), /link/i)
  assert.equal(existsSync(marker), false)
})
