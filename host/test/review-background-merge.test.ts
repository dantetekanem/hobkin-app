import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { reviewIdOf, targetOfReviewId } from '#shared/review/ids.ts'
import { shownAsRow, type ReviewLanding } from '#shared/review/status.ts'
import type { Review, ReviewFileContents } from '#shared/review/types.ts'
import type { GhOutcome } from '../src/review/gh.ts'
import { mergePlan } from '../src/review/landing.ts'
import { BackgroundMergeQueue, FixableMergeError, isFixableMergeError, mergeFixPrompt, mergeFixTitle, type MergeFixEnd, type MergeFixFacts } from '../src/review/merge-queue.ts'
import { Reviews, type ChangeCard } from '../src/review/reviews.ts'
import { changeSource } from '../src/review/sources.ts'
import { reviewStore } from '../src/review/store.ts'
import { temporaryDirectory } from './support.ts'

const sampleReview = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const sampleFiles = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/files.json', import.meta.url), 'utf8')) as ReviewFileContents[]

function gitRepo(t: TestContext, name = 'shop') {
  const repo = join(temporaryDirectory(t), name)
  mkdirSync(repo)
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim()
  const commit = (path: string, text: string, message: string) => {
    mkdirSync(join(repo, path, '..'), { recursive: true })
    writeFileSync(join(repo, path), text)
    git('add', '.')
    git('commit', '--quiet', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '--quiet', '--initial-branch=main')
  commit('src/a.js', 'export const a = 1\n', 'Init')
  const makeBranch = (branch: string, file: string, content: string, msg: string) => {
    git('checkout', '--quiet', 'main')
    git('checkout', '--quiet', '-b', branch)
    const sha = commit(file, content, msg)
    git('checkout', '--quiet', 'main')
    return sha
  }
  const mergeIntoMain = (branch: string) => {
    git('checkout', '--quiet', 'main')
    git('merge', '--quiet', '--no-edit', branch)
    return git('rev-parse', 'HEAD')
  }
  return { repo, git, commit, makeBranch, mergeIntoMain }
}

test('isFixableMergeError classifies conflicts and stale bases as fixable while refusing auth, moved heads, and safety stops', () => {
  assert.equal(isFixableMergeError(new FixableMergeError('Conflicts with main')), true)
  assert.equal(isFixableMergeError(new Error('It conflicts with main.')), true)
  assert.equal(isFixableMergeError(new Error('The pull request is behind its base branch.')), true)
  assert.equal(isFixableMergeError(new Error('Base branch was modified. Review and try the merge again.')), true)
  assert.equal(isFixableMergeError(new Error('Merge conflict')), true)
  assert.equal(isFixableMergeError(new Error('Pull Request is not mergeable (DIRTY)')), true)

  assert.equal(isFixableMergeError(new Error('The branch moved since the card was shown.')), false)
  assert.equal(isFixableMergeError(new Error('acme/shop#4 is not yours, so merging or closing it is left to its author.')), false)
  assert.equal(isFixableMergeError(new Error('#5 is layer 2 of 2: merge #4 first.')), false)
  assert.equal(isFixableMergeError(new Error('Confirm the new branch for your local edits before merging.')), false)
  assert.equal(isFixableMergeError(new Error('HTTP 403 Forbidden')), false)
  assert.equal(isFixableMergeError(new Error('Required approving review is required by branch protection.')), false)
})

test('BackgroundMergeQueue serializes per repository FIFO, runs different repos concurrently, and advances after failures', async () => {
  const timeline: string[] = []
  const gates = new Map<string, () => void>()
  const updates: Record<string, string[]> = {}
  const results: Record<string, string> = {}
  const fixSpawned: MergeFixFacts[] = []

  const queue = new BackgroundMergeQueue({
    startFix: async (facts) => {
      fixSpawned.push(facts)
      return { id: 'a1b2c3d4' }
    },
    waitFix: async () => ({ status: 'failed', said: 'Tests still fail on conflict resolution.' }),
  })

  const makeOrder = (id: string, repoKey: string, mode: 'gated' | 'fix-fail' | 'instant') => {
    updates[id] = []
    return queue.enqueue({
      id,
      repoKey,
      at: '2026-12-31T05:00:00.000Z',
      confirm: `confirm-${id}`,
      base: 'main',
      execute: async () => {
        timeline.push(`start:${id}`)
        if (mode === 'gated') {
          await new Promise<void>((resolve) => {
            gates.set(id, resolve)
          })
        }
        if (mode === 'fix-fail') throw new FixableMergeError('Conflicts with main.')
        timeline.push(`done:${id}`)
        return { message: `Merged ${id}` }
      },
      fixFacts: async () => ({
        id,
        title: `Fix ${id}`,
        repository: repoKey,
        folder: '/tmp/repo',
        branch: `hobkin/${id}`,
        base: 'main',
        head: 'a'.repeat(40),
        reason: 'Conflicts with main.',
        kind: 'own',
      }),
      afterFix: async (_hobkin, end) => ({ outcome: 'failed', why: end.said }),
      onUpdate: (asked) => updates[id]!.push(`${asked.phase}:${asked.ahead ?? ''}:${asked.hobkin ?? ''}`),
      onMerged: () => {
        results[id] = 'merged'
      },
      onWaiting: (msg) => {
        results[id] = `waiting:${msg}`
      },
      onFailed: (why, hobkin) => {
        results[id] = `failed:${hobkin ?? ''}:${why}`
      },
    })
  }

  const first = makeOrder('r1', 'github:acme/shop', 'gated')
  const second = makeOrder('r2', 'github:acme/shop', 'fix-fail')
  const third = makeOrder('r3', 'github:acme/shop', 'instant')
  const otherRepo = makeOrder('o1', 'github:acme/other', 'instant')

  assert.equal(first.ahead, 0)
  assert.equal(second.ahead, 1)
  assert.equal(third.ahead, 2)
  assert.equal(otherRepo.ahead, 0)

  // Duplicate enqueue for an already-queued item joins idempotently without duplicating work.
  const dup = makeOrder('r2', 'github:acme/shop', 'fix-fail')
  assert.equal(dup.alreadyQueued, true)

  // Wait for otherRepo to complete while r1 is still gated — proves cross-repo concurrency!
  await queue.settled('o1')
  assert.equal(results.o1, 'merged')
  assert.deepEqual(timeline.filter((e) => e.endsWith(':r2') || e.endsWith(':r3')), [], 'r2 and r3 wait behind r1 in the same repo')

  // Release r1: r1 merges -> r2 runs, hits conflict, spawns ONE agent, fails -> r3 immediately runs and merges!
  gates.get('r1')!()
  await queue.settled()

  assert.equal(results.r1, 'merged')
  assert.equal(results.r2, 'failed:a1b2c3d4:Tests still fail on conflict resolution.')
  assert.equal(results.r3, 'merged')
  assert.equal(fixSpawned.length, 1)
  assert.equal(fixSpawned[0]!.id, 'r2')
  assert.ok(timeline.indexOf('done:r1') < timeline.indexOf('start:r2'))
  assert.ok(timeline.indexOf('start:r2') < timeline.indexOf('start:r3'))
  assert.equal(queue.size(), 0)
})

test('approve-merge queues in background immediately, auto-spawns conflict agent when an earlier queued merge causes a conflict, and finishes both', async (t) => {
  const { repo, makeBranch, mergeIntoMain, git } = gitRepo(t)
  const b1 = 'hobkin/item1-first'
  const b2 = 'hobkin/item2-second'
  const h1 = makeBranch(b1, 'src/a.js', 'export const a = 2\n', 'First change to a.js')
  const h2 = makeBranch(b2, 'src/a.js', 'export const a = 3\n', 'Second conflicting change to a.js')

  const id1 = 'change:shop:item1'
  const id2 = 'change:shop:item2'
  const heads: Record<string, string> = { item1: h1, item2: h2 }
  const branches: Record<string, string> = { item1: b1, item2: b2 }
  const landings: Record<string, ReviewLanding | null> = { item1: null, item2: null }
  let releaseFirstMerge!: () => void
  const firstMergeStarted = new Promise<void>((resolve) => {
    releaseFirstMerge = resolve
  })
  let finishFirstMerge!: () => void
  const firstMergeGate = new Promise<void>((resolve) => {
    finishFirstMerge = resolve
  })

  const spawned: MergeFixFacts[] = []
  let completeFix!: (end: MergeFixEnd) => void
  let notifyFixStarted!: () => void
  const waitForFixSpawn = new Promise<void>((resolve) => {
    notifyFixStarted = resolve
  })

  const store = reviewStore(temporaryDirectory(t))
  const reviews = new Reviews({
    store,
    projectRepository: () => 'acme/shop',
    sources: {
      change: changeSource({
        find: (_slug, item) => ({ project: 'shop', title: `Change ${item}`, branch: branches[item]!, head: heads[item]! }),
        repoOf: () => repo,
        baseOf: async () => 'main',
      }),
      pull: { head: async () => null, read: async () => Promise.reject(new Error('unused')) },
    },
    work: () => ({
      workAction: async (action, _slug, item) => {
        if (action === 'merge' && item === 'item1') {
          releaseFirstMerge()
          await firstMergeGate
          const sha = mergeIntoMain(b1)
          landings.item1 = { state: 'merged', sha, into: 'main', at: '2026-12-31T05:01:00.000Z' }
          return { ok: true, message: 'Merged item1.' }
        }
        throw new Error(`Unexpected workAction ${String(action)} ${String(item)}`)
      },
    }),
    card: (_slug, item): ChangeCard | null =>
      landings[item]?.state === 'merged' ? null : { landing: 'merge', yes: 'Merge it', branch: branches[item]!, pr: null },
    head: (target) => (target.kind === 'change' && landings[target.item]?.state !== 'merged' ? heads[target.item]! : null),
    landing: (target) => landings[target.item] ?? null,
    merging: (_target, change) => mergePlan({ repo, into: 'main', ...change }),
    backgroundMerge: {
      folderOf: async () => repo,
      startFix: async (facts) => {
        spawned.push(facts)
        return { id: 'f1e2d3c4' }
      },
      waitFix: () =>
        new Promise<MergeFixEnd>((resolve) => {
          completeFix = resolve
          notifyFixStarted()
        }),
    },
  })
  t.after(() => reviews.close())

  reviews.prepare(id1)
  reviews.prepare(id2)
  await Promise.all([reviews.settled(id1), reviews.settled(id2)])

  // Both preview cleanly before either merges.
  const p1 = await reviews.preview(id1, 'approve-merge', '', h1)
  const p2 = await reviews.preview(id2, 'approve-merge', '', h2)

  // Confirm BOTH immediately without waiting!
  const v1 = await reviews.verdict(id1, 'approve-merge', '', p1.confirm, h1)
  const v2 = await reviews.verdict(id2, 'approve-merge', '', p2.confirm, h2)
  assert.equal(v1.merging, true)
  assert.equal(v2.merging, true)

  // Both are visible as rows with `merging` status while running/queued in background.
  const listWhileQueued = reviews.list().reviews
  const row1 = listWhileQueued.find((r) => r.id === id1)
  const row2 = listWhileQueued.find((r) => r.id === id2)
  assert.equal(row1?.mergeAsked?.state, 'merging')
  assert.equal(row2?.mergeAsked?.state, 'merging')
  assert.equal(row2?.mergeAsked?.phase, 'queued')
  assert.equal(row2?.mergeAsked?.ahead, 1)
  assert.equal(shownAsRow(row1!), true)
  assert.equal(shownAsRow(row2!), true)

  // Let item1 finish merging into main -> main now conflicts with item2!
  await firstMergeStarted
  finishFirstMerge()

  // Item2 automatically detects the conflict with the new main and spawns ONE conflict-fix agent!
  await waitForFixSpawn
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0]!.id, id2)
  assert.match(spawned[0]!.reason, /conflicts with main/i)
  assert.equal(reviews.status(id2).mergeAsked?.phase, 'fixing')
  assert.equal(reviews.status(id2).mergeAsked?.hobkin, 'f1e2d3c4')
  assert.match(mergeFixPrompt(spawned[0]!), /hobkin work merge shop item2/)
  assert.match(mergeFixTitle(spawned[0]!), /^Merge fix/)

  // Simulate the conflict-fix agent resolving conflicts and landing item2 cleanly.
  git('checkout', '--quiet', b2)
  writeFileSync(join(repo, 'src/a.js'), 'export const a = 2 + 3\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'Resolve conflict with main')
  git('checkout', '--quiet', 'main')
  const mergedSha = git('rev-parse', b2)
  landings.item2 = { state: 'merged', sha: mergedSha, into: 'main', at: '2026-12-31T05:02:00.000Z' }
  completeFix({ status: 'completed', said: 'Resolved src/a.js conflict, tests passed, and merged into main.' })
  await reviews.settledMerges()

  // Both items are merged, cleared from mergeAsked, and gone from the active review list!
  assert.equal(reviews.status(id1).mergeAsked, undefined)
  assert.equal(reviews.status(id2).mergeAsked, undefined)
  assert.equal(reviews.list().reviews.some((r) => r.id === id1 || r.id === id2), false)
})

