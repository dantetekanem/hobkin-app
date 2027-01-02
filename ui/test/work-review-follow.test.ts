import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AssessmentStatus } from '../../shared/review/assessment.ts'
import { IDLE_STATUS, type PreparePhase, type ReviewStatus } from '../../shared/review/status.ts'
import { followChangeReview, type ChangeReviewCommands } from '../src/features/work/review-follow.ts'
import { reviewStarted } from '../src/features/work/review-started.ts'

const ID = 'change:storefront:d2c4e8'
const HEAD = 'c0ffee12'.padEnd(40, '0')
const READY: AssessmentStatus = {
  state: 'ready',
  head: HEAD,
  summary: { level: 'mid', critical: false, needsYou: 0, worthALook: 2, safe: 3, storyBy: 'model', at: '2026-11-12T10:00:00.000Z' },
}

interface FakeHost {
  assessment: AssessmentStatus | undefined
  phase: PreparePhase | null
  asked: number
  failNext: boolean
  run: ChangeReviewCommands
}

/** A host whose change review the test moves along. It counts how often it was asked, and can fail once. */
function hostAt(assessment: AssessmentStatus | undefined, phase: PreparePhase | null = null): FakeHost {
  const host: FakeHost = {
    assessment,
    phase,
    asked: 0,
    failNext: false,
    run: (async (name, args) => {
      assert.equal(name, 'review.status')
      assert.deepEqual(args, { id: ID })
      host.asked += 1
      if (host.failNext) {
        host.failNext = false
        throw new Error('The host is not answering.')
      }
      const status: ReviewStatus = { ...IDLE_STATUS(ID), state: 'ready', head: HEAD, phase: host.phase }
      return host.assessment ? { ...status, assessment: host.assessment } : status
    }) as ChangeReviewCommands,
  }
  return host
}

/** Lets the host's answers in. */
const answered = () => new Promise((resolve) => setImmediate(resolve))

test('a card asks how its change review stands at once, every five seconds while it is queued or running, and no more once it is ready', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const host = hostAt({ state: 'queued', head: HEAD })
  const shown: (string | undefined)[] = []
  followChangeReview({ id: ID, run: host.run, onStatus: (status) => shown.push(status?.state) })
  await answered()
  assert.equal(host.asked, 1, 'asked once, when the card mounts')

  host.assessment = { state: 'running', head: HEAD, percent: 40, now: 'triage: 3 files sorted into 2 buckets' }
  t.mock.timers.tick(4_999)
  await answered()
  assert.equal(host.asked, 1, 'not before five seconds')
  t.mock.timers.tick(1)
  await answered()
  assert.equal(host.asked, 2)

  host.assessment = READY
  t.mock.timers.tick(5_000)
  await answered()
  t.mock.timers.tick(30_000)
  await answered()
  assert.equal(host.asked, 3, 'a ready review is not asked about again')
  assert.deepEqual(shown, ['queued', 'running', 'ready'])
})

test('a review that has not started yet is asked about again every thirty seconds, so the card sees the background start it', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const host = hostAt({ state: 'idle', head: HEAD })
  followChangeReview({ id: ID, run: host.run, onStatus: () => {} })
  await answered()
  t.mock.timers.tick(5_000)
  await answered()
  assert.equal(host.asked, 1, 'not as often as one under way')
  t.mock.timers.tick(25_000)
  await answered()
  assert.equal(host.asked, 2)
})

test('it asks only once about a review that failed, or that this host does not run', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const cases: { assessment: AssessmentStatus | undefined; phase?: PreparePhase }[] = [
    { assessment: { state: 'failed', head: HEAD, error: 'The tests would not start.' } },
    // An older host says nothing of change reviews, even while it prepares the review itself.
    { assessment: undefined, phase: 'queued' },
  ]
  for (const { assessment, phase } of cases) {
    const host = hostAt(assessment, phase)
    const shown: (AssessmentStatus | undefined)[] = []
    followChangeReview({ id: ID, run: host.run, onStatus: (status) => shown.push(status) })
    await answered()
    t.mock.timers.tick(30_000)
    await answered()
    assert.equal(host.asked, 1, assessment?.state ?? 'no change review')
    assert.deepEqual(shown, [assessment])
  }
})

