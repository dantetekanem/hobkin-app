import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { test } from 'node:test'
import type { AssessmentStatus } from '../../shared/review/assessment.ts'
import { IDLE_STATUS } from '../../shared/review/status.ts'
import { reviewBadge, saysHigh } from '../src/features/work/review-badge.ts'

// Keep the hook's state across renders and commit effects separately, without a browser.

const ID = 'change:storefront:d2c4e8'
const A = 'a'.repeat(40)
const B = 'b'.repeat(40)
const risky: AssessmentStatus = {
  state: 'ready', head: A,
  summary: { level: 'high', critical: false, needsYou: 1, worthALook: 0, safe: 0, storyBy: 'host', at: '2026-11-20T10:00:00Z' },
}
const answered = () => new Promise((resolve) => setImmediate(resolve))

/** The hook with React and the host replaced, so its renders and effects run one by one in the test. */
async function loadHook(t: { after(run: () => void): void }) {
  let state: unknown, ref: { current: unknown } | undefined, deps: unknown[] | undefined
  let effect: () => (() => void) | undefined, cleanup: (() => void) | undefined
  let respond: (...args: unknown[]) => unknown
  let host = { home: '/test', epoch: 1, link: 'open' as 'open' | 'lost' }
  const listeners = new Set<(state: typeof host, prev: typeof host) => void>()
  mock.module('react', () => ({
    useState: () => [state, (value: unknown) => { state = value }],
    useRef: (initial: unknown) => ref ??= { current: initial },
    useCallback: (callback: unknown) => callback,
    useEffect: (run: typeof effect, next: unknown[]) => {
      if (deps && next.every((value, i) => Object.is(value, deps![i]))) return
      deps = next
      effect = run
    },
  }))
  mock.module('@/lib/host/index.ts', () => ({
    runCommand: (...args: unknown[]) => respond(...args),
    useHost: (select: (v: typeof host) => unknown) => select(host),
    hostStore: {
      getState: () => host,
      subscribe: (fn: (state: typeof host, prev: typeof host) => void) => {
        listeners.add(fn)
        return () => listeners.delete(fn)
      },
    },
  }))
  const { useChangeReview } = await import('../src/features/work/use-change-review.ts')
  const setResponder = (run: typeof respond) => { respond = run }
  const setHost = (patch: Partial<typeof host>) => {
    const prev = host
    host = { ...host, ...patch }
    for (const fn of listeners) fn(host, prev)
  }
  const commit = () => { cleanup?.(); cleanup = effect() }
  t.after(() => { cleanup?.(); mock.restore() })
  return { useChangeReview, commit, setResponder, setHost }
}

test('a failed first status request for the new head does not keep the old review badge or merge styling', async (t) => {
  const { useChangeReview, commit, setResponder } = await loadHook(t)

  const status = { ...IDLE_STATUS(ID), state: 'ready', head: A, assessment: risky }
  const respond = t.mock.fn(async () => status)
  setResponder(respond)
  useChangeReview(ID, A)
  commit()
  await answered()
  const { assessment } = useChangeReview(ID, A)
  assert.equal(reviewBadge(assessment).tone, 'bad')
  assert.equal(saysHigh(assessment), true)

  const reject = t.mock.fn(async () => { throw new Error('Host temporarily unavailable') })
  setResponder(reject)
  const beforeRequest = useChangeReview(ID, B).assessment
  commit()
  await answered()
  assert.equal(reject.mock.callCount(), 1)
  const afterFailure = useChangeReview(ID, B).assessment
  assert.equal(reviewBadge(afterFailure).tone, 'quiet')
  assert.equal(saysHigh(afterFailure), false)
  assert.equal(beforeRequest, undefined, 'the old assessment is hidden even before the effect runs')

  setResponder(async () => ({ ...status, head: B, assessment: { ...risky, head: B } }))
  await useChangeReview(ID, B).again()
  assert.equal(useChangeReview(ID, B).assessment?.head, B)
})

test('a card a commit behind its branch, as before Hobkin looks at the branch again, shows the review the host runs at the newer commit', async (t) => {
  const { useChangeReview, commit, setResponder } = await loadHook(t)
  const other = 'change:storefront:5be1a0'
  const C = 'c'.repeat(40)
  // Hobkin's card still names A. The host looked the branch up in git, found B, and reviews B.
  const running: AssessmentStatus = {
    state: 'running',
    head: B,
    percent: 20,
    now: 'Running the checkout tests',
  }
  setResponder(async () => ({ ...IDLE_STATUS(other), state: 'preparing', head: B, assessment: running }))

  useChangeReview(other, A)
  commit()
  await answered()

  assert.equal(reviewBadge(useChangeReview(other, A).assessment).label, 'Reviewing · 20%')
  assert.equal(useChangeReview(other, C).assessment, undefined, 'once the card names another commit, the answer given for the old card is hidden until the host answers again')
})

test('useChangeReview does not poll when host link is not open', async (t) => {
  const { useChangeReview, commit, setResponder, setHost } = await loadHook(t)
  const asked = t.mock.fn(async () => ({ ...IDLE_STATUS(ID), state: 'ready', head: A, assessment: risky }))
  setResponder(asked)
  setHost({ link: 'lost' })
  useChangeReview(ID, A)
  commit()
  await answered()
  assert.equal(asked.mock.callCount(), 0, 'offline link must not issue review.status requests')

  setHost({ link: 'open' })
  useChangeReview(ID, A)
  commit()
  await answered()
  assert.equal(asked.mock.callCount(), 1, 'reconnecting resumes polling once')
})
