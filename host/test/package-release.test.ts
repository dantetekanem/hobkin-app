import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { BUILD_CHIPS, FEED, releaseCommand, releaseNames, releaseTag, REPOSITORY, repositoryFrom, shellLine, updateFeed } from '../../scripts/package/feed.ts'

test('new macOS builds and releases target Apple silicon', () => {
  assert.deepEqual(BUILD_CHIPS, ['aarch64'])
})

test('a release is published under names that carry its chip and version', () => {
  assert.deepEqual(releaseNames('0.7.3', 'aarch64'), {
    dmg: 'hobkin-macos-arm-0.7.3.dmg',
    archive: 'hobkin-0.7.3-aarch64.app.tar.gz',
  })
  assert.deepEqual(releaseNames('0.7.3', 'x86_64'), {
    dmg: 'hobkin-macos-intel-0.7.3.dmg',
    archive: 'hobkin-0.7.3-x86_64.app.tar.gz',
  })
  assert.equal(FEED, 'latest.json')
})

test("the feed names the version and, for each chip built, where its archive is and the archive's signature", () => {
  const published = { repository: 'someone/hobkin-client', version: '0.1.19', notes: 'First alpha.', publishedAt: '2026-11-14T03:00:00.000Z' }
  const assets = 'https://github.com/someone/hobkin-client/releases/download/v0.1.19'

  assert.deepEqual(updateFeed({ ...published, signatures: { aarch64: ' c2lnLWFybQ==\n', x86_64: 'c2lnLWludGVs' } }), {
    version: '0.1.19',
    notes: 'First alpha.',
    pub_date: '2026-11-14T03:00:00.000Z',
    platforms: {
      'darwin-aarch64': { url: `${assets}/hobkin-0.1.19-aarch64.app.tar.gz`, signature: 'c2lnLWFybQ==' },
    },
  })
  assert.deepEqual(Object.keys(updateFeed({ ...published, signatures: { aarch64: 'c2ln' } }).platforms), ['darwin-aarch64'], 'a chip that was not built is left out')
})

test('a feed is never written for a version that is not three numbers, with an empty signature, or for no chip at all', () => {
  const good = { repository: 'someone/hobkin-client', version: '0.1.19', notes: '', publishedAt: '2026-11-14T03:00:00.000Z', signatures: { aarch64: 'c2ln' } }

  assert.throws(() => updateFeed({ ...good, version: 'v0.1' }), /version/)
  assert.throws(() => releaseNames('../0.1.19', 'aarch64'), /version/)
  assert.throws(() => updateFeed({ ...good, signatures: { aarch64: '  ' } }), /signature/)
  assert.throws(() => updateFeed({ ...good, signatures: {} }), /no chip/)
  assert.throws(() => updateFeed({ ...good, signatures: { x86_64: 'old' } }), /no chip/)
})

test("the updater's one endpoint names the GitHub repository whose latest release carries the feed", () => {
  assert.equal(REPOSITORY, 'dantetekanem/hobkin-app')
  const endpoint = (url: string) => ({ plugins: { updater: { endpoints: [url] } } })
  assert.equal(repositoryFrom(endpoint('https://github.com/someone/hobkin-client/releases/latest/download/latest.json')), 'someone/hobkin-client')
  assert.throws(() => repositoryFrom(endpoint('https://hobkin.example.invalid/downloads/latest.json')), /releases\/latest\/download\/latest\.json/)
  assert.throws(() => repositoryFrom(endpoint('https://github.com/someone/hobkin-client/releases/download/v0.1.19/latest.json')), /releases\/latest/, "one version's feed would never move on")
  const two = { plugins: { updater: { endpoints: ['https://github.com/a/b/releases/latest/download/latest.json', 'https://github.com/c/d/releases/latest/download/latest.json'] } } }
  assert.throws(() => repositoryFrom(two), /one endpoint/)
  assert.throws(() => repositoryFrom({}), /one endpoint/)
})

test('release gathering ignores old Intel builds and checks the recorded target before replacing files', (t) => {
  const repo = mkdtempSync(join(tmpdir(), 'release-fixture-'))
  t.after(() => rmSync(repo, { recursive: true, force: true }))
  const scripts = join(repo, 'scripts/package')
  mkdirSync(scripts, { recursive: true })
  for (const file of ['release.ts', 'feed.ts', 'publish.ts', 'updater-signature.ts', 'tauri.release.conf.json']) {
    copyFileSync(join(import.meta.dirname, '../../scripts/package', file), join(scripts, file))
  }
  const out = join(repo, 'dist/release')
  const gather = () => spawnSync(process.execPath, [join(scripts, 'release.ts')], { cwd: repo, encoding: 'utf8' })
  const stage = (folder: string, chip: string) => {
    const path = join(repo, 'dist/built', folder)
    mkdirSync(path, { recursive: true })
    const record = { chip, version: '1.2.3', commit: 'abc123', dmg: 'test.dmg', notarized: true }
    writeFileSync(join(path, 'build.json'), JSON.stringify(record))
    for (const name of [record.dmg, 'hobkin.app.tar.gz', 'hobkin.app.tar.gz.sig']) writeFileSync(join(path, name), chip)
  }
  stage('x86_64', 'x86_64')
  stage('aarch64', 'aarch64')
  const result = gather()
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(readdirSync(out).sort(), ['hobkin-1.2.3-aarch64.app.tar.gz', 'hobkin-macos-arm-1.2.3.dmg', 'latest.json', 'notes.md'])
  stage('aarch64', 'x86_64')
  const mismatch = gather()
  assert.notEqual(mismatch.status, 0)
  assert.match(mismatch.stderr, /target/)
  assert.equal(readFileSync(join(out, 'hobkin-macos-arm-1.2.3.dmg'), 'utf8'), 'aarch64')
})

test('the beta label ends at 1.0 without changing how the latest version reaches users', () => {
  for (const [version, title] of [['0.8.1', 'Hobkin 0.8.1 Beta'], ['1.0.0', 'Hobkin 1.0.0'], ['1.1.0', 'Hobkin 1.1.0']] as const) {
    const command = releaseCommand({ repository: REPOSITORY, version, commit: 'a'.repeat(40), notesFile: 'notes.md', files: [FEED] })
    assert.equal(command[3], 'v' + version)
    assert.equal(command[command.indexOf('--title') + 1], title)
    assert.ok(command.includes('--latest'))
    assert.ok(!command.includes('--prerelease'))
  }
})

test('a version is released as tag v<version>, by a gh command that marks it the latest release', () => {
  assert.equal(releaseTag('0.2.2'), 'v0.2.2')
  assert.throws(() => releaseTag('0.2'), /version/)

  const command = releaseCommand({
    repository: 'someone/hobkin-client',
    version: '0.2.2',
    commit: '3167f599',
    notesFile: 'dist/release/notes.md',
    files: ['dist/release/hobkin-macos-arm-0.2.2.dmg', 'dist/release/latest.json'],
  })

  assert.deepEqual(command, [
    'gh', 'release', 'create', 'v0.2.2',
    '--repo', 'someone/hobkin-client',
    '--target', '3167f599',
    '--title', 'Hobkin 0.2.2 Beta',
    '--notes-file', 'dist/release/notes.md',
    '--latest',
    'dist/release/hobkin-macos-arm-0.2.2.dmg', 'dist/release/latest.json',
  ])
  assert.equal(shellLine(command.slice(0, 10)), "gh release create v0.2.2 --repo someone/hobkin-client --target 3167f599 --title 'Hobkin 0.2.2 Beta'")
  assert.equal(shellLine(['echo', "it's"]), `echo 'it'\\''s'`)
})
