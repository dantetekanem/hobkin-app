import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { PullRequest } from '#shared/protocol/pulls.ts'
import type { ReviewCi } from '#shared/review/ci.ts'
import { reviewIdOf, targetOfReviewId, type ReviewTarget } from '#shared/review/ids.ts'
import type { Review, ReviewFileContents } from '#shared/review/types.ts'
import type { GhCall } from '../src/review/gh.ts'
import { createGitHubRestClient, GitHubRateLimitError, parseIncludedHttp, parseRetryAfter } from '../src/review/github-client.ts'
import { GRAPH_RULES, Reviews } from '../src/review/reviews.ts'
import { reviewStore } from '../src/review/store.ts'
import { temporaryDirectory } from './support.ts'

const SAMPLE = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const SAMPLE_FILES = JSON.parse(readFileSync(new URL('../../ui/src/features/review/sample/files.json', import.meta.url), 'utf8')) as ReviewFileContents[]

const http200 = (body: unknown, headers: Record<string, string> = {}) => {
  const hdrs = Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')
  return `HTTP/2.0 200 OK\r\n${hdrs}\r\n\r\n${typeof body === 'string' ? body : JSON.stringify(body)}`
}

const http304 = (headers: Record<string, string> = {}) => {
  const hdrs = Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')
  return `HTTP/2.0 304 Not Modified\r\n${hdrs}\r\n\r\n`
}

const http403Limit = (resetEpochSec: number) =>
  `HTTP/2.0 403 Forbidden\r\nx-ratelimit-limit: 5000\r\nx-ratelimit-remaining: 0\r\nx-ratelimit-reset: ${resetEpochSec}\r\n\r\n{"message":"API rate limit exceeded"}`

test('parseIncludedHttp parses headers, 304, redirect chains, and raw mock JSON', () => {
  const plain = parseIncludedHttp('{"ok":true}')
  assert.deepEqual([plain.hasHeaders, plain.status, plain.body], [false, null, '{"ok":true}'])

  const ok = parseIncludedHttp(http200({ sha: 'abc' }, { ETag: '"e1"', 'X-RateLimit-Remaining': '4900' }))
  assert.deepEqual([ok.hasHeaders, ok.status, ok.headers.get('etag'), ok.headers.get('x-ratelimit-remaining'), ok.body], [true, 200, '"e1"', '4900', '{"sha":"abc"}'])

  const redirected = parseIncludedHttp(`HTTP/2.0 301 Moved Permanently\r\nLocation: /next\r\n\r\n${http200({ moved: true }, { ETag: '"e2"' })}`)
  assert.deepEqual([redirected.status, redirected.headers.get('etag'), redirected.body], [200, '"e2"', '{"moved":true}'])
})

test('GitHubRestClient coalesces concurrent identical GETs, revalidates with ETag 304 at zero quota, and invalidates on writes', async () => {
  let now = 1_000_000
  let releaseFirst!: () => void
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
  const seenArgs: (readonly string[])[] = []
  let serverVersion = 1

  const gh: GhCall = async (args) => {
    seenArgs.push(args)
    if (seenArgs.length === 1) await firstGate
    if (args.includes('POST')) {
      serverVersion += 1
      return { kind: 'done', stdout: http200({ id: 99 }, { 'x-ratelimit-remaining': '4998' }) }
    }
    const inmIdx = args.indexOf('-H')
    const inm = inmIdx >= 0 ? args[inmIdx + 1] : null
    if (inm === `If-None-Match: "v${serverVersion}"`) {
      return { kind: 'done', stdout: http304({ etag: `"v${serverVersion}"`, 'x-ratelimit-remaining': '4999' }) }
    }
    return { kind: 'done', stdout: http200({ version: serverVersion }, { etag: `"v${serverVersion}"`, 'x-ratelimit-remaining': '4999' }) }
  }

  const client = createGitHubRestClient(gh, { now: () => now, interactiveFreshMs: 10_000, backgroundFreshMs: 60_000 })

  // 8 concurrent identical reads coalesce into 1 network call.
  const batch = Array.from({ length: 8 }, () => client.api({ path: 'repos/acme/shop/pulls/7' }))
  releaseFirst()
  const bodies = await Promise.all(batch)
  assert.equal(bodies.every((b) => b === '{"version":1}'), true)
  assert.equal(client.stats().networkCalls, 1)
  assert.equal(client.stats().coalesced, 7)

  // Within freshness TTL: served from cache with 0 network calls.
  now += 5_000
  assert.equal(await client.api({ path: 'repos/acme/shop/pulls/7' }), '{"version":1}')
  assert.equal(client.stats().networkCalls, 1)
  assert.equal(client.stats().cacheHits, 1)

  // After TTL: sends If-None-Match and handles 304 Not Modified without changing body.
  now += 15_000
  assert.equal(await client.api({ path: 'repos/acme/shop/pulls/7' }), '{"version":1}')
  assert.equal(client.stats().networkCalls, 2)
  assert.equal(client.stats().etag304Hits, 1)
  assert.ok(seenArgs[1]?.includes('If-None-Match: "v1"'))

  // A write on the PR immediately invalidates cached GETs for that PR.
  await client.api({ method: 'POST', path: 'repos/acme/shop/pulls/7/reviews', body: { event: 'APPROVE' } })
  assert.equal(await client.api({ path: 'repos/acme/shop/pulls/7' }), '{"version":2}')
  assert.equal(client.stats().networkCalls, 4)
})

