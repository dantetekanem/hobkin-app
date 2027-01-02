import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'

const SCRIPTS = join(import.meta.dirname, '../../scripts/package')
const REPOSITORY = 'someone/some-app'
const VERSION = '1.2.3'
const COMMIT = 'a'.repeat(40)
const ARCHIVE = `hobkin-${VERSION}-aarch64.app.tar.gz`
const DMG = `hobkin-macos-arm-${VERSION}.dmg`
const ASSETS = [ARCHIVE, DMG, 'latest.json']
const NAMED = ['--version', VERSION, '--commit', COMMIT]
const PUBLISH = ['--publish', ...NAMED, '--notes', '- Fixed updates.']
const CHECK = ['--check', ...NAMED]

const ARCHIVE_BYTES = 'the signed app, archived'
const keys = generateKeyPairSync('ed25519')
const box = (...lines: string[]) => Buffer.from(`${lines.join('\n')}\n`).toString('base64')
const keyed = (algorithm: string, bytes: Uint8Array) => Buffer.concat([Buffer.from(algorithm), Buffer.alloc(8, 7), bytes]).toString('base64')
const PUBLIC_KEY = box('untrusted comment: key', keyed('Ed', Buffer.from(keys.publicKey.export({ format: 'jwk' }).x!, 'base64url')))

/** A signature as Tauri's updater makes one, by the key the fixture's release config names. */
function signatureOf(archive: string, version = VERSION): string {
  const signed = sign(null, createHash('blake2b512').update(archive).digest(), keys.privateKey)
  const trusted = `file:hobkin.app.tar.gz\tversion:${version}`
  const global = sign(null, Buffer.concat([signed, Buffer.from(trusted)]), keys.privateKey)
  return box('untrusted comment: signature', keyed('ED', signed), `trusted comment: ${trusted}`, global.toString('base64'))
}

/** Stands in for gh. A release it creates is what the stubbed fetch then serves, from `public/`. */
const FAKE_GH = `
import { appendFileSync, copyFileSync, existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
const root = process.env.FIXTURE!
const args = process.argv.slice(2)
appendFileSync(join(root, 'gh.log'), JSON.stringify(args) + '\\n')
const call = args.join(' ')
const answer = (name: string) => existsSync(join(root, name)) ? readFileSync(join(root, name), 'utf8') : ''
if (call.startsWith('release create')) {
  if (existsSync(join(root, 'create-fails'))) { console.error('upload interrupted'); process.exit(1) }
  const start = args.indexOf(args.includes('--prerelease') ? '--latest=false' : '--latest')
  if (start < 0) process.exit(3)
  if (!existsSync(join(root, 'not-served'))) {
    for (const file of args.slice(start + 1)) copyFileSync(file, join(root, 'public', basename(file)))
  }
} else if (call.startsWith('release list')) process.stdout.write(answer('releases'))
else if (call.includes('/git/matching-refs/')) process.stdout.write(answer('refs'))
else if (call.includes('/commits/')) {
  if (existsSync(join(root, 'unpushed'))) { console.error('No commit found (HTTP 422)'); process.exit(1) }
  console.log(args[1]!.split('/').pop())
} else { console.error('unexpected gh ' + call); process.exit(2) }
`

const STUB_FETCH = `
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const root = process.env.FIXTURE!
const base = 'https://github.com/${REPOSITORY}/releases/'
globalThis.fetch = (async (input: unknown) => {
  const url = String(input)
  appendFileSync(join(root, 'fetch.log'), url + '\\n')
  const name = url === base + 'latest/download/latest.json' ? 'latest.json' : url.startsWith(base + 'download/v' + process.env.VERSION + '/') ? url.split('/').pop()! : null
  const file = name && join(root, 'public', name)
  return file && existsSync(file) ? new Response(readFileSync(file)) : new Response('Not Found', { status: 404 })
}) as typeof fetch
`

