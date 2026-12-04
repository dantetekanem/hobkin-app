import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review } from '#shared/review/types.ts'
import { escapeReview } from '../src/features/review/entry.ts'
import { tabBeside } from '../src/features/review/code/CodePanel.tsx'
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

test('with the code open, Shift with Left and Right go to its blocks when it shows several, and along a wire when it shows one', () => {
  const asked: string[] = []
  let blocks = 2
  const panel = { ...effects, panelKey: (key: string, shift: boolean) => (asked.push(`${shift ? '⇧' : ''}${key}`), shift && key.startsWith('Arrow') && blocks > 1) }
  const session = createSession(sample, createReviewMemory(memoryStorage()))
  const shifted = (key: string) => pressKey(session.getState(), { key, shift: true, alt: false }, panel)
  session.getState().goTo(3)
  press(session, 'Enter')
  const focus = session.getState().focus

  assert.equal(shifted('ArrowRight'), true)
  assert.deepEqual(session.getState().focus, focus, 'the panel moved to its next block, so the focus stays')
  assert.equal(shifted('ArrowLeft'), true)
  assert.deepEqual(session.getState().focus, focus, 'and back to the block before')

  blocks = 1
  assert.equal(shifted('ArrowRight'), true)
  assert.notDeepEqual(session.getState().focus, focus, 'with one block, the review follows a wire to the next node, as before')
  assert.deepEqual(asked, ['⇧ArrowRight', '⇧ArrowLeft', '⇧ArrowRight'])
})

test('the code\'s blocks go round the ends, and a single block has none beside it', () => {
  const blocks = ['a', 'b', 'c']
  assert.equal(tabBeside(blocks, 'b', 1), 'c')
  assert.equal(tabBeside(blocks, 'c', 1), 'a')
  assert.equal(tabBeside(blocks, 'a', -1), 'c')
  assert.equal(tabBeside(['a'], 'a', 1), undefined)
})
