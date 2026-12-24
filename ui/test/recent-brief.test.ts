import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HobkinBrief } from '#shared/protocol/hobkins.ts'
import {
  BRIEF_IDLE_MS,
  BRIEF_PRESS_GRACE_MS,
  briefClickTarget,
  closeOnClick,
  initialBriefSlot,
  isIdleGap,
  onActiveHeartbeat,
  onBriefDismiss,
  onBriefResolved,
  onManualRecap,
  onTurnStarted,
  onVisitOrReturn,
  useRecentBrief,
  useRecentBriefStore,
} from '../src/features/hobkins/recent-brief.ts'
import { mountView } from './view-draws.ts'

const T0 = 1_700_000_000_000
const MIN = 60_000
const K1 = 'a1b2c3d4:1:completed:2026-12-22T17:00:00.000Z'
const K2 = 'a1b2c3d4:2:interrupted:2026-12-22T17:20:00.000Z'

const makeBrief = (key: string, overrides: Partial<HobkinBrief> = {}): HobkinBrief => ({
  key,
  text: 'Auth fix passed tests. Ready to commit.',
  project: 'hobkin-app',
  about: 'Fixing login redirect loop',
  done: 'Patched redirect handler and verified tests pass.',
  pending: 'Ready for your approval to commit.',
  at: '2026-12-22T17:05:00.000Z',
  cached: true,
  ...overrides,
})

test('idle return triggers loading once after >= 15 minutes and resolves into a shown structured brief', () => {
  const start = initialBriefSlot(T0)
  assert.equal(isIdleGap(start, T0, T0 + 14 * MIN), false)
  assert.equal(isIdleGap(start, T0, T0 + BRIEF_IDLE_MS), true)

  // Returning within 15 minutes does nothing and updates lastActiveAt.
  const quick = onVisitOrReturn(start, { key: K1, working: false, settledAtMs: T0, now: T0 + 5 * MIN })
  assert.equal(quick.fetch, null)
  assert.equal(quick.slot.visibility, 'hidden')
  assert.equal(quick.slot.lastActiveAt, T0 + 5 * MIN)

  // Returning after 20 minutes triggers exactly one fetch.
  const back = onVisitOrReturn(quick.slot, { key: K1, working: false, settledAtMs: T0, now: T0 + 25 * MIN })
  assert.deepEqual(back.fetch, { key: K1, token: 1, again: false })
  assert.equal(back.slot.visibility, 'loading')
  assert.equal(back.slot.activeKey, K1)

  // Resolving with matching token and key shows the structured brief.
  const brief = makeBrief(K1)
  const shown = onBriefResolved(back.slot, { key: K1, token: 1, brief })
  assert.equal(shown.visibility, 'shown')
  assert.equal(shown.brief?.project, 'hobkin-app')
  assert.equal(shown.brief?.about, 'Fixing login redirect loop')
  assert.equal(shown.brief?.pending, 'Ready for your approval to commit.')
  assert.equal(shown.text, brief.text)

  // Heartbeat while reading keeps the brief visible without re-fetching.
  const active = onActiveHeartbeat(shown, T0 + 26 * MIN)
  assert.equal(active.visibility, 'shown')
  assert.equal(active.lastActiveAt, T0 + 26 * MIN)
})

test('first visit uses the last settled turn time as anchor so already-idle agents brief immediately', () => {
  const freshSlot = initialBriefSlot(null)
  // Turn finished 2 seconds ago -> not idle.
  const recent = onVisitOrReturn(freshSlot, { key: K1, working: false, settledAtMs: T0, now: T0 + 2_000 })
  assert.equal(recent.fetch, null)
  assert.equal(recent.slot.visibility, 'hidden')

  // Turn finished 25 minutes ago and agent was never tracked yet -> idle immediately.
  const stale = onVisitOrReturn(freshSlot, { key: K1, working: false, settledAtMs: T0, now: T0 + 25 * MIN })
  assert.deepEqual(stale.fetch, { key: K1, token: 1, again: false })
  assert.equal(stale.slot.visibility, 'loading')
})