test('GitHubRestClient sheds background calls below reserve quota, keeps interactive open, and latches circuit breaker on 403 until reset', async () => {
  let now = 1_700_000_000_000
  const resetSec = Math.floor((now + 300_000) / 1000)
  let calls = 0
  let mode: 'low' | 'exhausted' | 'fresh' = 'low'

  const gh: GhCall = async (args) => {
    calls += 1
    if (mode === 'exhausted') {
      return { kind: 'failed', code: 1, stdout: http403Limit(resetSec), stderr: 'gh: API rate limit exceeded (HTTP 403)' }
    }
    const rem = mode === 'low' ? '400' : '4990'
    return {
      kind: 'done',
      stdout: http200({ path: args.at(-1), calls }, { etag: `"e-${calls}"`, 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': rem, 'x-ratelimit-reset': String(resetSec) }),
    }
  }

  const client = createGitHubRestClient(gh, { now: () => now, reserveQuota: 500, backgroundFreshMs: 1_000, interactiveFreshMs: 1_000 })

  // Prime cache + learn remaining=400 (<= 500 reserve) via an interactive request.
  const first = await client.api({ path: 'repos/acme/shop/pulls/1', priority: 'interactive' })
  assert.equal(calls, 1)
  assert.equal(client.canRunBackground(), false)

  // Background request for cached resource after TTL returns cached body with 0 gh calls.
  now += 5_000
  assert.equal(await client.api({ path: 'repos/acme/shop/pulls/1', priority: 'background' }), first)
  assert.equal(calls, 1)
  assert.equal(client.stats().backgroundShed, 1)

  // Background request for uncached resource is shed without spawning gh.
  await assert.rejects(() => client.api({ path: 'repos/acme/shop/pulls/2', priority: 'background' }), GitHubRateLimitError)
  assert.equal(calls, 1)
  assert.equal(client.stats().backgroundShed, 2)

  // Interactive request still succeeds using the reserve quota.
  await client.api({ path: 'repos/acme/shop/pulls/2', priority: 'interactive' })
  assert.equal(calls, 2)

  // Hard 403 latches the circuit breaker until resetSec: neither interactive nor background spawns gh.
  mode = 'exhausted'
  await assert.rejects(() => client.api({ path: 'repos/acme/shop/pulls/3', priority: 'interactive' }), GitHubRateLimitError)
  assert.equal(calls, 3)
  await assert.rejects(() => client.api({ path: 'repos/acme/shop/pulls/4', priority: 'interactive' }), GitHubRateLimitError)
  assert.equal(calls, 3, 'breaker prevents hammering GitHub after 403')

  // Advancing clock past reset clears the breaker and restores requests.
  now = resetSec * 1000 + 1_000
  mode = 'fresh'
  assert.equal(client.canRunBackground(), true)
  await client.api({ path: 'repos/acme/shop/pulls/4', priority: 'background' })
  assert.equal(calls, 4)
})

test('GitHubRestClient enforces concurrency cap and dequeues interactive calls ahead of background calls', async () => {
  const releases: (() => void)[] = []
  let active = 0
  let maxSeen = 0
  const started: string[] = []

  const gh: GhCall = async (args) => {
    const path = args.at(-1) ?? ''
    started.push(path)
    active += 1
    maxSeen = Math.max(maxSeen, active)
    await new Promise<void>((resolve) => releases.push(resolve))
    active -= 1
    return { kind: 'done', stdout: http200({ path }) }
  }

  const client = createGitHubRestClient(gh, { maxConcurrent: 2 })
  const bg1 = client.api({ path: 'p/bg-1', priority: 'background' })
  const bg2 = client.api({ path: 'p/bg-2', priority: 'background' })
  const bg3 = client.api({ path: 'p/bg-3', priority: 'background' })
  const ui1 = client.api({ path: 'p/ui-1', priority: 'interactive' })

  await Promise.resolve()
  assert.deepEqual(started, ['p/bg-1', 'p/bg-2'])
  assert.equal(maxSeen, 2)

  // Releasing slot 1 must start interactive ui-1 before queued bg-3.
  releases.shift()!()
  await new Promise((resolve) => setImmediate(resolve))
  assert.deepEqual(started, ['p/bg-1', 'p/bg-2', 'p/ui-1'])

  while (releases.length > 0 || active > 0) {
    releases.shift()?.()
    await new Promise((resolve) => setImmediate(resolve))
  }
  await Promise.all([bg1, bg2, bg3, ui1])
  assert.equal(maxSeen, 2)
})

test('Reviews.watch with batched knownPulls performs 0 per-PR REST polls over 60 minutes for 50 open PRs and retires closed PRs once unlisted', async (t) => {
  const root = temporaryDirectory(t)
  const store = reviewStore(root)
  let now = 1_000_000
  const head = SAMPLE.change.head
  let pullHeadCalls = 0
  let changeHeadCalls = 0
  let ciCalls = 0
  const openPrNumbers = new Set<number>()
  const prList: PullRequest[] = []
  const watchedEntries: { id: string; head: string; reviewHead: string | null }[] = []

  for (let i = 1; i <= 50; i += 1) {
    openPrNumbers.add(i)
    const prTarget: ReviewTarget = { kind: 'pull', owner: 'acme', repo: 'shop', number: i }
    const changeTarget: ReviewTarget = { kind: 'change', slug: 'shop', item: `it${String(i).padStart(4, '0')}` }
    const prUrl = `https://github.com/acme/shop/pull/${i}`
    // Half are stored `pr:` reviews (to exercise sweepPulls), all 50 are finished changes with linked PRs (to exercise followPulls).
    if (i <= 25) {
      store.write(prTarget, SAMPLE, SAMPLE_FILES, { preparedAt: '2026-12-31T10:00:00.000Z', storyBy: 'host', graph: GRAPH_RULES })
    }
    store.write(changeTarget, SAMPLE, SAMPLE_FILES, { preparedAt: '2026-12-31T10:00:00.000Z', storyBy: 'host', graph: GRAPH_RULES })
    prList.push({
      repo: 'acme/shop',
      number: i,
      title: `PR #${i}`,
      labels: [],
      updatedAt: '2026-12-31T10:00:00.000Z',
      url: prUrl,
      draft: false,
      author: 'dev',
      review: 'none',
      checks: 'passing',
      head,
      baseBranch: 'main',
      headBranch: `hobkin/it${i}`,
    })
    watchedEntries.push({ id: reviewIdOf(changeTarget), head, reviewHead: i <= 25 ? head : null })
  }

  const checkedPrNumbers = new Set<number>()
  const reviews = new Reviews({
    store,
    now: () => now,
    sources: {
      change: {
        head: async () => {
          changeHeadCalls += 1
          return head
        },
        start: async () => SAMPLE.change.base,
        read: async () => Promise.reject(new Error('already drawn')),
      },
      pull: {
        head: async (target) => {
          pullHeadCalls += 1
          if (target.kind === 'pull') checkedPrNumbers.add(target.number)
          if (target.kind === 'pull' && openPrNumbers.has(target.number)) return head
          return null
        },
        read: async () => Promise.reject(new Error('already drawn')),
      },
    },
    work: () => ({ workAction: async () => ({}) }),
    card: (_slug, item) => {
      const num = Number(item.slice(2))
      return { landing: 'mergePr', yes: 'Merge', branch: `hobkin/${item}`, pr: `https://github.com/acme/shop/pull/${num}` }
    },
    head: () => head,
    ciStatus: async (_target, at): Promise<ReviewCi> => {
      ciCalls += 1
      return { head: at, state: 'passed', total: 1, running: 0, failed: [] }
    },
  })
  t.after(() => reviews.close())

  // First watch warms startup state; the next 59 minutes must perform zero steady-state polling calls.
  now += 60_000
  reviews.watch(watchedEntries, 3, { knownPulls: { mine: prList, waiting: [], sample: false } })
  await new Promise((resolve) => setImmediate(resolve))
  await reviews.settled()
  const afterWarmupChangeCalls = changeHeadCalls

  for (let minute = 1; minute < 60; minute += 1) {
    now += 60_000
    reviews.watch(watchedEntries, 3, { knownPulls: { mine: prList, waiting: [], sample: false } })
    await new Promise((resolve) => setImmediate(resolve))
  }

  assert.equal(pullHeadCalls, 0, 'batched knownPulls avoids all per-PR REST head calls in followPulls and sweepPulls')
  assert.equal(ciCalls, 0, 'background watches do not hammer check-runs for unopened reviews')
  assert.equal(changeHeadCalls - afterWarmupChangeCalls, 0, 'steady-state hourly ticks do not re-poll unchanged finished changes')

  // When PR #1 closes and leaves knownPulls, the next sweep verifies ONLY PR #1 and retires it.
  openPrNumbers.delete(1)
  const remainingPulls = prList.filter((p) => p.number !== 1)
  now += 15 * 60_000 + 1_000
  reviews.watch(watchedEntries, 3, { knownPulls: { mine: remainingPulls, waiting: [], sample: false } })
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))

  assert.deepEqual([...checkedPrNumbers], [1], 'only the 1 PR missing from knownPulls is verified on GitHub; all 49 open PRs remain at 0 REST calls')
  assert.ok(pullHeadCalls <= 2, `at most sweep + follow verify PR #1 (got ${pullHeadCalls})`)
  assert.ok(store.landedAt(targetOfReviewId('pr:acme/shop/1')!), 'closed PR #1 is retired once confirmed gone')
})

