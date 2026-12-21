import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { WorkState } from '#shared/protocol/work.ts'
import { hostReviews, reviewHandlers } from '../src/review/seat.ts'
import type { ReviewLanding } from '#shared/review/status.ts'
import { conflictRequest } from '#shared/review/conflict.ts'
import { mergePlan } from '../src/review/landing.ts'
import { Reviews, type ChangeCard } from '../src/review/reviews.ts'
import { changeSource } from '../src/review/sources.ts'
import { reviewStore } from '../src/review/store.ts'
import { temporaryDirectory } from './support.ts'

const ID = 'change:shop:f07742'
const BRANCH = 'hobkin/f07742-round-the-total'

/** A project with main and a finished hobkin branch, which main can move past, as it does while a change waits for its yes. */
function project(t: TestContext) {
  const repo = join(temporaryDirectory(t), 'shop')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()
  const commit = (path: string, text: string, message: string) => {
    mkdirSync(join(repo, path, '..'), { recursive: true })
    writeFileSync(join(repo, path), text)
    git('add', '.')
    git('commit', '--quiet', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '--quiet', '--initial-branch=main')
  commit('src/total.js', 'export const total = (a, b) => a + b\n', 'Start')
  git('checkout', '--quiet', '-b', BRANCH)
  const reviewed = commit('src/total.js', 'export const total = (a, b) => Math.round(a + b)\n', 'Round the total')
  git('checkout', '--quiet', 'main')
  /** main gains a commit: in another file, or on the line the change touched. */
  const moveMain = (conflicting = false) => {
    git('checkout', '--quiet', 'main')
    const sha = conflicting ? commit('src/total.js', 'export const total = (a, b) => Math.floor(a + b)\n', 'Floor the total') : commit('README.md', 'Shop\n', 'Readme')
    return sha
  }
  /** The branch rebased onto main, as hobkin's refresh does: the same change on a newer base. */
  const rebase = () => {
    git('checkout', '--quiet', BRANCH)
    git('rebase', '--quiet', 'main')
    const sha = git('rev-parse', 'HEAD')
    git('checkout', '--quiet', 'main')
    return sha
  }
  const addToBranch = (message: string) => {
    git('checkout', '--quiet', BRANCH)
    const sha = commit('src/total.js', 'export const total = (a, b) => Math.round(a + b) // to cents next\n', message)
    git('checkout', '--quiet', 'main')
    return sha
  }
  return { repo, git, commit, reviewed, moveMain, rebase, addToBranch }
}

/** Reviews over that project, with hobkin's card and records faked: what its work actions were asked is written down. */
async function seat(t: TestContext, { landing = 'refreshMerge' as ChangeCard['landing'], pr = null as string | null, reply = (action: unknown): unknown => ({ message: `hobkin did ${String(action)}.` }) } = {}) {
  const fixture = project(t)
  let current = fixture.reviewed
  let landed: ReviewLanding | null = null
  // A merged change leaves the Work screen's finished list: hobkin has no card for it any more.
  const listed = () => landed?.state !== 'merged'
  const actions: unknown[][] = []
  const reviews = new Reviews({
    store: reviewStore(temporaryDirectory(t)),
    sources: {
      change: changeSource({ find: () => ({ project: 'shop', title: 'Round the total', branch: BRANCH, head: current }), repoOf: () => fixture.repo, baseOf: async () => 'main' }),
      pull: { head: async () => null, read: async () => Promise.reject(new Error('unused')) },
    },
    work: () => ({
      workAction: async (...args: unknown[]) => {
        actions.push(args)
        return reply(args[0])
      },
    }),
    // The card says what hobkin last weighed: refresh and merge for a branch behind main, as it did in the loop.
    card: () => (listed() ? { landing, yes: landing === 'refreshMerge' ? 'Refresh and merge it' : 'Merge it', branch: BRANCH, pr } : null),
    head: () => (listed() ? current : null),
    landing: () => landed,
    merging: (_target, change) => mergePlan({ repo: fixture.repo, into: 'main', ...change }),
  })
  t.after(() => reviews.close())
  reviews.prepare(ID)
  await reviews.settled(ID)
  assert.equal(reviews.status(ID).state, 'ready', reviews.status(ID).error ?? '')
  return { ...fixture, reviews, actions, moveTo: (sha: string) => (current = sha), land: (state: ReviewLanding | null) => (landed = state) }
}

test('approve and merge merges a branch that merges cleanly straight away, whatever its card says, and offers a separate update for a real conflict', async (t) => {
  // Behind main, with no conflict: hobkin's card would refresh it first. The yes merges it.
  const behind = await seat(t)
  const behindTip = behind.moveMain()
  const short = behind.reviewed.slice(0, 7)
  const preview = await behind.reviews.preview(ID, 'approve-merge', '', behind.reviewed)
  assert.deepEqual(preview.lines, ['Merge it into main on this machine, with a merge commit. Nothing is pushed.', `At commit ${short}, the one this review was built from.`])
  assert.deepEqual(behind.actions, [], 'a preview asks hobkin nothing')
  assert.deepEqual(await behind.reviews.verdict(ID, 'approve-merge', '', preview.confirm, behind.reviewed), { message: 'hobkin did merge.' })
  assert.deepEqual(behind.actions, [['merge', 'shop', 'f07742', { head: behind.reviewed, expectedTip: behindTip }]])

  // Main has not moved: it fast-forwards.
  const ahead = await seat(t, { landing: 'merge' })
  assert.equal((await ahead.reviews.preview(ID, 'approve-merge', '')).lines[0], `Merge it into main on this machine: main moves up to ${ahead.reviewed.slice(0, 7)}. Nothing is pushed.`)

  // A real conflict is what a refresh is for, and the preview says so as the thing being confirmed.
  const conflict = await seat(t, { landing: 'merge' })
  conflict.moveMain(true)
  await assert.rejects(conflict.reviews.preview(ID, 'approve-merge', ''), /conflicts with main.*rebase.*review/i)
  const status = conflict.reviews.status(ID)
  assert.deepEqual(conflictRequest(status, conflict.reviews.get(ID).review.change.base), {
    head: conflict.reviewed, base: 'main', pull: null, start: conflict.git('merge-base', BRANCH, 'main'),
  })
  assert.deepEqual(conflict.actions, [])
  assert.equal(status.mergeAsked, undefined)

  // A change with its pull request open merges as that pull request.
  const pull = await seat(t, { landing: 'refreshMerge', pr: 'https://github.com/acme/shop/pull/9' })
  pull.moveMain()
  const merged = await pull.reviews.preview(ID, 'approve-merge', '')
  assert.equal(merged.lines[0], `Merge its pull request on GitHub, https://github.com/acme/shop/pull/9, at ${pull.reviewed.slice(0, 7)}.`)
  await pull.reviews.verdict(ID, 'approve-merge', '', merged.confirm)
  assert.deepEqual(pull.actions, [['mergePr', 'shop', 'f07742', { head: pull.reviewed, expectedPr: 'https://github.com/acme/shop/pull/9' }]])
})

test('a checked-out Work branch edited after review cannot be merged or published from the window', async t => {
  const { repo, git, reviewed } = project(t)
  const data = temporaryDirectory(t)
  const change = { slug: 'shop', item: 'f07742', project: 'shop', title: 'Round the total', branch: BRANCH, head: reviewed, pr: null, landing: 'merge' }
  mkdirSync(join(data, 'work/shop'), { recursive: true })
  writeFileSync(join(data, 'work/projects.jsonl'), JSON.stringify({ slug: 'shop', path: repo }) + '\n')
  writeFileSync(join(data, 'work/shop/items.jsonl'), JSON.stringify({ id: change.item, state: 'branch', branch: BRANCH }) + '\n')
  const reviews = hostReviews({
    root: data, live: false, data: () => data, work: () => ({ finished: [{ changes: [change] }] }) as unknown as WorkState,
    app: () => ({ workAction: async () => assert.fail('No Work action allowed') }), runtime: async () => undefined,
  })
  t.after(() => reviews.close())
  reviews.prepare(ID)
  await reviews.settled(ID)
  const preview = await reviews.preview(ID, 'approve-merge', '', reviewed)
  git('checkout', '--quiet', BRANCH)
  writeFileSync(join(repo, 'src/total.js'), 'uncommitted\n')
  await assert.rejects(reviews.verdict(ID, 'approve-merge', '', preview.confirm, reviewed), /uncommitted/)
  await assert.rejects(reviews.preview(ID, 'approve', '', reviewed), /uncommitted/)
  assert.equal(git('status', '--porcelain'), 'M src/total.js')
})

test('a local merge previews how to keep overlapping edits, and cannot reuse a pre-edit confirmation', async t => {
  const { reviews, repo, git, reviewed, actions, moveMain } = await seat(t)
  moveMain()
  const before = await reviews.preview(ID, 'approve-merge', '', reviewed, true)
  writeFileSync(join(repo, 'src/total.js'), 'my uncommitted work\n')
  const keep = await reviews.preview(ID, 'approve-merge', '', reviewed, true)
  assert.match(keep.keepEditsOn ?? '', /^local-edits\//)
  assert.match(keep.lines[0]!, /local edits/i)
  assert.ok(keep.lines.join(' ').includes(keep.keepEditsOn!))
  assert.equal(git('branch', '--show-current'), 'main')
  await assert.rejects(reviews.verdict(ID, 'approve-merge', '', before.confirm, reviewed, true), /changed since/)
  assert.deepEqual(actions, [])
  await assert.rejects(reviews.verdict(ID, 'approve-merge', '', keep.confirm, reviewed, true), /confirm.*branch/i)
  await assert.rejects(reviews.verdict(ID, 'approve-merge', '', keep.confirm, reviewed, true, { keepEditsOn: 'other' }), /confirm.*branch/i)
  assert.deepEqual(actions, [])
  await reviews.verdict(ID, 'approve-merge', '', keep.confirm, reviewed, true, { keepEditsOn: keep.keepEditsOn })
  const args = actions[0]![3] as { head: string; keepEdits: { branch: string; key: string } }
  assert.equal(args.head, reviewed)
  assert.equal(args.keepEdits.branch, keep.keepEditsOn)
  assert.ok(args.keepEdits.key)
})

test('a conflict discovered on confirmation does not consume the next review or order a blind merge', async t => {
  const { reviews, reviewed, moveMain, actions } = await seat(t)
  const shown = await reviews.preview(ID, 'approve-merge', '', reviewed)
  moveMain(true)
  await assert.rejects(reviews.verdict(ID, 'approve-merge', '', shown.confirm, reviewed), /conflicts with main/)
  assert.deepEqual(actions, [])
  assert.equal(reviews.status(ID).code?.conflict, true)
  assert.equal((await reviews.operatorPreparation(ID)).head, reviewed, 'the recovery can still be requested')
})

test('a rebased or extended Work branch requires a new review and its own approval', async t => {
  for (const rebase of [true, false]) {
    const change = await seat(t)
    const shown = await change.reviews.preview(ID, 'approve-merge', '', change.reviewed)
    change.moveMain()
    const after = change.moveTo(rebase ? change.rebase() : change.addToBranch('One more'))
    await assert.rejects(change.reviews.preview(ID, 'approve-merge', '', change.reviewed), /moved.*review/i)
    await assert.rejects(change.reviews.preview(ID, 'approve', '', change.reviewed), /moved.*review/i)
    await assert.rejects(change.reviews.verdict(ID, 'approve-merge', '', shown.confirm), /moved.*review/i)
    assert.deepEqual(change.actions, [])
    await change.reviews.refresh(ID)
    await change.reviews.settled(ID)
    assert.equal(change.reviews.get(ID).review.change.head, after)
    await assert.rejects(change.reviews.verdict(ID, 'approve-merge', '', shown.confirm, change.reviewed), /moved|changed/i)
    assert.deepEqual(change.actions, [])
    const updated = await change.reviews.preview(ID, 'approve-merge', '', after)
    await change.reviews.verdict(ID, 'approve-merge', '', updated.confirm, after)
    assert.deepEqual(change.actions, [['merge', 'shop', 'f07742', { head: after, expectedTip: change.git('rev-parse', 'main') }]])
  }
})

test("an exact merge, as a review's own agent asks it, lands only the reviewed commit: a branch that moved, or one a refresh would write again, is never merged", async (t) => {
  // Behind a main that moved elsewhere, still at the reviewed commit: merged, pinned to it.
  const clean = await seat(t)
  const cleanTip = clean.moveMain()
  const preview = await clean.reviews.preview(ID, 'approve-merge', '', clean.reviewed, true)
  await clean.reviews.verdict(ID, 'approve-merge', '', preview.confirm, clean.reviewed, true)
  assert.deepEqual(clean.actions, [['merge', 'shop', 'f07742', { head: clean.reviewed, expectedTip: cleanTip }]])

  // The branch gained a commit since the review. Both the window and the agent refuse it.
  const grown = await seat(t)
  const after = grown.moveTo(grown.addToBranch('Say cents are next'))
  await assert.rejects(grown.reviews.preview(ID, 'approve-merge', '', grown.reviewed, true), new RegExp(`Nothing was merged: its branch moved to ${after.slice(0, 7)} after its review at ${grown.reviewed.slice(0, 7)}\\.`))
  assert.deepEqual(grown.actions, [])

  // It moved while the user was confirming: refused at the yes, before hobkin is asked anything.
  const confirming = await seat(t)
  const asked = await confirming.reviews.preview(ID, 'approve-merge', '', confirming.reviewed, true)
  confirming.moveTo(confirming.addToBranch('Pushed after the review'))
  await assert.rejects(confirming.reviews.verdict(ID, 'approve-merge', '', asked.confirm, confirming.reviewed, true), /Nothing was merged: its branch moved to/)
  assert.deepEqual(confirming.actions, [])

  // A real conflict is brought up to date first, which writes a new commit: an exact merge refuses it.
  const conflict = await seat(t, { landing: 'merge' })
  conflict.moveMain(true)
  await assert.rejects(conflict.reviews.preview(ID, 'approve-merge', '', conflict.reviewed, true), /conflicts with main.*rebase.*review/i)
  assert.deepEqual(conflict.actions, [])

  // With its pull request open, it merges as that pull request, held to the reviewed commit.
  const pull = await seat(t, { landing: 'refreshMerge', pr: 'https://github.com/acme/shop/pull/9' })
  pull.moveMain()
  const merged = await pull.reviews.preview(ID, 'approve-merge', '', pull.reviewed, true)
  await pull.reviews.verdict(ID, 'approve-merge', '', merged.confirm, pull.reviewed, true)
  assert.deepEqual(pull.actions, [['mergePr', 'shop', 'f07742', { head: pull.reviewed, expectedPr: 'https://github.com/acme/shop/pull/9' }]])
})

test('refresh and merge preview follow the open PR even when a failed merge pinned the old local branch', async (t) => {
  const { repo, git, reviewed, addToBranch } = project(t)
  const published = addToBranch('Publish a fix')
  git('branch', '-f', BRANCH, reviewed)
  git('remote', 'add', 'origin', 'https://github.com/acme/shop.git')
  const data = temporaryDirectory(t)
  const pr = 'https://github.com/acme/shop/pull/9'
  const change = { slug: 'shop', item: 'f07742', project: 'shop', title: 'Round the total', branch: BRANCH, head: reviewed, pr }
  mkdirSync(join(data, 'work/shop'), { recursive: true })
  writeFileSync(join(data, 'work/projects.jsonl'), JSON.stringify({ slug: 'shop', path: repo }) + '\n')
  writeFileSync(join(data, 'work/shop/items.jsonl'), JSON.stringify({ id: change.item, state: 'pr', branch: BRANCH, pr }) + '\n')
  let remote = reviewed
  const reviews = hostReviews({
    root: data, live: false, data: () => data,
    work: () => ({ finished: [{ changes: [change] }] }) as unknown as WorkState,
    gh: async (args) => ({ kind: 'done', stdout: JSON.stringify(args.some(arg => arg.includes('/compare/'))
      ? { merge_base_commit: { sha: git('merge-base', 'main', remote) } }
      : { state: 'open', base: { sha: git('rev-parse', 'main'), ref: 'main' }, head: { sha: remote } }) }),
    app: () => ({ workAction: async () => { throw Error('A preview must not merge') } }),
    runtime: async () => undefined,
  })
  t.after(() => reviews.close())
  reviews.prepare(ID)
  await reviews.settled(ID)
  reviews.skipForMerge(ID, reviewed)
  const refresh = () => reviewHandlers(reviews)['review.prepare']!({ id: ID, refresh: true })
  await assert.rejects(async () => refresh(), new RegExp(`merge was requested at ${reviewed.slice(0, 7)}`))
  remote = published
  await assert.rejects(reviews.preview(ID, 'approve-merge', '', reviewed), new RegExp(`moved to ${published.slice(0, 7)}`))
  const requested = await reviewHandlers(reviews, 'hobkin')['review.again']!({ id: ID })
  assert.equal(requested.link, `[Open review](#review/${ID})`)
  assert.equal(requested.again, undefined, 'a newly published head does not need the unchanged-head confirmation')
  await reviews.settled(ID)
  assert.equal(reviews.get(ID).review.change.head, published)
  assert.equal(git('rev-parse', BRANCH), reviewed)
  remote = reviewed
  await reviews.lookAgain(ID, () => Date.now() + 65_000)
  const open = reviews.get(ID)
  assert.deepEqual([open.review.change.head, open.status.head, open.status.stale], [published, reviewed, true])
})

test('late assessment notices recheck the reviewed range even when the cached status still says pending', async (t) => {
  const { reviews, git, reviewed } = await seat(t)
  const target = { kind: 'change', slug: 'shop', item: 'f07742' } as const
  const base = git('rev-parse', 'main')
  assert.equal(await reviews.currentAssessment(target, reviewed, base), true)
  git('update-ref', 'refs/remotes/origin/main', reviewed)
  assert.equal(reviews.status(ID).comparison, 'pending')
  for (let i = 0; i < 2; i++) assert.equal(await reviews.currentAssessment(target, reviewed, base), false)
  assert.equal(reviews.status(ID).comparison, 'integrated')
})

test('a merged change is a state: its status says where it landed, and any verdict on it answers so, with nothing done', async (t) => {
  const { reviews, actions, land } = await seat(t)
  land({ state: 'merged', sha: 'a1b2c3d4e5f6a7b8c9d0', at: '2026-11-12T21:13:00.000Z', into: 'main', message: 'Merged into main at a1b2c3d.' })
  assert.deepEqual(reviews.status(ID).landing, { state: 'merged', sha: 'a1b2c3d4e5f6a7b8c9d0', at: '2026-11-12T21:13:00.000Z', into: 'main', message: 'Merged into main at a1b2c3d.' })
  assert.equal(reviews.get(ID).status.landing?.state, 'merged')
  for (const verdict of ['approve-merge', 'approve', 'request-changes'] as const) {
    const preview = await reviews.preview(ID, verdict, 'Fix it.')
    assert.deepEqual(preview.lines, ['Already merged into main at a1b2c3d.'])
    assert.deepEqual(await reviews.verdict(ID, verdict, 'Fix it.', preview.confirm), { message: 'Already merged into main at a1b2c3d.' })
  }
  assert.deepEqual(actions, [], 'nothing is asked of hobkin')
  // Nothing is left to prepare.
  assert.equal(reviews.prepare(ID, { asked: true }).phase, null)
})

test('an update in progress does not approve its new head or start a competing run', async t => {
  const { reviews, actions, land, moveTo, rebase, moveMain } = await seat(t)
  land({ state: 'refreshing', at: '2026-11-12T20:51:00.000Z', into: 'main', message: 'Updating the branch.' })
  moveMain()
  const head = moveTo(rebase())
  assert.equal(reviews.status(ID).stale, true)
  reviews.watch([{ id: ID, head }])
  assert.equal(reviews.status(ID).phase, null)
  await assert.rejects(reviews.preview(ID, 'approve-merge', ''), /update is already under way.*approve/i)
  assert.deepEqual(actions, [])
  land(null)
  await assert.rejects(reviews.preview(ID, 'approve-merge', ''), /moved.*review/i)
})

test('the host reads where a change landed from hobkin’s own records: merged with its commit and branch, or being updated for review', async (t) => {
  const { repo, reviewed } = project(t)
  const data = temporaryDirectory(t)
  const records = (slug: string, items: object[]) => {
    mkdirSync(join(data, 'work', slug), { recursive: true })
    writeFileSync(join(data, 'work', 'projects.jsonl'), `${JSON.stringify({ slug, path: repo })}\n`)
    writeFileSync(join(data, 'work', slug, 'items.jsonl'), items.map((item) => `${JSON.stringify(item)}\n`).join(''))
  }
  // As hobkin writes them: events folded by id, the last word winning.
  records('shop', [
    { id: 'f07742', title: 'Round the total', state: 'branch', branch: BRANCH },
    { id: 'f07742', state: 'merged', mergedAt: '2026-11-12T21:13:00.000Z', landed: { sha: reviewed, at: '2026-11-12T21:13:00.000Z' } },
    { id: 'a11111', title: 'Floor the total', state: 'doing', branch: 'hobkin/a11111-floor', refreshForReview: { at: '2026-11-12T20:51:00.000Z' } },
    { id: 'b22222', title: 'Waits', state: 'branch', branch: 'hobkin/b22222-waits', mergeWhenFresh: { at: '2026-11-12T20:51:00.000Z' } },
    { id: 'c33333', state: 'pr', refreshForReview: { at: '2026-11-12T20:51:00.000Z' } },
  ])
  const reviews = hostReviews({ root: temporaryDirectory(t), live: false, data: () => data, work: () => null, app: () => ({ workAction: async () => ({}) }), runtime: async () => undefined })
  t.after(() => reviews.close())

  const merged = reviews.status(ID).landing
  assert.deepEqual([merged?.state, merged?.sha, merged?.at], ['merged', reviewed, '2026-11-12T21:13:00.000Z'])
  // The branch it went into is found with git once, and named from then on.
  for (let tries = 0; !reviews.status(ID).landing?.into && tries < 100; tries += 1) await new Promise((resolve) => setTimeout(resolve, 20))
  assert.deepEqual([reviews.status(ID).landing?.into, reviews.status(ID).landing?.message], ['main', `Merged into main at ${reviewed.slice(0, 7)}.`])
  assert.deepEqual([reviews.status('change:shop:a11111').landing?.state, reviews.status('change:shop:a11111').landing?.at], ['refreshing', '2026-11-12T20:51:00.000Z'])
  assert.equal(reviews.status('change:shop:b22222').landing, undefined, 'an old refresh cannot keep a returned branch waiting for a merge')
  assert.equal(reviews.status('change:shop:c33333').landing, undefined, 'a PR returned by Work must be reviewable before the next tick')
})

test('an integrated change keeps its saved graph as history, without admitting a new assessment of that historical range', async (t) => {
  const { repo, git, reviewed: firstCommit, addToBranch } = project(t)
  const reviewed = addToBranch('Second commit')
  let intended = 'main'
  const store = reviewStore(temporaryDirectory(t))
  const change = changeSource({ find: () => ({ project: 'shop', title: 'Round the total', branch: BRANCH, head: reviewed }), repoOf: () => repo, baseOf: async () => intended })
  const calls: string[] = []
  const build = () => new Reviews({
    sources: { change, pull: change }, store, head: () => reviewed, card: () => null, work: () => ({ workAction: async () => null }),
    assessments: { start: (job: { base: string }) => calls.push(job.base), pending: () => [], cutShort: () => false, status: () => ({ state: 'idle' }), read: () => null, present: () => null, close() {} } as never,
  })
  const original = build()
  const base = git('rev-parse', 'main')
  original.prepare(ID)
  await original.settled(ID)
  assert.deepEqual(calls, [base], 'genuine pending change assessed at its fork')
  original.close()

  // Simulate a restart after the host integrated this exact head. Local main and the saved review both lag.
  git('update-ref', 'refs/remotes/origin/main', reviewed)
  const reopened = build()
  t.after(() => reopened.close())
  const command = reviewHandlers(reopened)['review.status']!
  const lookup = reopened.lookAgain(ID)
  const status = await command({ id: ID }) as Awaited<ReturnType<typeof reopened.status>>
  await lookup
  assert.equal(status.comparison, 'integrated', 'the first status command joins an outstanding verification')
  assert.deepEqual(status.historical, { base, head: reviewed })
  reopened.watch([{ id: ID, head: reviewed }])
  reopened.prepare(ID, { refresh: true })
  await reopened.settled(ID)
  assert.deepEqual(calls, [base], 'neither watch nor a refresh assesses integrated commits')
  const opened = reopened.get(ID)
  assert.equal(opened.status.comparison, 'integrated')
  assert.equal(opened.status.startsAt, reviewed)
  assert.equal(opened.status.stale, true)
  assert.equal(opened.review.change.base, base, 'the historical graph can still be opened')
  await assert.rejects(reopened.preview(ID, 'approve', '', reviewed), /not a current pending comparison/)
  await assert.rejects(reopened.preview(ID, 'approve-merge', '', reviewed), /not a current pending comparison/)

  intended = ''
  await reopened.lookAgain(ID, () => Date.now() + 65_000)
  reopened.prepare(ID)
  await reopened.settled(ID)
  assert.equal(reopened.status(ID).comparison, 'unknown', 'failed verification withdraws the previous range')
  assert.deepEqual(calls, [base], 'no fallback to the saved base')

  intended = 'main'
  git('update-ref', 'refs/remotes/origin/main', firstCommit)
  await reopened.lookAgain(ID, () => Date.now() + 130_000)
  reopened.watch([{ id: ID, head: reviewed, reviewHead: reviewed }])
  await reopened.settled(ID)
  assert.deepEqual(calls, [base, firstCommit], 'the same head with a nonempty new range is assessed from its current base')
  assert.equal(reopened.get(ID).review.change.base, firstCommit)
  const historical = store.read({ kind: 'change', slug: 'shop', item: 'f07742' }, reviewed, base)
  assert.equal(historical?.review.change.base, base, 'rebuilding this head does not erase its previous comparison')
})

test('a pending commit whose tree matches its fork is empty even before any graph is prepared', async (t) => {
  const { repo, git } = project(t)
  git('checkout', '--quiet', '-b', 'cleanup', 'main')
  git('commit', '--quiet', '--allow-empty', '-m', 'Nothing changed')
  const head = git('rev-parse', 'HEAD')
  let scans = 0
  const source = changeSource({
    find: () => ({ project: 'shop', title: 'Nothing changed', branch: 'cleanup', head }), repoOf: () => repo, baseOf: async () => 'main',
    vicinity: async () => { scans++; throw new Error('No graph is needed') },
  })
  const reviews = new Reviews({ store: reviewStore(temporaryDirectory(t)), sources: { change: source, pull: source }, head: () => head, card: () => null, work: () => ({ workAction: async () => null }) })
  t.after(() => reviews.close())
  await reviews.lookAgain(ID)
  assert.equal(reviews.status(ID).comparison, 'empty')
  reviews.prepare(ID)
  await reviews.settled(ID)
  assert.equal(scans, 0)
  assert.equal(reviews.status(ID).state, 'idle')
})

test('a change that started from origin’s default branch is reviewed from there, when this machine’s copy has gone its own way', async (t) => {
  const { repo, git, commit, moveMain } = project(t)
  const OWN = 'hobkin/a1b2c3-count-the-items'
  const CHANGE = { kind: 'change', slug: 'shop', item: 'a1b2c3' } as const
  const sourceAt = (head: string) => changeSource({ find: () => ({ project: 'shop', title: 'Count the items', branch: OWN, head }), repoOf: () => repo, baseOf: async () => 'main' })
  const read = async (head: string) => (await sourceAt(head).read(CHANGE, head)).capture
  // Origin's main holds another change, merged on the code host, that this machine's main never took.
  git('checkout', '--quiet', '--detach', 'main')
  const onOrigin = commit('src/teleport.js', 'export const teleport = () => {}\n', 'Another change, merged on the code host')
  git('update-ref', 'refs/remotes/origin/main', onOrigin)
  // This machine's main gained a commit of its own, so the two have parted.
  moveMain()
  // hobkin starts a branch from origin's main.
  git('checkout', '--quiet', '-b', OWN, 'refs/remotes/origin/main')
  const head = commit('src/count.js', 'export const count = (items) => items.length\n', 'Count the items')
  git('checkout', '--quiet', 'main')

  const waiting = await read(head)

  assert.equal(waiting.base, onOrigin, 'it starts where it left origin’s main')
  assert.deepEqual(waiting.files.map((file) => file.path), ['src/count.js'], 'and holds none of the other change')
  assert.equal(await sourceAt(head).start?.(CHANGE, head), onOrigin, 'asked alone, it names the same start')

  // Merged on the code host, which this machine's main has not taken either: nothing is pending.
  git('checkout', '--quiet', '--detach', 'refs/remotes/origin/main')
  git('merge', '--quiet', '--no-ff', '-m', 'Merge pull request: Count the items', OWN)
  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  git('checkout', '--quiet', 'main')

  const merged = await read(head)

  assert.equal(merged.base, head)
  assert.deepEqual(merged.files, [])
})