test('once the card goes away nothing more is asked, and an answer still on its way is dropped', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const host = hostAt({ state: 'running', head: HEAD, percent: 10 })
  const shown: unknown[] = []
  const follow = followChangeReview({ id: ID, run: host.run, onStatus: (status) => shown.push(status) })
  follow.stop()
  await answered()
  t.mock.timers.tick(30_000)
  await answered()
  assert.equal(host.asked, 1)
  assert.deepEqual(shown, [])
})

test('an ask that fails while the review is under way is asked again five seconds later', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const host = hostAt({ state: 'running', head: HEAD, percent: 10 })
  const shown: (string | undefined)[] = []
  followChangeReview({ id: ID, run: host.run, onStatus: (status) => shown.push(status?.state) })
  await answered()

  host.failNext = true
  t.mock.timers.tick(5_000)
  await answered()
  assert.equal(host.asked, 2)

  host.assessment = READY
  t.mock.timers.tick(5_000)
  await answered()
  assert.equal(host.asked, 3)
  assert.deepEqual(shown, ['running', 'ready'], 'the failed ask changed nothing on the card')
})

test('while the review itself is being prepared the card says it is reviewing, and while it waits its turn that it is queued', async () => {
  for (const [phase, state, now] of [
    ['reading', 'running', 'Reading the change'],
    ['arranging', 'running', 'Arranging the story'],
    ['checking', 'running', 'Checking the result'],
    ['queued', 'queued', undefined],
  ] as const) {
    // The change review the host puts behind the graph it draws says queued until that graph is drawn.
    for (const assessment of [{ state: 'idle', head: HEAD }, { state: 'queued', head: HEAD }, READY] as const) {
      const host = hostAt(assessment, phase)
      const shown: (AssessmentStatus | undefined)[] = []
      const follow = followChangeReview({ id: ID, run: host.run, onStatus: (status) => shown.push(status) })
      await answered()
      follow.stop()
      assert.equal(shown[0]?.state, state, `${phase} over ${assessment.state}`)
      assert.equal(shown[0]?.now, now, `${phase} over ${assessment.state}`)
    }
  }
})

test('a change review already running says its own progress while the review is built', async () => {
  for (const phase of ['queued', 'reading'] as const) {
    const host = hostAt({ state: 'running', head: HEAD, percent: 40, now: 'triage: 3 files sorted' }, phase)
    const shown: (AssessmentStatus | undefined)[] = []
    const follow = followChangeReview({ id: ID, run: host.run, onStatus: (status) => shown.push(status) })
    await answered()
    follow.stop()
    assert.deepEqual([shown[0]?.state, shown[0]?.percent, shown[0]?.now], ['running', 40, 'triage: 3 files sorted'], phase)
  }
})

test('a review started in this window is asked about at once by every card that shows it, and by no other', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const host = hostAt({ state: 'idle', head: HEAD })
  const shown: (string | undefined)[] = []
  const follow = followChangeReview({ id: ID, run: host.run, onStatus: (status) => shown.push(status?.state) })
  await answered()
  assert.equal(host.asked, 1)

  host.phase = 'reading'
  reviewStarted('change:storefront:another')
  await answered()
  assert.equal(host.asked, 1, 'another review starting asks nothing')
  reviewStarted(ID)
  await answered()
  assert.equal(host.asked, 2, 'asked at once, not thirty seconds later')
  assert.deepEqual(shown, ['idle', 'running'])

  follow.stop()
  reviewStarted(ID)
  await answered()
  assert.equal(host.asked, 2, 'a card that went away asks nothing')
})

test('scoped followers sharing (home, epoch, id) share one ref-counted poll loop and fan out updates', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const host = hostAt({ state: 'running', head: HEAD, percent: 25 })
  const firstShown: (number | undefined)[] = []
  const secondShown: (number | undefined)[] = []
  const scope = '/home/one\0epoch1'

  const first = followChangeReview({ id: ID, scope, run: host.run, onStatus: (s) => firstShown.push(s?.percent) })
  await answered()
  assert.equal(host.asked, 1)
  assert.deepEqual(firstShown, [25])

  // Mounting a second subscriber (e.g. expanded StackGroup ChangeRow) reuses the poll and immediately gets cached status.
  const second = followChangeReview({ id: ID, scope, run: host.run, onStatus: (s) => secondShown.push(s?.percent) })
  assert.equal(host.asked, 1, 'no duplicate review.status RPC when second subscriber mounts')
  assert.deepEqual(secondShown, [25], 'new subscriber immediately receives cached status')

  host.assessment = { state: 'running', head: HEAD, percent: 60 }
  t.mock.timers.tick(5_000)
  await answered()
  assert.equal(host.asked, 2, 'single shared poll tick serves both subscribers')
  assert.deepEqual(firstShown, [25, 60])
  assert.deepEqual(secondShown, [25, 60])

  // Stopping one subscriber keeps the shared poll alive for the remaining subscriber.
  first.stop()
  host.assessment = { state: 'running', head: HEAD, percent: 90 }
  t.mock.timers.tick(5_000)
  await answered()
  assert.equal(host.asked, 3)
  assert.deepEqual(firstShown, [25, 60])
  assert.deepEqual(secondShown, [25, 60, 90])

  // Stopping the last subscriber tears down the shared poll loop.
  second.stop()
  t.mock.timers.tick(30_000)
  await answered()
  assert.equal(host.asked, 3)
})