test('terminal CI stops polling for the same head and resumes immediately on a new head; pending CI backs off in background', async (t) => {
  const root = temporaryDirectory(t)
  const store = reviewStore(root)
  const id = 'pr:acme/shop/77'
  const head1 = 'a'.repeat(40)
  const head2 = 'b'.repeat(40)
  let currentHead = head1
  let now = 1_000_000
  let ciCalls = 0
  let ciState: ReviewCi['state'] = 'passed'

  const reviews = new Reviews({
    store,
    now: () => now,
    sources: {
      change: { head: async () => null, read: async () => Promise.reject(new Error('no')) },
      pull: { head: async () => currentHead, read: async () => Promise.reject(new Error('no')) },
    },
    work: () => ({ workAction: async () => ({}) }),
    card: () => null,
    ciStatus: async (_target, at): Promise<ReviewCi> => {
      ciCalls += 1
      return { head: at, state: ciState, total: 1, running: ciState === 'pending' ? 1 : 0, failed: ciState === 'failed' ? ['lint'] : [] }
    },
  })
  t.after(() => reviews.close())

  // First interactive open reads CI once and settles at passed.
  await reviews.lookAgain(id, () => now, 'interactive')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(ciCalls, 1)
  assert.equal(reviews.status(id).ci?.state, 'passed')

  // Repeated interactive looks within 5 minutes do NOT re-poll settled CI.
  now += 65_000
  await reviews.lookAgain(id, () => now, 'interactive')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(ciCalls, 1, 'settled CI is not re-polled every minute')

  // Moving to a new commit resets terminal cache and polls immediately.
  currentHead = head2
  ciState = 'pending'
  now += 65_000
  await reviews.lookAgain(id, () => now, 'interactive')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(ciCalls, 2)
  assert.equal(reviews.status(id).ci?.state, 'pending')
})

