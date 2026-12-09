import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import type { Review } from '#shared/review/types.ts'
import { IDLE_STATUS, type ReviewStatus } from '#shared/review/status.ts'
import { openPreparedReviewFor, exactReadHead } from '../src/features/review/review-journey-drive.ts'
import { createReviewLoader, type ReviewCommands } from '../src/features/review/loader.ts'
import { createReviewMemory } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { registerActiveReviewSession } from '../src/features/review/state/live-session.ts'
import { shownPlaces } from '../src/features/review/state/cursor.ts'
import { useView } from '../src/app/view-store.ts'
import { hostStore } from '../src/lib/host/client.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const id = 'pr:fixture/example/1', home = '/fixture/prepared', head = sample.change.head, replacement = 'f'.repeat(40)
const ready: ReviewStatus = { ...IDLE_STATUS(id), state: 'ready', head }
const review = { ...sample, id }

test('prepared opener binds native intent to exact loaded identity and never prepares after replacement', async () => {
  const oldView = useView.getState(), oldHost = hostStore.getState()
  hostStore.setState({ home, epoch: 23, snapshotReady: true, snapshot: { ...oldHost.snapshot, connection: 'connected' } })
  useView.setState({ screen: 'work', openReview: null, trail: [] })
  let allowed = true
  const mayAct = () => allowed
  try {
    assert.equal(openPreparedReviewFor(home, id, replacement.slice(0, 8), mayAct), null)
    assert.equal(openPreparedReviewFor(home, 'pr:Fixture/example/1', head, mayAct), null)
    assert.equal(openPreparedReviewFor('/other', id, head, mayAct), null)
    const opening = openPreparedReviewFor(home, id, head, mayAct)!
    assert.ok(opening)
    assert.equal(useView.getState().openReview, id)
    assert.equal(exactReadHead(home, id), head)
    assert.equal(opening.mounted(), null)
    assert.equal(openPreparedReviewFor(home, id, head, mayAct), null)
    const calls: Array<{ name: string; args: unknown }> = []
    const memory = createReviewMemory()
    let status = ready, getReview = review
    const command = (async (name: string, args: unknown) => {
      calls.push({ name, args })
      if (name === 'review.status') return status
      if (name === 'review.get') return { review: getReview, status, notes: { entries: [], draft: null } }
      throw new Error(`Unexpected ${name}`)
    }) as ReviewCommands
    const makeLoader = () => createReviewLoader({ id, scope: `host:${home}`, exactHead: exactReadHead(home, id), memory, command })
    // Replacement already visible to status, then replacement racing the exact get.
    status = { ...ready, head: replacement }
    const wrongStatus = makeLoader()
    await wrongStatus.load()
    assert.equal(wrongStatus.getState().status, 'error')
    wrongStatus.dispose()
    status = ready
    getReview = { ...review, change: { ...review.change, head: replacement } }
    const wrongGet = makeLoader()
    await wrongGet.load()
    assert.equal(wrongGet.getState().review, null)
    wrongGet.dispose()
    assert.equal(opening.mounted(), null)
    getReview = review
    const loader = makeLoader()
    await loader.load()
    assert.equal(loader.getState().status, 'ready')
    const loaded = loader.getState().review!
    const register = (value: Review, epoch = 23, workspaceReady = () => true) => registerActiveReviewSession({ reviewId: id, session: createSession(value, memory), place: 'fixture', shown: shownPlaces(null), workspaceEpoch: epoch, workspaceReady })
    for (const [value, epoch] of [[review, 23], [loaded, 22], [{ ...loaded, change: { ...loaded.change, head: replacement } }, 23]] as const) {
      const stop = register(value, epoch)
      assert.equal(opening.mounted(), null)
      stop()
    }
    const stop = register(loaded, 23, () => loader.getState().status === 'ready')
    try {
      assert.equal(opening.mounted()?.session.getState().review.id, id)
      assert.equal(opening.mounted()?.session.getState().review.change.head, head)
      allowed = false
      assert.equal(opening.mounted(), null)
      allowed = true
      status = { ...ready, stale: true }
      await loader.check()
      assert.equal(loader.getState().status, 'error')
      assert.equal(opening.mounted(), null)
      hostStore.setState({ epoch: 24 })
      assert.equal(exactReadHead(home, id), undefined)
      assert.equal(opening.mounted(), null)
      assert.notEqual(useView.getState().screen, 'review')
    } finally { stop(); loader.dispose() }
    assert.ok(calls.length > 0)
    for (const call of calls) {
      assert.ok(call.name === 'review.status' || call.name === 'review.get')
      assert.deepEqual(call.args, { id, exactHead: head })
    }
  } finally {
    useView.setState(oldView, true)
    hostStore.setState(oldHost, true)
  }
})