test('dismissing or starting a new turn hides immediately, invalidates in-flight fetches, and never re-shows until the next idle gap', () => {
  const start = initialBriefSlot(T0)
  const back = onVisitOrReturn(start, { key: K1, working: false, settledAtMs: T0, now: T0 + 20 * MIN })
  assert.equal(back.slot.visibility, 'loading')

  // Dismiss while loading -> invalidates token 1.
  const dismissed = onBriefDismiss(back.slot, T0 + 20 * MIN + 500)
  assert.equal(dismissed.visibility, 'hidden')
  assert.equal(dismissed.dismissedKey, K1)

  // Late response for token 1 is strictly ignored.
  const afterLate = onBriefResolved(dismissed, { key: K1, token: 1, brief: makeBrief(K1, { text: 'Stale response' }) })
  assert.equal(afterLate.visibility, 'hidden')
  assert.equal(afterLate.brief, null)
  assert.equal(afterLate.text, null)

  // Quick return 3 minutes later stays hidden.
  const quickReturn = onVisitOrReturn(afterLate, { key: K1, working: false, settledAtMs: T0, now: T0 + 23 * MIN })
  assert.equal(quickReturn.fetch, null)
  assert.equal(quickReturn.slot.visibility, 'hidden')

  // Fresh idle break (20 min later) re-arms and shows again.
  const nextBreak = onVisitOrReturn(quickReturn.slot, { key: K1, working: false, settledAtMs: T0, now: T0 + 43 * MIN })
  assert.equal(nextBreak.fetch?.key, K1)
  assert.equal(nextBreak.slot.visibility, 'loading')

  const shown = onBriefResolved(nextBreak.slot, { key: K1, token: nextBreak.fetch!.token, brief: makeBrief(K1, { pending: 'Still waiting on approval.' }) })
  assert.equal(shown.visibility, 'shown')

  // Sending a message / starting a new turn immediately clears the visible brief.
  const working = onTurnStarted(shown, T0 + 44 * MIN)
  assert.equal(working.visibility, 'hidden')
  assert.equal(working.activeKey, null)
  assert.equal(working.brief, null)
  assert.equal(working.text, null)
})

test('never shows automatically while working or before any turn settles, while manual /recap works on demand and refreshes when already visible', () => {
  const start = initialBriefSlot(T0)

  // 0 settled turns -> nothing even after 1 hour.
  const zero = onVisitOrReturn(start, { key: null, working: false, settledAtMs: null, now: T0 + 60 * MIN })
  assert.equal(zero.fetch, null)
  assert.equal(zero.slot.visibility, 'hidden')

  // Working agent -> automatic idle return stays hidden.
  const busy = onVisitOrReturn(start, { key: K1, working: true, settledAtMs: T0, now: T0 + 60 * MIN })
  assert.equal(busy.fetch, null)
  assert.equal(busy.slot.visibility, 'hidden')

  // Manual /recap works even inside active stretch.
  const manual = onManualRecap(busy.slot, { key: K1, now: T0 + 61 * MIN })
  assert.equal(manual.fetch?.key, K1)
  assert.equal(manual.fetch?.again, false)
  assert.equal(manual.slot.visibility, 'loading')
  assert.equal(manual.slot.manual, true)

  const shown = onBriefResolved(manual.slot, { key: K1, token: manual.fetch!.token, brief: makeBrief(K1) })
  assert.equal(shown.visibility, 'shown')

  // Re-running /recap while already visible forces a fresh regeneration (`again: true`).
  const refresh = onManualRecap(shown, { key: K1, now: T0 + 62 * MIN })
  assert.equal(refresh.fetch?.again, true)

  // Mismatched brief key or null resolution returns cleanly to hidden.
  const mismatched = onBriefResolved(refresh.slot, { key: K1, token: refresh.fetch!.token, brief: makeBrief(K2) })
  assert.equal(mismatched.visibility, 'hidden')
  assert.equal(mismatched.brief, null)

  // Stale key mismatch during active return clears old brief cleanly.
  const shownOld = onBriefResolved(
    onManualRecap(mismatched, { key: K1, now: T0 + 63 * MIN }).slot,
    { key: K1, token: mismatched.token + 1, brief: makeBrief(K1) },
  )
  const switchedKey = onVisitOrReturn(shownOld, { key: K2, working: false, settledAtMs: T0 + 64 * MIN, now: T0 + 64 * MIN })
  assert.equal(switchedKey.slot.visibility, 'hidden')
  assert.equal(switchedKey.fetch, null)
})

/** A window that takes presses and clicks at the times a test names. */
function pressable() {
  const page = new EventTarget()
  const send = (type: string, at: number) => {
    const event = new Event(type)
    Object.defineProperty(event, 'timeStamp', { value: at })
    page.dispatchEvent(event)
  }
  return { page, press: (at: number) => send('pointerdown', at), click: (at: number) => send('click', at) }
}

test('a click anywhere closes the brief, but never the click that opened it', () => {
  const { page, press, click } = pressable()
  const shownAt = 1_000
  let closed = 0
  const stop = closeOnClick(page, shownAt, () => (closed += 1))

  // The press began before the brief appeared, and its click lands long after: an idle return by clicking.
  click(shownAt + 5_000)
  assert.equal(closed, 0)

  // The click that brings the window forward focuses it first, so the brief is up just before its press.
  press(shownAt + BRIEF_PRESS_GRACE_MS - 1)
  click(shownAt + BRIEF_PRESS_GRACE_MS + 400)
  assert.equal(closed, 0)

  // Pressing alone does nothing: the click must land first, so what was clicked still gets it.
  press(shownAt + 2_000)
  assert.equal(closed, 0)
  click(shownAt + 2_050)
  assert.equal(closed, 1)

  // A click with no press of its own, as a key on a button makes, is not a click away.
  click(shownAt + 3_000)
  assert.equal(closed, 1)

  stop()
  press(shownAt + 4_000)
  click(shownAt + 4_050)
  assert.equal(closed, 1)
})