function fixture(t: TestContext, version = VERSION) {
  const root = mkdtempSync(join(tmpdir(), 'publish-fixture-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const at = (...parts: string[]) => join(root, ...parts)
  const built = (name: string) => at('dist/built/aarch64', name)
  for (const folder of ['scripts/package', 'dist/built/aarch64', 'bin', 'public']) mkdirSync(at(folder), { recursive: true })
  for (const file of ['release.ts', 'feed.ts', 'publish.ts', 'updater-signature.ts']) copyFileSync(join(SCRIPTS, file), at('scripts/package', file))
  const updater = { endpoints: [`https://github.com/${REPOSITORY}/releases/latest/download/latest.json`], pubkey: PUBLIC_KEY }
  writeFileSync(at('scripts/package/tauri.release.conf.json'), JSON.stringify({ plugins: { updater } }))
  writeFileSync(at('gh.ts'), FAKE_GH)
  writeFileSync(at('fetch.ts'), STUB_FETCH)
  writeFileSync(at('bin/gh'), `#!/bin/sh\nexec '${process.execPath}' '${at('gh.ts')}' "$@"\n`)
  chmodSync(at('bin/gh'), 0o755)

  writeFileSync(built('build.json'), JSON.stringify({ chip: 'aarch64', version, commit: COMMIT, dmg: 'built.dmg', notarized: true }))
  writeFileSync(built('built.dmg'), 'the notarized disk image')
  writeFileSync(built('hobkin.app.tar.gz'), ARCHIVE_BYTES)
  writeFileSync(built('hobkin.app.tar.gz.sig'), signatureOf(ARCHIVE_BYTES, version))

  const lines = (name: string) => (existsSync(at(name)) ? readFileSync(at(name), 'utf8').trim().split('\n') : [])
  const calls = () => lines('gh.log').map((line) => JSON.parse(line) as string[])
  return {
    at,
    built,
    calls,
    creates: () => calls().filter(([noun, verb]) => noun === 'release' && verb === 'create'),
    fetched: () => lines('fetch.log'),
    run(...args: string[]) {
      const env = { PATH: `${at('bin')}:/usr/bin:/bin`, HOME: root, FIXTURE: root, VERSION: version }
      const result = spawnSync(process.execPath, ['--preload', at('fetch.ts'), at('scripts/package/release.ts'), ...args], { cwd: root, env, encoding: 'utf8' })
      return { status: result.status, stdout: result.stdout, stderr: result.stderr }
    },
  }
}

test('gathering without --publish reaches neither gh nor the network', (t) => {
  const release = fixture(t)
  const result = release.run('- Fixed updates.')
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(release.calls(), [])
  assert.deepEqual(release.fetched(), [])
  assert.equal(readFileSync(release.at('dist/release/notes.md'), 'utf8'), '- Fixed updates.\n')
  assert.ok(result.stdout.includes(`bun scripts/package/release.ts --publish --version ${VERSION} --commit ${COMMIT} --notes '- Fixed updates.'`), result.stdout)
})

test('--publish creates one latest release with the feed, archive and DMG, then checks what is public', (t) => {
  const release = fixture(t)
  const result = release.run(...PUBLISH)
  assert.equal(result.status, 0, result.stderr)
  assert.equal(release.creates().length, 1)
  const [create] = release.creates() as [string[]]
  assert.deepEqual(create.slice(0, 7), ['release', 'create', `v${VERSION}`, '--repo', REPOSITORY, '--target', COMMIT])
  assert.ok(create.includes('--latest'))
  assert.deepEqual(readdirSync(release.at('public')).sort(), ASSETS)
  assert.equal(JSON.parse(readFileSync(release.at('public/latest.json'), 'utf8')).notes, '- Fixed updates.')
  const base = `https://github.com/${REPOSITORY}/releases`
  assert.deepEqual(release.fetched(), [`${base}/latest/download/latest.json`, `${base}/download/v${VERSION}/${ARCHIVE}`, `${base}/download/v${VERSION}/${DMG}`])
})

test('a numbered beta never becomes latest and is checked at its tag, not the stable feed', (t) => {
  const version = VERSION + '-beta.1'
  const release = fixture(t, version)
  const named = ['--version', version, '--commit', COMMIT]
  const result = release.run('--publish', ...named, '--notes', 'Try the beta.')
  assert.equal(result.status, 0, result.stderr)
  assert.equal(release.creates().length, 1)
  const [create] = release.creates() as [string[]]
  assert.deepEqual(create.slice(0, 7), ['release', 'create', 'v' + version, '--repo', REPOSITORY, '--target', COMMIT])
  assert.deepEqual(create.filter(arg => arg.startsWith('--latest') || arg === '--prerelease'), ['--prerelease', '--latest=false'])
  const base = `https://github.com/${REPOSITORY}/releases/download/v${version}`
  const expected = [`${base}/latest.json`, `${base}/hobkin-${version}-aarch64.app.tar.gz`, `${base}/hobkin-macos-arm-${version}.dmg`]
  assert.deepEqual(release.fetched(), expected)
  assert.equal(release.run('--check', ...named).status, 0)
  assert.deepEqual(release.fetched(), [...expected, ...expected])
  assert.equal(release.creates().length, 1)
})

test('a beta is refused once its stable release exists', (t) => {
  const version = VERSION + '-beta.1'
  const release = fixture(t, version)
  writeFileSync(release.at('releases'), 'v' + VERSION)
  const result = release.run('--publish', '--version', version, '--commit', COMMIT, '--notes', 'Beta')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /newer/)
  assert.deepEqual(release.creates(), [])
})

test('a request that is incomplete, or names another version or commit than the build, never reaches gh', (t) => {
  const release = fixture(t)
  const refused: [string[], RegExp][] = [
    [['--publish', '--commit', COMMIT, '--notes', 'x'], /--version/],
    [['--publish', '--version', VERSION, '--notes', 'x'], /--commit/],
    [['--publish', ...NAMED], /--notes/],
    [['--publish', '--check', ...NAMED], /--check/],
    [['- Fixed updates.', '--publish', ...NAMED], /comes first/],
    [[...NAMED, '--publish', '--notes', 'x'], /comes first/],
    [[...PUBLISH, '--force', 'yes'], /--force/],
    [['--publish', ...NAMED, '--notes', '--check'], /--notes/],
    [['--publish', '--version', '1.2.4', '--commit', COMMIT, '--notes', 'x'], /1\.2\.3.*1\.2\.4/s],
    [['--publish', '--version', VERSION, '--commit', 'b'.repeat(40), '--notes', 'x'], /aaaa.*bbbb/s],
    [['--publish', '--version', VERSION, '--commit', COMMIT.slice(0, 8), '--notes', 'x'], /aaaa/],
  ]
  for (const [args, reason] of refused) {
    const result = release.run(...args)
    assert.equal(result.status, 1, args.join(' '))
    assert.match(result.stderr, reason)
  }
  assert.deepEqual(release.calls(), [])
  assert.equal(existsSync(release.at('dist/release')), false)
})

test('an archive the configured key did not sign, or a missing build, never reaches gh', (t) => {
  const release = fixture(t)
  writeFileSync(release.built('hobkin.app.tar.gz'), 'another archive')
  const unsigned = release.run(...PUBLISH)
  assert.equal(unsigned.status, 1)
  assert.match(unsigned.stderr, /signature does not match the archive/)
  rmSync(release.built('build.json'))
  const missing = release.run(...PUBLISH)
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /aarch64/)
  assert.deepEqual(release.calls(), [])
})

