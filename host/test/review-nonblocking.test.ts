import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { Review } from '#shared/review/types.ts'
import { assessmentFolder, Assessments } from '../src/review/assessment.ts'
import { cleanUp } from '../src/review/cleanup.ts'
import { checkerForReview } from '../src/review/model-checks.ts'
import { ownCloneOf, pullCheckout } from '../src/review/pull-checkout.ts'
import { reviewStore } from '../src/review/store.ts'
import { readyInstalls } from '../src/review/tree-installs.ts'
import { temporaryDirectory } from './support.ts'

const review = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const target = { kind: 'change', slug: 'fixture', item: 'one' } as const
const { head, base } = review.change
const testPath = 'test/background.test.js'

/** A fake git in a disposable directory. No network, credential helper or real project is involved. */
function fakeGit(t: TestContext, commands: string) {
  const bin = temporaryDirectory(t)
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nset -eu\n${commands}\n`, { mode: 0o700 })
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path}`
  t.after(() => { process.env.PATH = path })
}

function graphAt(root: string) {
  const out = assessmentFolder(root, target, head)
  mkdirSync(out, { recursive: true })
  const code = review.nodes.find(node => node.kind === 'code' && node.anchors.some(anchor => anchor.side === 'added'))!
  const anchor = code.anchors.find(anchor => anchor.side === 'added')!
  const path = review.files.find(file => file.id === anchor.fileId)!.path
  writeFileSync(join(out, 'story.md'), '# A change\n')
  writeFileSync(join(out, 'units.json'), JSON.stringify({ units: [], attention: { units: 0, reading_minutes: 0 } }))
  writeFileSync(join(out, 'graph.json'), JSON.stringify({ head, base, nodes: [{ id: 'n', path, change: 'modified', kind: 'function', symbol: code.title, lines: [anchor.startLine, anchor.endLine], tests: [{ path: testPath, relation: 'before', found: 'entry', at_head: 'passed' }] }] }))
  writeFileSync(join(out, 'summary.json'), JSON.stringify({ range: { head, base }, at: new Date().toISOString(), storyBy: 'host' }))
  return out
}

test('a missing local blob has one capped, transport-free probe, then one background load and revision', async t => {
  const root = temporaryDirectory(t)
  const repo = temporaryDirectory(t)
  graphAt(root)
  fakeGit(t, `printf '%s:%s:%s:%s\\n' "\${GIT_TERMINAL_PROMPT-}" "\${GIT_OPTIONAL_LOCKS-}" "\${GIT_ALLOW_PROTOCOL-unset}" "\${GIT_NO_LAZY_FETCH-}" >> calls
if [ "\${GIT_NO_LAZY_FETCH-}" = 1 ]; then exec '${process.execPath}' -e 'setTimeout(() => process.exit(1), 2500)'; fi
printf 'test body\\n'`)
  let ready!: () => void
  const refreshed = new Promise<void>(resolve => { ready = resolve })
  const seat = new Assessments({ root, run: async () => { throw Error('No build') }, repoOf: () => repo, onChange: ready })
  try {
    const started = performance.now()
    const first = seat.present(target, review)!
    assert.ok(!first.files.some(file => file.path === testPath))
    assert.ok(performance.now() - started < 1500, 'the 2.5-second probe was capped')
    seat.present(target, review)
    await refreshed
    assert.equal(seat.presentationRevision(target), 1)
    assert.equal(seat.shownFile(target, head, testPath)?.head, 'test body\n')
    assert.ok(seat.present(target, review)?.files.some(file => file.path === testPath))
    assert.deepEqual((await readFile(join(repo, 'calls'), 'utf8')).trimEnd().split('\n'), ['0:0::1', `0:0:${process.env.GIT_ALLOW_PROTOCOL ?? 'unset'}:`])
  } finally { seat.close() }
})

test('a completed fetch does not revive a forgotten, closed or retargeted review', async t => {
  const root = temporaryDirectory(t)
  const repo = temporaryDirectory(t)
  graphAt(root)
  fakeGit(t, 'if [ "${GIT_NO_LAZY_FETCH-}" = 1 ]; then exit 1; fi; echo body')
  for (const invalidate of ['forget', 'close', 'retarget', 'moved']) {
    const seat = new Assessments({ root, run: async () => { throw Error('No build') }, repoOf: () => repo, onChange: () => assert.fail('stale callback') })
    let current = true
    seat.present(target, review, [], () => current)
    if (invalidate === 'forget') seat.forget(target)
    if (invalidate === 'close') seat.close()
    if (invalidate === 'retarget') seat.present(target, { ...review, change: { ...review.change, base: 'f'.repeat(40) } })
    if (invalidate === 'moved') current = false
    await seat.settled()
    assert.equal(seat.shownFile(target, head, testPath), null)
    assert.equal(seat.presentationRevision(target), 0)
    seat.close()
  }
})