test('followChangeReview pauses while hidden, data-away, or offline and applies exponential backoff on repeated errors', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalObserver = Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver')
  let visibility: 'visible' | 'hidden' = 'visible'
  let away = false
  let online = true
  const visListeners = new Set<() => void>()
  const awayListeners = new Set<() => void>()
  const resumeListeners = new Set<() => void>()

  Object.defineProperty(globalThis, 'MutationObserver', {
    configurable: true,
    value: class {
      private cb: () => void
      constructor(cb: () => void) { this.cb = cb }
      observe() { awayListeners.add(this.cb) }
      disconnect() { awayListeners.delete(this.cb) }
    },
  })
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get visibilityState() { return visibility },
      addEventListener: (type: string, fn: () => void) => { if (type === 'visibilitychange') visListeners.add(fn) },
      removeEventListener: (type: string, fn: () => void) => { if (type === 'visibilitychange') visListeners.delete(fn) },
      documentElement: { hasAttribute: (name: string) => name === 'data-away' && away },
    },
  })

  try {
    const host = hostAt({ state: 'running', head: HEAD, percent: 10 })
    const follow = followChangeReview({
      id: ID,
      run: host.run,
      canPoll: () => online,
      onResume: (fn) => { resumeListeners.add(fn); return () => resumeListeners.delete(fn) },
      onStatus: () => {},
    })
    await answered()
    assert.equal(host.asked, 1)

    // Hide page -> pauses polling completely.
    visibility = 'hidden'
    for (const fn of visListeners) fn()
    t.mock.timers.tick(60_000)
    await answered()
    assert.equal(host.asked, 1, 'no polling while hidden')

    // Visible again -> refreshes once immediately.
    visibility = 'visible'
    for (const fn of visListeners) fn()
    await answered()
    assert.equal(host.asked, 2, 'resumes once on visibility return')

    // Go offline -> pauses polling; return online -> resumes once.
    online = false
    for (const fn of resumeListeners) fn()
    t.mock.timers.tick(60_000)
    await answered()
    assert.equal(host.asked, 2, 'no polling while offline')
    online = true
    for (const fn of resumeListeners) fn()
    await answered()
    assert.equal(host.asked, 3)

    // Consecutive errors back off exponentially (5s -> 10s -> 20s -> 40s -> 60s).
    host.failNext = true
    t.mock.timers.tick(5_000)
    await answered()
    assert.equal(host.asked, 4)

    // 1st failure schedules retry at 5s; make it fail again -> 2nd failure backs off to 10s.
    host.failNext = true
    t.mock.timers.tick(5_000)
    await answered()
    assert.equal(host.asked, 5)
    t.mock.timers.tick(5_000)
    await answered()
    assert.equal(host.asked, 5, '2nd consecutive error backs off past 5s to 10s')
    host.failNext = true
    t.mock.timers.tick(5_000)
    await answered()
    assert.equal(host.asked, 6, 'fires at 10s')
    t.mock.timers.tick(19_999)
    await answered()
    assert.equal(host.asked, 6, '3rd consecutive error backs off to 20s')
    t.mock.timers.tick(1)
    await answered()
    assert.equal(host.asked, 7, 'fires at 20s and resets backoff on success')

    // Success resets cadence back to 5s.
    t.mock.timers.tick(5_000)
    await answered()
    assert.equal(host.asked, 8)
    follow.stop()
  } finally {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument)
    else Reflect.deleteProperty(globalThis, 'document')
    if (originalObserver) Object.defineProperty(globalThis, 'MutationObserver', originalObserver)
    else Reflect.deleteProperty(globalThis, 'MutationObserver')
  }
})