test('the DMG must be a nonempty file inside the recorded chip folder', (t) => {
  const release = fixture(t)
  writeFileSync(release.built('built.dmg'), '')
  assert.equal(release.run(...PUBLISH).status, 1)
  const receipt = release.built('build.json')
  const build = JSON.parse(readFileSync(receipt, 'utf8'))
  writeFileSync(release.at('outside.dmg'), 'unrelated file')
  writeFileSync(receipt, JSON.stringify({ ...build, dmg: '../../../outside.dmg' }))
  assert.equal(release.run(...PUBLISH).status, 1)
  assert.deepEqual(release.calls(), [])
})

test('a validly signed archive for a different version never reaches GitHub', (t) => {
  const release = fixture(t)
  writeFileSync(release.built('hobkin.app.tar.gz.sig'), signatureOf(ARCHIVE_BYTES, '1.2.2'))
  const result = release.run(...PUBLISH)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /signed.*version/)
  assert.deepEqual(release.calls(), [])
})

test('nothing is created over an existing tag, release or draft, or from a commit GitHub does not have', (t) => {
  const taken: [string, string, RegExp][] = [
    ['refs', `refs/tags/v${VERSION}\n`, /already exists/],
    ['releases', `v1.2.2\nv${VERSION}\n`, /already exists/],
    ['releases', `reserved:v${VERSION}\n`, /already exists/],
    ['unpushed', '', /422/],
    ['releases', 'v1.2.12\nv1.2.2\n', /newer/],
  ]
  for (const [file, content, reason] of taken) {
    const release = fixture(t)
    writeFileSync(release.at(file), content)
    const result = release.run(...PUBLISH)
    assert.equal(result.status, 1, file)
    assert.match(result.stderr, reason)
    assert.match(result.stderr, /Nothing was uploaded/)
    assert.deepEqual(release.creates(), [])
  }
  const release = fixture(t)
  writeFileSync(release.at('refs'), `refs/tags/v${VERSION}0\n`)
  assert.equal(release.run(...PUBLISH).status, 0, 'a longer tag that begins the same is another version')
})

