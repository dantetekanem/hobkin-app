import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review } from '#shared/review/types.ts'
import { nodeRect } from '#shared/review/layout.ts'
import { frameStep, storyDock, toScreen, uncoveredArea } from '../src/features/review/story/camera.ts'
import { escapeReview } from '../src/features/review/entry.ts'
import { pressKey } from '../src/features/review/keys.ts'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession, type Session } from '../src/features/review/state/session.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const effects = { panelKey: () => false, toggleSteps: () => {}, verdict: () => {}, proofKey: () => {} }
const press = (session: ReturnType<typeof createSession>, key: string) => pressKey(session.getState(), { key, shift: false, alt: false }, effects)
/** What the reviewer sees of where they are: the step, the focus, the open wire, the code, selected lines and the last move. */
const where = ({ story, focus, wire, code, selection, pointed, move }: Session) => ({ step: story.step, detour: story.detour, focus, wire, code, selection, pointed, move: move.key })

test('Enter opens the code of the node in focus, and Enter again closes it and puts the review back as it was', () => {
  const session = createSession(sample, createReviewMemory(memoryStorage()))
  session.getState().goTo(3)
  // A wire's label is open when Enter is pressed: the code takes its place, and gives it back.
  const focus = new Set(session.getState().focus)
  const wire = session.getState().view.edges.find((edge) => focus.has(edge.from) || focus.has(edge.to))!.id
  session.getState().openWire(wire)
  const before = where(session.getState())

  assert.equal(press(session, 'Enter'), true)
  assert.ok(session.getState().code, 'the first Enter opens the code')
  assert.equal(session.getState().wire, null)
  // Lines picked in the code for a note are the code's, and go with it.
  const anchor = session.getState().nodeOf.get(session.getState().code!)!.anchors[0]!
  session.getState().selectLines({ kind: 'lines', fileId: anchor.fileId, side: anchor.side, startLine: anchor.startLine, endLine: anchor.startLine, hash: 'h' })

  assert.equal(press(session, 'Enter'), true, 'the second Enter is the review\'s too')
  assert.deepEqual(where(session.getState()), before, 'the review is back as it was before the code opened')
})

test('navigation to another code file drops selected lines before starting a note', () => {
  const session = createSession(sample, createReviewMemory(memoryStorage()))
  session.getState().goTo(3)
  press(session, 'Enter')
  const anchor = session.getState().nodeOf.get(session.getState().code!)!.anchors[0]!
  session.getState().selectLines({ kind: 'lines', fileId: anchor.fileId, side: anchor.side, startLine: anchor.startLine, endLine: anchor.startLine, hash: 'h' })
  session.getState().goTo(5)
  const next = session.getState().nodeOf.get(session.getState().code!)!.anchors[0]!
  assert.notEqual(next.fileId, anchor.fileId)
  session.getState().startNote('comment')
  assert.deepEqual(session.getState().editor?.target, { kind: 'step' })
  assert.equal(session.getState().selection, null)
})

test('graph code selection follows ReviewCodeSelection traces', () => {
  const session = createSession(sample, createReviewMemory(memoryStorage()))
  const targets = new Map<string, string>()
  function observe() {
    const state = session.getState()
    if (state.code && !targets.has(state.code)) {
      targets.set(state.code, targets.size === 0 ? 'A' : 'B')
    }
    const code = state.code ? targets.get(state.code)! : 'closed'
    const file = state.code ? state.nodeOf.get(state.code)?.anchors[0]?.fileId : undefined
    const selection = state.selection == null ? 'none' : state.selection.fileId === file ? code : 'foreign'
    return { code, selection }
  }
  const trace = [observe()]
  const pick = () => {
    const state = session.getState()
    const anchor = state.nodeOf.get(state.code!)!.anchors[0]!
    state.selectLines({ kind: 'lines', fileId: anchor.fileId, side: anchor.side, startLine: anchor.startLine, endLine: anchor.startLine, hash: 'h' })
  }
  session.getState().goTo(3)
  press(session, 'Enter')
  trace.push(observe())
  pick()
  trace.push(observe())
  session.getState().goTo(5)
  trace.push(observe())
  pick()
  trace.push(observe())
  session.getState().closeCode()
  trace.push(observe())

  const allowed = [
    { code: 'closed', selection: 'none' }, // Init
    { code: 'A', selection: 'none' },     // Navigate
    { code: 'A', selection: 'A' },        // Pick
    { code: 'B', selection: 'none' },     // Navigate
    { code: 'B', selection: 'B' },        // Pick
    { code: 'closed', selection: 'none' }, // Close
  ]
  assert.equal(targets.size, 2)
  const compare = (observed: typeof trace) => assert.deepEqual(observed, allowed)
  compare(trace)
  const stale = trace.map((state, index) => index === 3 ? { ...state, selection: 'A' } : state)
  assert.throws(() => compare(stale), { code: 'ERR_ASSERTION' })
})

test('story visits and panel changes preserve the joint navigation, share and frame invariant', () => {
  const storage = memoryStorage()
  const memory = createReviewMemory(storage)
  const session = createSession(sample, memory)
  const canvas = { width: 1000, height: 1000 }
  const observe = () => {
    const state = session.getState()
    const share = memory.getState().panelShare ?? 0.3
    const restored = createReviewMemory(storage).getState().panelShare ?? 0.3
    const area = storyDock(uncoveredArea(canvas, { top: 76, bottom: 60 + (state.code ? share * canvas.height : 0) })).graph
    const focus = state.focus.map((id) => state.nodeOf.get(id)!).map((node) => nodeRect(node.kind, node.position))
    return { step: state.story.step, seen: state.story.seen.includes(state.view.story[state.story.step]!.id), share, restored, open: state.code != null, area, focus, camera: frameStep({ focus, area }).camera }
  }
  session.getState().goTo(3)
  const trace = [observe()]
  press(session, 'Enter')
  trace.push(observe())
  memory.getState().setPanelShare(0.7)
  trace.push(observe())
  session.getState().goTo(5)
  trace.push(observe())
  session.getState().closeCode()
  trace.push(observe())

  assert.deepEqual(trace.map(({ step, share, open }) => [step, share, open]), [[3, 0.3, false], [3, 0.3, true], [3, 0.7, true], [5, 0.7, true], [5, 0.7, false]])
  const allowed = ({ seen, share, restored, area, focus, camera }: typeof trace[number]) => {
    return seen && share >= 0.2 && share <= 0.7 && restored === share && focus.every((rect) => {
      const box = toScreen(rect, camera, area)
      return box.x >= area.x - 0.5 && box.y >= area.y - 0.5 && box.x + box.width <= area.x + area.width + 0.5 && box.y + box.height <= area.y + area.height + 0.5
    })
  }
  assert.ok(trace.every(allowed))
  assert.equal(allowed({ ...trace[3]!, restored: 0.3 }), false, 'stale saved share violates the joint invariant')
})

test('a move while the code is open keeps the reviewer where they went once Enter closes it, and Escape still closes it as before', () => {
  const session = createSession(sample, createReviewMemory(memoryStorage()))
  session.getState().goTo(3)
  press(session, 'Enter')
  press(session, 'ArrowRight')
  assert.ok(session.getState().code, 'the code follows the step')
  press(session, 'Enter')
  assert.deepEqual([session.getState().story.step, session.getState().code, session.getState().wire], [4, null, null])

  press(session, 'Enter')
  let exits = 0
  const escape = () => escapeReview(session.getState(), () => exits++)
  escape()
  assert.equal(session.getState().code, null)
  assert.equal(exits, 0)
  escape()
  assert.equal(exits, 1)
})