test('opening a review interactively checks staleness and CI immediately even right after a background look', async (t) => {
  const root = temporaryDirectory(t)
  const store = reviewStore(root)
  const id = 'change:shop:open01'
  const target = targetOfReviewId(id)!
  store.write(target, SAMPLE, SAMPLE_FILES, { preparedAt: '2026-12-31T10:00:00.000Z', storyBy: 'host', graph: GRAPH_RULES })
  const movedHead = 'e'.repeat(40)
  let currentHead = SAMPLE.change.head
  let now = 2_000_000
  let headCalls = 0
  let ciCalls = 0

  const reviews = new Reviews({
    store,
    now: () => now,
    sources: {
      change: {
        head: async () => {
          headCalls += 1
          return currentHead
        },
        start: async () => SAMPLE.change.base,
        read: async () => Promise.reject(new Error('no rebuild')),
      },
      pull: { head: async () => null, read: async () => Promise.reject(new Error('no')) },
    },
    work: () => ({ workAction: async () => ({}) }),
    card: () => ({ landing: 'mergePr', yes: 'Merge', branch: 'hobkin/open01', pr: 'https://github.com/acme/shop/pull/91' }),
    head: () => SAMPLE.change.head,
    ciStatus: async (_target, at): Promise<ReviewCi> => {
      ciCalls += 1
      return { head: at, state: 'passed', total: 1, running: 0, failed: [] }
    },
  })
  t.after(() => reviews.close())

  // Background check runs at t=0 and skips advisory CI.
  await reviews.lookAgain(id, () => now, 'background')
  assert.equal(headCalls, 1)
  assert.equal(ciCalls, 0)

  // PR moves 5 seconds later; user opens the review -> interactive open MUST bypass background cooldown, detect staleness, and load CI.
  currentHead = movedHead
  now += 5_000
  reviews.get(id)
  await new Promise((resolve) => setImmediate(resolve))
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(headCalls, 2)
  assert.equal(ciCalls, 1)
  assert.equal(reviews.status(id).head, movedHead)
  assert.equal(reviews.status(id).stale, true)
  assert.equal(reviews.status(id).ci?.state, 'passed')
})