test('upfront conflicting GitHub PR previews without refusing, queues in background, spawns conflict agent, and marks merged only when agent actually merged it', async (t) => {
  const id = reviewIdOf({ kind: 'pull', owner: 'acme', repo: 'shop', number: 42 })
  const head = sampleReview.change.head
  const fixedHead = 'b'.repeat(40)
  const store = reviewStore(temporaryDirectory(t))
  const target = targetOfReviewId(id)!
  store.write(
    target,
    {
      ...sampleReview,
      id,
      change: { ...sampleReview.change, title: 'Fix billing', project: 'acme/shop', branch: 'feat/billing', head },
    },
    sampleFiles,
    { preparedAt: '2026-12-31T04:00:00.000Z', storyBy: 'host', owner: { author: 'alice', mine: true, viewer: 'alice' } },
  )

  let prState: 'dirty' | 'clean' | 'merged' = 'dirty'
  const apiCalls: string[] = []
  const spawned: MergeFixFacts[] = []

  const reviews = new Reviews({
    store,
    sources: {
      change: { head: async () => null, read: async () => Promise.reject(new Error('unused')) },
      pull: { head: async () => (prState === 'dirty' ? head : fixedHead), start: async () => sampleReview.change.base, read: async () => Promise.reject(new Error('unused')) },
    },
    work: () => ({ workAction: async () => ({ ok: true }) }),
    card: () => null,
    gh: async (args): Promise<GhOutcome> => {
      if (args[0] === 'pr' && args[1] === 'view') {
        return {
          kind: 'done',
          stdout: JSON.stringify({
            headRefOid: head,
            headRefName: 'feat/billing',
            baseRefName: 'main',
            isDraft: false,
            mergeable: prState === 'dirty' ? 'CONFLICTING' : 'MERGEABLE',
            mergeStateStatus: prState === 'dirty' ? 'DIRTY' : 'CLEAN',
            statusCheckRollup: [],
          }),
        }
      }
      const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET'
      const path = args.find((arg) => arg === 'user' || arg.startsWith('repos/')) ?? ''
      apiCalls.push(`${method} ${path}`)
      if (path === 'user') return { kind: 'done', stdout: JSON.stringify({ login: 'alice' }) }
      if (path === 'repos/acme/shop') return { kind: 'done', stdout: JSON.stringify({ default_branch: 'main', allow_squash_merge: true }) }
      if (method === 'GET' && path === 'repos/acme/shop/pulls/42') {
        return {
          kind: 'done',
          stdout: JSON.stringify({
            state: prState === 'merged' ? 'closed' : 'open',
            merged: prState === 'merged',
            draft: false,
            mergeable: prState === 'dirty' ? false : true,
            mergeable_state: prState === 'dirty' ? 'dirty' : 'clean',
            user: { login: 'alice' },
            base: { ref: 'main' },
            head: { sha: prState === 'dirty' ? head : fixedHead, ref: 'feat/billing' },
          }),
        }
      }
      if (method === 'PUT' && path === 'repos/acme/shop/pulls/42/merge') {
        throw new Error('verifyAfterFix must never blindly PUT .../merge')
      }
      return { kind: 'done', stdout: '{}' }
    },
    backgroundMerge: {
      folderOf: async () => '/tmp/acme-shop',
      startFix: async (facts) => {
        spawned.push(facts)
        return { id: 'c0ffee11' }
      },
      waitFix: async () => {
        // Conflict-fix agent resolved conflicts, verified checks, and merged the PR itself.
        prState = 'merged'
        return { status: 'completed', said: 'Resolved conflicts, checks passed, and merged PR #42.' }
      },
    },
  })
  t.after(() => reviews.close())

  // Preview succeeds even though PR is currently CONFLICTING/DIRTY!
  const preview = await reviews.preview(id, 'approve-merge', '', head)
  assert.ok(preview.lines.some((line) => /conflicts with its base branch.*spawn an agent/i.test(line)))

  const verdict = await reviews.verdict(id, 'approve-merge', '', preview.confirm, head)
  assert.equal(verdict.merging, true)
  await reviews.settledMerges(id)

  assert.equal(spawned.length, 1)
  assert.equal(spawned[0]!.pull?.number, 42)
  assert.equal(spawned[0]!.pull?.method, 'squash')
  assert.equal(apiCalls.includes('PUT repos/acme/shop/pulls/42/merge'), false, 'never runs a blind fallback PUT .../merge')
  assert.equal(reviews.status(id).mergeAsked, undefined)
  assert.equal(store.landedAt(target) != null, true)
})