test('a failed create is not retried, and says the release may be there', (t) => {
  const release = fixture(t)
  writeFileSync(release.at('create-fails'), '')
  const result = release.run(...PUBLISH)
  assert.equal(result.status, 1)
  assert.equal(release.creates().length, 1)
  assert.match(result.stderr, /may/)
  assert.match(result.stderr, new RegExp(`https://github\\.com/${REPOSITORY}/releases`))
  assert.match(result.stderr, /--check/)
  assert.deepEqual(release.fetched(), [])
})

test('--check reads the public release again without gh or any change on disk', (t) => {
  const release = fixture(t)
  const absent = release.run(...CHECK)
  assert.equal(absent.status, 1)
  assert.match(absent.stderr, /HTTP 404/)
  assert.equal(existsSync(release.at('dist/release')), false)

  assert.equal(release.run(...PUBLISH).status, 0)
  const before = release.calls().length
  const good = release.run(...CHECK)
  assert.equal(good.status, 0, good.stderr)

  const feed = readFileSync(release.at('public/latest.json'), 'utf8')
  const altered = (change: (feed: { version: string; platforms: Record<string, { url: string; signature: string }> }) => void) => {
    const copy = JSON.parse(feed)
    change(copy)
    return JSON.stringify(copy)
  }
  const wrong: [string, string, RegExp][] = [
    ['latest.json', altered((copy) => { copy.version = '1.2.2' }), /1\.2\.2/],
    ['latest.json', altered((copy) => { copy.platforms['darwin-aarch64']!.url = 'https://example.invalid/app.tar.gz' }), /feed/],
    ['latest.json', altered((copy) => { copy.platforms['darwin-aarch64']!.signature = signatureOf('other') }), /feed/],
    ['latest.json', altered((copy) => Object.assign(copy, { pub_date: 'not a date' })), /feed/],
    ['latest.json', '<html>', /feed/],
    [ARCHIVE, 'another archive', /archive/],
    [DMG, 'another image', /DMG|dmg/],
  ]
  for (const [name, content, reason] of wrong) {
    const original = readFileSync(release.at('public', name))
    writeFileSync(release.at('public', name), content)
    const result = release.run(...CHECK)
    writeFileSync(release.at('public', name), original)
    assert.equal(result.status, 1, content)
    assert.match(result.stderr, reason)
  }
  assert.equal(release.calls().length, before, 'a check never runs gh')
  assert.ok(!release.fetched().some((url) => url.includes('example.invalid')), 'a link the feed should not hold is never followed')
})

test('a release that was created but is not served right fails, and points to the check instead of another publish', (t) => {
  const release = fixture(t)
  writeFileSync(release.at('not-served'), '')
  const result = release.run(...PUBLISH)
  assert.equal(result.status, 1)
  assert.equal(release.creates().length, 1)
  assert.match(result.stderr, /was created/)
  assert.match(result.stderr, /HTTP 404/)
  assert.ok(result.stderr.includes(`bun scripts/package/release.ts --check --version ${VERSION} --commit ${COMMIT}`), result.stderr)
})