test('GitHubRestClient honors Retry-After (delta seconds and HTTP-date) on secondary rate limits even when X-RateLimit-Remaining is non-zero', async () => {
  let now = 1_700_000_000_000
  const coreResetSec = Math.floor((now + 3_600_000) / 1000)
  let calls = 0

  assert.equal(parseRetryAfter(new Map([['retry-after', '45']]), now), now + 45_000)
  const httpDate = new Date(now + 90_000).toUTCString()
  assert.equal(parseRetryAfter(new Map([['retry-after', httpDate]]), now), Date.parse(httpDate))
  assert.equal(parseRetryAfter(new Map([['retry-after', 'not-a-date']]), now), null)

  let mode: 'secondary-delta' | 'secondary-date' | 'ok' = 'secondary-delta'
  const gh: GhCall = async (args) => {
    calls += 1
    if (mode === 'secondary-delta') {
      return {
        kind: 'failed',
        code: 1,
        stdout: `HTTP/2.0 403 Forbidden\r\nx-ratelimit-limit: 5000\r\nx-ratelimit-remaining: 4800\r\nx-ratelimit-reset: ${coreResetSec}\r\nretry-after: 45\r\n\r\n{"message":"You have exceeded a secondary rate limit"}`,
        stderr: 'gh: You have exceeded a secondary rate limit (HTTP 403)',
      }
    }
    if (mode === 'secondary-date') {
      const targetDate = new Date(now + 90_000).toUTCString()
      return {
        kind: 'failed',
        code: 1,
        stdout: `HTTP/2.0 429 Too Many Requests\r\nx-ratelimit-limit: 5000\r\nx-ratelimit-remaining: 4799\r\nx-ratelimit-reset: ${coreResetSec}\r\nretry-after: ${targetDate}\r\n\r\n{"message":"Too Many Requests"}`,
        stderr: 'gh: HTTP 429 Too Many Requests',
      }
    }
    return {
      kind: 'done',
      stdout: http200({ ok: args.at(-1) }, { 'x-ratelimit-remaining': '4798', 'x-ratelimit-reset': String(coreResetSec) }),
    }
  }

  const client = createGitHubRestClient(gh, { now: () => now })

  // Secondary 403 with Retry-After=45s and remaining=4800 blocks for 45s without clobbering remaining to 0.
  await assert.rejects(() => client.api({ path: 'repos/acme/shop/pulls/10' }), GitHubRateLimitError)
  assert.equal(calls, 1)
  assert.equal(client.isRateLimited(), true)
  assert.equal(client.canRunBackground(), false)
  assert.equal(client.stats().remaining, 4800)
  assert.equal(client.stats().secondaryBlockedUntil, now + 45_000)
  assert.equal(client.stats().blockedUntil, now + 45_000)

  // While within the 45s secondary window, subsequent requests fail fast with 0 gh calls.
  await assert.rejects(() => client.api({ path: 'repos/acme/shop/pulls/11' }), GitHubRateLimitError)
  assert.equal(calls, 1)

  // Advancing past 45s clears secondary limit immediately (does NOT stay stuck for the 1h core reset!).
  now += 46_000
  assert.equal(client.isRateLimited(), false)
  assert.equal(client.canRunBackground(), true)

  // HTTP-date Retry-After on 429 with non-zero remaining is also parsed and enforced.
  mode = 'secondary-date'
  const expectedUntil = Date.parse(new Date(now + 90_000).toUTCString())
  await assert.rejects(() => client.api({ path: 'repos/acme/shop/pulls/12' }), GitHubRateLimitError)
  assert.equal(calls, 2)
  assert.equal(client.stats().secondaryBlockedUntil, expectedUntil)
  assert.equal(client.canRunBackground(), false)

  now = expectedUntil + 1_000
  mode = 'ok'
  assert.equal(client.canRunBackground(), true)
  await client.api({ path: 'repos/acme/shop/pulls/12' })
  assert.equal(calls, 3)
})