test('verifyAfterFix refuses blind fallback merge when conflict-fix agent finishes without merging (GitHub PR and local change)', async (t) => {
  // 1) GitHub PR: agent stops cleanly with status=completed after pushing unmerged commits (e.g. failing tests).
  const id = reviewIdOf({ kind: 'pull', owner: 'acme', repo: 'shop', number: 43 })
  const head = sampleReview.change.head
  const fixedHead = 'c'.repeat(40)
  const store = reviewStore(temporaryDirectory(t))
  const target = targetOfReviewId(id)!
  store.write(
    target,
    {
      ...sampleReview,
      id,
      change: { ...sampleReview.change, title: 'Fix invoices', project: 'acme/shop', branch: 'feat/invoices', head },
    },
    sampleFiles,
    { preparedAt: '2026-12-31T04:00:00.000Z', storyBy: 'host', owner: { author: 'alice', mine: true, viewer: 'alice' } },
  )

  let prState: 'dirty' | 'clean' = 'dirty'
  const apiCalls: string[] = []
  const reviews = new Reviews({
    store,
    sources: {
      change: { head: async () => null, read: async () => Promise.reject(new Error('unused')) },
      pull: { head: async () => (prState === 'dirty' ? head : fixedHead), start: async () => sampleReview.change.base, read: async () => Promise.reject(new Error('unused')) },
    },
    work: () => ({ workAction: async () => ({ ok: true }) }),
    card: () => null,
    gh: async (args): Promise<GhOutcome> => {
      if (args[0] === 'pr' && args[1] === 'view') {
        return {
          kind: 'done',
          stdout: JSON.stringify({
            headRefOid: head,
            headRefName: 'feat/invoices',
            baseRefName: 'main',
            isDraft: false,
            mergeable: prState === 'dirty' ? 'CONFLICTING' : 'MERGEABLE',
            mergeStateStatus: prState === 'dirty' ? 'DIRTY' : 'CLEAN',
            statusCheckRollup: [],
          }),
        }
      }
      const method = args.includes('--method') ? args[args.indexOf('--method') + 1] : 'GET'
      const path = args.find((arg) => arg === 'user' || arg.startsWith('repos/')) ?? ''
      apiCalls.push(`${method} ${path}`)
      if (path === 'user') return { kind: 'done', stdout: JSON.stringify({ login: 'alice' }) }
      if (path === 'repos/acme/shop') return { kind: 'done', stdout: JSON.stringify({ default_branch: 'main', allow_squash_merge: true }) }
      if (method === 'GET' && path === 'repos/acme/shop/pulls/43') {
        return {
          kind: 'done',
          stdout: JSON.stringify({
            state: 'open',
            merged: false,
            draft: false,
            mergeable: prState === 'dirty' ? false : true,
            mergeable_state: prState === 'dirty' ? 'dirty' : 'clean',
            user: { login: 'alice' },
            base: { ref: 'main' },
            head: { sha: prState === 'dirty' ? head : fixedHead, ref: 'feat/invoices' },
          }),
        }
      }
      return { kind: 'done', stdout: '{}' }
    },
    backgroundMerge: {
      folderOf: async () => '/tmp/acme-shop',
      startFix: async () => ({ id: 'dead0043' }),
      waitFix: async () => {
        prState = 'clean'
        return { status: 'completed', said: 'Resolved conflicts but tests failed, so I stopped without merging.' }
      },
    },
  })
  t.after(() => reviews.close())

  const preview = await reviews.preview(id, 'approve-merge', '', head)
  await reviews.verdict(id, 'approve-merge', '', preview.confirm, head)
  await reviews.settledMerges(id)

  assert.equal(apiCalls.some((c) => c.startsWith('PUT ') || c.startsWith('POST repos/acme/shop/issues/')), false, 'must never issue blind merge PUT or merge comment')
  assert.equal(reviews.status(id).mergeAsked?.state, 'failed')
  assert.equal(reviews.status(id).mergeAsked?.hobkin, 'dead0043')
  assert.match(reviews.status(id).mergeAsked?.why ?? '', /tests failed, so I stopped without merging/i)
  assert.equal(store.landedAt(target), null)

  // 2) Local Work change: agent stops cleanly without landing -> never calls workAction('merge') or workAction('mergePr').
  const { repo, makeBranch, git } = gitRepo(t, 'shop-noblind')
  const branch = 'hobkin/item9-noblind'
  const h = makeBranch(branch, 'src/a.js', 'export const a = 10\n', 'Branch change')
  // Advance main with a conflicting edit so initial merge hits conflict.
  writeFileSync(join(repo, 'src/a.js'), 'export const a = 99\n')
  git('add', '.')
  git('commit', '--quiet', '-m', 'Conflicting main change')

  const workActions: string[] = []
  const localStore = reviewStore(temporaryDirectory(t))
  const localId = 'change:shop:item9'
  const localReviews = new Reviews({
    store: localStore,
    projectRepository: () => 'acme/shop',
    sources: {
      change: changeSource({
        find: () => ({ project: 'shop', title: 'Change item9', branch, head: h }),
        repoOf: () => repo,
        baseOf: async () => 'main',
      }),
      pull: { head: async () => null, read: async () => Promise.reject(new Error('unused')) },
    },
    work: () => ({
      workAction: async (action) => {
        workActions.push(action)
        return { ok: true, message: 'should not happen' }
      },
    }),
    card: () => ({ landing: 'merge', yes: 'Merge it', branch, pr: null }),
    head: () => h,
    landing: () => null,
    merging: (_target, change) => mergePlan({ repo, into: 'main', ...change }),
    backgroundMerge: {
      folderOf: async () => repo,
      startFix: async () => ({ id: 'dead0009' }),
      waitFix: async () => ({ status: 'completed', said: 'Rebased branch but left unmerged because tests are red.' }),
    },
  })
  t.after(() => localReviews.close())

  localReviews.prepare(localId)
  await localReviews.settled(localId)
  const localPreview = await localReviews.preview(localId, 'approve-merge', '', h)
  await localReviews.verdict(localId, 'approve-merge', '', localPreview.confirm, h)
  await localReviews.settledMerges(localId)

  assert.deepEqual(workActions, [], 'must never blindly invoke workAction merge/mergePr when agent stopped without merging')
  assert.equal(localReviews.status(localId).mergeAsked?.state, 'failed')
  assert.equal(localReviews.status(localId).mergeAsked?.hobkin, 'dead0009')
  assert.match(localReviews.status(localId).mergeAsked?.why ?? '', /tests are red/i)
})