test('cleanup yields before a dry run, and awaits the reader guard before a real removal', async t => {
  const root = temporaryDirectory(t)
  const out = graphAt(root)
  const store = reviewStore(root)
  store.write(target, review, [])
  const opts = { root, now: Date.now() + 40 * 86400_000, closed: () => true }
  let turn = false
  setImmediate(() => { turn = true })
  const planned = await cleanUp({ ...opts, look: true })
  assert.ok(turn && planned.includes(join(out, 'graph.json')) && existsSync(join(out, 'graph.json')))
  assert.deepEqual(await cleanUp({ ...opts, readRecently: async () => true }), [])
  assert.deepEqual(await cleanUp(opts), planned)
})

test('base replacement archives both full ranges before publishing their replacements', async t => {
  const root = temporaryDirectory(t)
  const store = reviewStore(root)
  const nextBase = 'b'.repeat(40)
  await store.writeAsync(target, review, [])
  const writing = store.writeAsync(target, { ...review, change: { ...review.change, base: nextBase } }, [])
  assert.equal(store.latest(target)?.review.change.base, base, 'the caller returned before archiving')
  await writing
  assert.equal(store.read(target, head, base)?.review.change.base, base)
  assert.equal(store.latest(target)?.review.change.base, nextBase)
  const out = graphAt(root)
  const folder = join(out, '..', '..', 'history', `${base}..${head}`, 'assessment')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'earlier'), 'kept') // exercise the recursive copy path, not just rename
  const seat = new Assessments({ root, repoOf: () => null, run: async () => { throw Error('No engine needed') } })
  seat.start({ target, base: nextBase, head, description: { source: 'none' } })
  await Promise.resolve() // pump started; the archive is still off-turn
  assert.ok(existsSync(join(out, 'summary.json')))
  await seat.settled()
  assert.ok(existsSync(join(folder, 'graph.json')) && existsSync(join(folder, 'summary.json')))
  assert.ok(!existsSync(join(out, 'summary.json')))
  seat.close()
})

test('concurrent clone requests share staging cleanup; an install starts only after its borrowed modules are gone', async t => {
  const root = temporaryDirectory(t)
  const pull = { kind: 'pull', owner: 'fixture', repo: 'repo', number: 1 } as const
  const dest = ownCloneOf(root, pull)
  const making = `${dest}.cloning-${process.pid}`
  await mkdir(making, { recursive: true })
  await writeFile(join(making, 'old'), 'old')
  let clones = 0
  const checkout = pullCheckout({ root, folders: () => [], git: async () => head, gh: async () => {
    assert.ok(!existsSync(making))
    clones++
    await mkdir(join(making, '.git'), { recursive: true })
    return { kind: 'done', stdout: '' }
  } })
  const requests = [checkout.repoFor(pull, head), checkout.repoFor(pull, head)]
  assert.ok(existsSync(join(making, 'old')))
  assert.deepEqual(await Promise.all(requests), [dest, dest])
  assert.equal(clones, 1)
  const tree = join(root, 'tree')
  const modules = join(tree, 'node_modules')
  await mkdir(modules, { recursive: true })
  await writeFile(join(tree, 'bun.lock'), 'changed')
  const installing = readyInstalls({ repo: dest, tree, kept: join(root, 'kept.json'), git: async () => '', run: async () => {
    assert.ok(!existsSync(modules))
    return { started: false, reason: 'fixture' }
  } })
  assert.ok(existsSync(modules))
  assert.match((await installing)[0]!, /fixture/)
})

test('model git reads yield to cancellation instead of blocking the host', async t => {
  const root = temporaryDirectory(t)
  fakeGit(t, `exec '${process.execPath}' -e 'setTimeout(() => process.exit(1), 2500)'`)
  const stop = new AbortController()
  const checker = checkerForReview(target, () => root)
  const started = performance.now()
  const reading = checker({ cwd: root, spec: 'Model.tla', cfg: 'Model.cfg', head, changed: [], signal: stop.signal })
  const timer = setTimeout(() => stop.abort(), 100)
  try {
    await assert.rejects(reading, /abort/i)
    assert.ok(performance.now() - started < 1500)
  } finally { clearTimeout(timer) }
})