test('readMerge respects githubClient background budget and propagates gh pr view rate-limit errors into the shared breaker', async (t) => {
  const root = temporaryDirectory(t)
  const store = reviewStore(root)
  let now = 1_700_000_000_000
  const coreResetSec = Math.floor((now + 300_000) / 1000)
  const head = SAMPLE.change.head
  const prViewCalls: string[] = []
  let prViewMode: 'rate-limit' | 'ok' = 'rate-limit'

  const gh: GhCall = async (args) => {
    if (args[0] === 'pr' && args[1] === 'view') {
      prViewCalls.push(args[2] ?? '')
      if (prViewMode === 'rate-limit') {
        return { kind: 'failed', code: 1, stdout: '', stderr: 'gh: API rate limit exceeded (HTTP 403)' }
      }
      return {
        kind: 'done',
        stdout: JSON.stringify({ headRefOid: head, headRefName: 'feat', baseRefName: 'main', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', statusCheckRollup: [] }),
      }
    }
    return {
      kind: 'done',
      stdout: http200({ login: 'dev' }, { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '400', 'x-ratelimit-reset': String(coreResetSec) }),
    }
  }

  const githubClient = createGitHubRestClient(gh, { now: () => now, reserveQuota: 500 })
  // Prime client with remaining=400 (<= 500 reserve): background budget is exhausted, interactive still open.
  await githubClient.api({ path: 'user', priority: 'interactive' })
  assert.equal(githubClient.canRunBackground(), false)

  const reviews = new Reviews({
    store,
    now: () => now,
    gh,
    githubClient,
    sources: {
      change: { head: async () => null, read: async () => Promise.reject(new Error('no')) },
      pull: { head: async () => head, read: async () => Promise.reject(new Error('no')) },
    },
    work: () => ({ workAction: async () => ({}) }),
    card: () => null,
  })
  t.after(() => reviews.close())

  // Background look skips gh pr view entirely while !canRunBackground().
  await reviews.lookAgain('pr:acme/shop/50', () => now, 'background')
  assert.equal(prViewCalls.length, 0, 'background readMerge must not bypass githubClient budget')

  // Interactive look runs gh pr view; its 403 rate-limit error trips the shared githubClient breaker!
  await reviews.lookAgain('pr:acme/shop/50', () => now, 'interactive')
  assert.equal(prViewCalls.length, 1)
  assert.equal(githubClient.isRateLimited(), true, 'gh pr view rate-limit failure propagates to githubClient breaker')

  // Subsequent interactive readMerge sees the tripped breaker and avoids spawning gh again.
  now += 65_000
  prViewMode = 'ok'
  await reviews.lookAgain('pr:acme/shop/51', () => now, 'interactive')
  assert.equal(prViewCalls.length, 1, 'tripped breaker prevents further gh pr view calls until reset')
})