test('persisted merging state with no in-memory queue after host restart recovers cleanly to failed instead of staying stuck', (t) => {
  const id = 'change:shop:stale1'
  const target = targetOfReviewId(id)!
  const store = reviewStore(temporaryDirectory(t))
  store.saveMergeAsked(target, { at: '2026-12-31T04:00:00.000Z', state: 'merging', phase: 'fixing', hobkin: 'deadbeef', message: 'Resolving conflicts…' })

  const reviews = new Reviews({
    store,
    sources: {
      change: { head: async () => 'a'.repeat(40), read: async () => Promise.reject(new Error('unused')) },
      pull: { head: async () => null, read: async () => Promise.reject(new Error('unused')) },
    },
    work: () => ({ workAction: async () => ({ ok: true }) }),
    card: () => ({ landing: 'merge', yes: 'Merge', branch: 'hobkin/stale1', pr: null }),
    backgroundMerge: {
      startFix: async () => ({ id: '11111111' }),
      waitFix: async () => ({ status: 'ended', said: '' }),
    },
  })
  t.after(() => reviews.close())

  const status = reviews.status(id)
  assert.equal(status.mergeAsked?.state, 'failed')
  assert.equal(status.mergeAsked?.hobkin, 'deadbeef')
  assert.match(status.mergeAsked?.why ?? '', /restarted/i)
})