test('closing on every keystroke changes nothing once the brief is closed', () => {
  const store = useRecentBriefStore.getState()
  store.ensureHome('/home')
  const request = store.manualRecap('/home', 'h1', { key: K1, now: T0 })!
  store.resolve('/home', 'h1', { key: K1, token: request.token, brief: makeBrief(K1) })
  assert.equal(useRecentBriefStore.getState().slots.h1?.visibility, 'shown')

  store.dismiss('/home', 'h1', T0 + 1_000)
  const { slots } = useRecentBriefStore.getState()
  assert.equal(slots.h1?.visibility, 'hidden')

  store.dismiss('/home', 'h1', T0 + 2_000)
  assert.equal(useRecentBriefStore.getState().slots, slots)
  store.dismiss('/home', 'never-opened', T0 + 2_000)
  assert.equal(useRecentBriefStore.getState().slots, slots)
})

test('on the agent page a click in the window closes the open brief, and the next one waits for a press of its own', async () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const { page, press, click } = pressable()
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: page })
  const store = useRecentBriefStore.getState()
  const visibility = () => useRecentBriefStore.getState().slots.h1?.visibility
  const open = () => {
    const request = store.manualRecap('/home', 'h1', { key: K1 })!
    store.resolve('/home', 'h1', { key: K1, token: request.token, brief: makeBrief(K1) })
  }
  const view = await mountView(() => {
    useRecentBrief({ id: 'h1', home: '/home', hobkin: undefined, connected: true, active: true })
    return null
  })
  try {
    await view.change(open)
    assert.equal(visibility(), 'shown')

    const later = performance.now() + 1_000
    await view.change(() => press(later))
    assert.equal(visibility(), 'shown')

    // Opened again between the press and its click: that click belongs to the brief before.
    await view.change(open)
    await view.change(() => click(later + 50))
    assert.equal(visibility(), 'shown')

    await view.change(() => press(later + 1_000))
    await view.change(() => click(later + 1_050))
    assert.equal(visibility(), 'hidden')
  } finally {
    await view.unmount()
    if (before) Object.defineProperty(globalThis, 'window', before)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})

test('in a multi-agent grid, clicking one brief closes only that pane’s brief and leaves other open briefs untouched', async () => {
  const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const win = pressable()
  const paneA = pressable()
  const paneB = pressable()
  const scopeA = { current: { closest: (selector: string) => (selector === '[data-agent-pane]' ? (paneA.page as unknown as Element) : null) } }
  const scopeB = { current: { closest: (selector: string) => (selector === '[data-agent-pane]' ? (paneB.page as unknown as Element) : null) } }

  assert.equal(briefClickTarget(scopeA.current, win.page, true), paneA.page)
  assert.equal(briefClickTarget({ closest: () => null }, win.page, true), null, 'in a grid without a pane element, fail closed instead of listening on the shared window')
  assert.equal(briefClickTarget({ closest: () => null }, win.page, false), win.page, 'standalone pages fall back to window')

  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: win.page })
  const store = useRecentBriefStore.getState()
  const openBoth = () => {
    const reqA = store.manualRecap('/home', 'h1', { key: K1 })!
    store.resolve('/home', 'h1', { key: K1, token: reqA.token, brief: makeBrief(K1) })
    const reqB = store.manualRecap('/home', 'h2', { key: K2 })!
    store.resolve('/home', 'h2', { key: K2, token: reqB.token, brief: makeBrief(K2) })
  }
  const view = await mountView(() => {
    useRecentBrief({ id: 'h1', home: '/home', hobkin: undefined, connected: true, active: true, scope: scopeA, inPane: true })
    useRecentBrief({ id: 'h2', home: '/home', hobkin: undefined, connected: true, active: true, scope: scopeB, inPane: true })
    return null
  })
  try {
    await view.change(openBoth)
    assert.equal(useRecentBriefStore.getState().slots.h1?.visibility, 'shown')
    assert.equal(useRecentBriefStore.getState().slots.h2?.visibility, 'shown')

    const later = performance.now() + 1_000
    // Clicking outside both panes (e.g. sidebar / window) leaves both grid briefs open.
    await view.change(() => {
      win.press(later)
      win.click(later + 50)
    })
    assert.equal(useRecentBriefStore.getState().slots.h1?.visibility, 'shown')
    assert.equal(useRecentBriefStore.getState().slots.h2?.visibility, 'shown')

    // Clicking inside pane A (its brief or pane) closes ONLY h1; h2 stays open.
    await view.change(() => {
      paneA.press(later + 200)
      paneA.click(later + 250)
    })
    assert.equal(useRecentBriefStore.getState().slots.h1?.visibility, 'hidden')
    assert.equal(useRecentBriefStore.getState().slots.h2?.visibility, 'shown')

    // Clicking inside pane B then closes h2.
    await view.change(() => {
      paneB.press(later + 400)
      paneB.click(later + 450)
    })
    assert.equal(useRecentBriefStore.getState().slots.h2?.visibility, 'hidden')
  } finally {
    await view.unmount()
    if (before) Object.defineProperty(globalThis, 'window', before)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
