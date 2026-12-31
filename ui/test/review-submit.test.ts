import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createElement } from 'react'
import type { Review } from '#shared/review/types.ts'
import type { Verdict } from '#shared/review/verdict.ts'
import { pressKey, type KeyEffects } from '../src/features/review/keys.ts'
import { doesOf, submitKey, submitOf, type SubmitLine, type SubmitPress } from '../src/features/review/panel/foot.ts'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { createVerdictChoices, type VerdictCommands } from '../src/features/review/verdict.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const CHANGE = 'change:hobkin:7d02c9'
const PULL = 'pr:acme/shop/482'
const THEIRS = { author: 'dev', mine: false }

/** Each line as the reader sees it: its words and its key. */
const shown = (lines: readonly SubmitLine[]) => lines.map((line) => [line.label, line.keys ?? null])
/** What each line does: the host's verdict it shows and then gives, or the discussion, or Remove. */
const sends = (lines: readonly SubmitLine[]) => lines.map((line) => (line.kind === 'verdict' ? line.verdict : line.kind))
const press = (key: string, more: Partial<SubmitPress> = {}): SubmitPress => ({ key, meta: false, ctrl: false, alt: false, shift: false, repeat: false, onButton: false, ...more })

test("Submit lists the review's own choices, each with its key, in one order: a finished change's, the user's own pull request's, an agent's, unknown viewer's and someone else's", () => {
  const change = submitOf(CHANGE, undefined, 0)
  assert.deepEqual(shown(change.lines), [['Approve and merge', 'M'], ['Approve', 'A'], ['Request changes', 'R'], ['Remove', null]])
  // A finished change's Request changes is the host's verdict that takes the comments and questions back to its agent.
  assert.deepEqual(sends(change.lines), ['approve-merge', 'approve', 'request-changes', 'remove'])

  const own = submitOf(PULL, { author: 'Me', mine: true, viewer: 'me' }, 0)
  assert.deepEqual(shown(own.lines), [['Merge', 'M'], ['Approve', 'A'], ['Request changes', 'R'], ['Publish comments', 'P'], ['Remove', null]])
  assert.deepEqual(sends(own.lines), ['approve-merge', 'approve', 'request-changes', 'comment', 'remove'])
  assert.equal(doesOf(own.lines[0]!, 'pull', own.remove, 'GitHub', { ownPull: true, hasComments: false }), 'Merges it on GitHub without an approval.')
  assert.equal(doesOf(own.lines[0]!, 'pull', own.remove, 'GitHub', { ownPull: true, hasComments: true }), 'Merges it on GitHub without an approval, your comments posted first.')

  const delegated = submitOf(PULL, { author: 'helper-bot[bot]', mine: true, viewer: 'me' }, 0)
  assert.deepEqual(shown(delegated.lines), [['Approve and merge', 'M'], ['Approve', 'A'], ['Request changes', 'R'], ['Publish comments', 'P'], ['Remove', null]])
  assert.equal(doesOf(delegated.lines[0]!, 'pull', delegated.remove, 'GitHub'), 'Merges it on GitHub, your comments posted first.')

  const unknownViewer = submitOf(PULL, { author: 'me', mine: true }, 0)
  assert.deepEqual(shown(unknownViewer.lines), [['Approve and merge', 'M'], ['Approve', 'A'], ['Request changes', 'R'], ['Publish comments', 'P'], ['Remove', null]])

  const theirs = submitOf(PULL, THEIRS, 0)
  assert.deepEqual(shown(theirs.lines), [['Approve', 'A'], ['Request changes', 'R'], ['Publish comments', 'P'], ['Remove the review', null]])
  assert.equal(theirs.why, 'This pull request is by dev: merging or closing it is left to them.')
  assert.deepEqual(shown(submitOf(PULL, undefined, 0).lines), shown(theirs.lines), 'a review from before its owner was recorded reads as someone else’s')
})

test('F opens the separate force-push confirmation only when offered; repeats and modifiers never send', () => {
  const { lines } = submitOf(CHANGE, undefined, 0)
  assert.deepEqual(submitKey(press('f'), lines, null), { do: 'none' })
  assert.deepEqual(submitKey(press('f'), lines, null, true), { do: 'show-push' })
  assert.deepEqual(submitKey(press('F', { shift: true }), lines, null, true), { do: 'none' })
  assert.deepEqual(submitKey(press('f', { repeat: true }), lines, null, true), { do: 'none' })
  assert.equal(submitKey(press('f', { meta: true }), lines, null, true), null)
})

test('while questions wait, discussing them with the agent comes first', () => {
  const [first, ...rest] = submitOf(CHANGE, undefined, 2).lines
  assert.deepEqual(first, { kind: 'discuss', label: 'Discuss with the agent', keys: 'D', questions: 2 })
  assert.deepEqual(rest, submitOf(CHANGE, undefined, 0).lines)
  assert.equal(submitOf(PULL, THEIRS, 1).lines[0]!.kind, 'discuss')
})

test('the keys: S opens Submit, A and M open it on their choice, X does nothing, \\ hides the panel or brings it back, and ⇧S still goes to Make it a stack', () => {
  for (const look of ['graph', 'code'] as const) {
    const session = createSession(sample, createReviewMemory(memoryStorage()), null, { look })
    const heard: string[] = []
    const effects: KeyEffects = {
      panelKey: () => false,
      proofKey: () => {},
      codeKey: () => false,
      submit: () => void heard.push('submit'),
      verdict: (kind) => void heard.push(kind),
      toggleSteps: () => void heard.push('panel'),
      focusStack: () => void heard.push('stack'),
    }
    const key = (name: string, shift = false) => pressKey(session.getState(), { key: name, shift, alt: false }, effects)
    assert.deepEqual(['s', 'A', 'm', '\\'].map((name) => key(name)), [true, true, true, true], look)
    assert.deepEqual([key('x'), key('X')], [false, false], `${look}: X is no key of the review`)
    assert.equal(key('S', true), true)
    assert.deepEqual(heard, ['submit', 'approve', 'approve-merge', 'panel', 'stack'], look)
  }
})

test('in Submit a key shows what its choice will do, and the same key or Enter does it; Escape closes it with nothing done', async () => {
  const calls: string[] = []
  const command = (async (name: string, args: { verdict: Verdict }) => {
    calls.push(`${name} ${args.verdict}`)
    return name === 'review.preview' ? { verdict: args.verdict, lines: [`What ${args.verdict} does.`], confirm: 'c'.repeat(64) } : { message: `Done: ${args.verdict}` }
  }) as unknown as VerdictCommands
  const choices = createVerdictChoices({ id: CHANGE, head: 'a'.repeat(40), command, saveNotes: async () => {}, current: () => true })
  const { lines } = submitOf(CHANGE, undefined, 0)
  /** Submit hearing a key, and doing what it says with the review's verdict. */
  const hear = async (key: string, more: Partial<SubmitPress> = {}) => {
    const action = submitKey(press(key, more), lines, choices.armed())
    if (action?.do === 'press') await choices.press(action.verdict)
    if (action?.do === 'close') choices.cancel()
    return action
  }
  const done = () => calls.filter((call) => call.startsWith('review.verdict'))

  assert.deepEqual(await hear('a'), { do: 'press', verdict: 'approve' })
  assert.deepEqual(calls, ['review.preview approve'], 'the first press shows what it will do, and does nothing')
  assert.deepEqual(await hear('a', { repeat: true }), { do: 'none' }, 'a key held down never gives the second press')
  await hear('A')
  assert.deepEqual(done(), ['review.verdict approve'], 'the same key again does it')

  await hear('m')
  assert.deepEqual(await hear('Enter'), { do: 'press', verdict: 'approve-merge' }, 'Enter does the choice shown')
  assert.deepEqual(done(), ['review.verdict approve', 'review.verdict approve-merge'])
  assert.equal(await hear('Enter', { onButton: true }), null, 'on a choice, Enter and Space are its own click')
  assert.deepEqual(await hear('Enter'), { do: 'none' }, 'with nothing shown, Enter does nothing')

  await hear('r')
  assert.equal(choices.armed(), 'request-changes')
  assert.deepEqual(await hear('Escape'), { do: 'close' })
  assert.equal(choices.armed(), null)
  assert.equal(done().length, 2, 'Escape closed it with nothing done')
})

test("Submit keeps every other key from the review underneath: ⌘D opens the review's agent, and Up and Down walk its lines", () => {
  const { lines } = submitOf(PULL, THEIRS, 1)
  assert.deepEqual(submitKey(press('d'), lines, null), { do: 'discuss' })
  assert.deepEqual(submitKey(press('d', { meta: true }), lines, null), { do: 'discuss' })
  assert.deepEqual(submitKey(press('p'), lines, null), { do: 'press', verdict: 'comment' })
  assert.deepEqual(submitKey(press('m'), lines, null), { do: 'none' }, "someone else's pull request is not the user's to merge")
  for (const key of ['x', 's', 'j', '1', ' ']) assert.deepEqual(submitKey(press(key), lines, null), { do: 'none' }, key)
  assert.deepEqual(submitKey(press('ArrowDown'), lines, null), { do: 'walk', by: 1 })
  assert.deepEqual(submitKey(press('ArrowUp'), lines, null), { do: 'walk', by: -1 })
  // Tab moves between controls, and the window's ⌘ keys stay the window's.
  assert.equal(submitKey(press('Tab'), lines, null), null)
  assert.equal(submitKey(press('/', { meta: true }), lines, null), null)
  // With no question waiting, D is nothing in Submit; ⌘D still opens the agent.
  assert.deepEqual(submitKey(press('d'), submitOf(CHANGE, undefined, 0).lines, null), { do: 'none' })
})

function descendants(parent: any): any[] {
  return ((parent?.childNodes ?? []) as any[]).flatMap((child) => [child, ...descendants(child)])
}

test('Review actions renders Merge, matching description, accessible preview and Merging… on PRs authored by the signed-in GitHub user, and focuses Merge on handoff', async () => {
  const priorWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const priorDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const priorStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const storage = { getItem: () => null, setItem() {}, removeItem() {} }
  const documentShim = {
    documentMode: null, head: { appendChild() {} },
    createElement: () => ({ style: {}, styleSheet: {}, setAttribute() {}, removeAttribute() {} }),
    getElementById: () => null, addEventListener() {}, removeEventListener() {},
  }
  Object.defineProperty(globalThis, 'document', { configurable: true, value: documentShim })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { HTMLIFrameElement: class {}, document: documentShim, localStorage: storage } })
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  const [{ StageProvider, reviewMemory }, { registerActiveReviewSession }, { createSession: makeSession }, { dispatchVerdictFocus }, { IDLE_STATUS }, { initialHostState }, { hostStore }, { mountView, readViews }] = await Promise.all([
    import('../src/features/review/state/context.tsx'),
    import('../src/features/review/state/live-session.ts'),
    import('../src/features/review/state/session.ts'),
    import('../src/features/review/review-verdict-drive.ts'),
    import('#shared/review/status.ts'),
    import('../src/lib/host/state.ts'),
    import('../src/lib/host/client.ts'),
    import('./view-draws.ts'),
  ])
  const nativeMotion = new Proxy({}, { get: (_target, tag) => ({ children, initial: _initial, animate: _animate, transition: _transition, ...props }: any) => createElement(String(tag), props, children) })
  readViews({ 'motion/react': { motion: nativeMotion } })
  const { Submit } = await import('../src/features/review/panel/Submit.tsx')

  const head = 'a'.repeat(40)
  const review = { ...sample, id: PULL, snapshot: 'b'.repeat(64), memoryScope: 'host:/synthetic/home', change: { ...sample.change, project: 'acme/shop', item: '#482', head } } as Review
  const session = makeSession(review, reviewMemory)
  let resolveMerge!: (value: { message: string }) => void
  const mergePending = new Promise<{ message: string }>((resolve) => { resolveMerge = resolve })
  const calls: { name: string; args: unknown }[] = []
  const command = (async (name: string, args: unknown) => {
    calls.push({ name, args })
    if (name === 'review.preview') {
      return {
        verdict: 'approve-merge',
        lines: ['GitHub does not let you approve your own pull request, so this merges it without an approval.', 'Merge acme/shop#482 into main by squashing its commits into one, as you, through gh.'],
        confirm: 'c'.repeat(64),
      }
    }
    return mergePending
  }) as VerdictCommands

  const priorHost = hostStore.getState()
  let mounted: Awaited<ReturnType<typeof mountView>> | undefined
  let stopSession: (() => void) | undefined
  try {
    // Saved review from before viewer was persisted on PullOwner: live connected GitHub slice supplies viewer='me'.
    hostStore.setState({
      ...initialHostState,
      link: 'open',
      snapshotReady: true,
      home: '/synthetic/home',
      epoch: 1,
      owner: { state: 'live' } as never,
      snapshot: { connection: 'connected' },
      integrationCatalog: [{ id: 'github', name: 'GitHub', summary: '', running: true, source: 'built-in' }] as never,
      slices: { github: { connection: 'connected', login: 'me', sample: false } },
    }, true)
    const status = { ...IDLE_STATUS(PULL), state: 'ready' as const, head, owner: { author: 'Me', mine: true } }
    mounted = await mountView(() => createElement('div', { 'data-rv-root': '' }, createElement(StageProvider, {
      value: { session, source: {} as never, camera: {} as never },
      children: createElement(Submit, { review, notes: [], status, live: true, verdict: command, saveNotes: async () => {}, asked: { choice: null, key: 1 }, onClose: () => {} }),
    })), true)

    const root = mounted.container.querySelector('[data-rv-root]') as any
    const findLine = (verdict: string) => descendants(root).find((node) => node.nodeName === 'BUTTON' && node.attributes?.['data-verdict'] === verdict)
    const mergeButton = findLine('approve-merge')
    assert.ok(mergeButton, 'M row is rendered')
    assert.equal(mergeButton.attributes['aria-keyshortcuts'], 'M')
    assert.match(mergeButton.textContent, /^MMergeMerges it on GitHub without an approval\.$/)
    assert.doesNotMatch(mergeButton.textContent, /Approve and merge/)

    // Verdict focus handoff recognizes the native Merge control on own GitHub PRs without clicking or submitting.
    root.querySelectorAll = (selector: string) => selector === '[data-submit-line][data-verdict="approve-merge"]' ? [mergeButton] : []
    stopSession = registerActiveReviewSession({
      reviewId: PULL, session, place: 'own-pr-submit', shown: { mark() {} } as never, workspaceEpoch: 1,
      workspaceReady: () => true, workspaceRoot: () => root,
    })
    const focused = await dispatchVerdictFocus({ kind: 'review-detail', op: 'verdict-focus', id: PULL, repo: 'acme/shop', head, layer: '#482', verdict: 'approve-merge' }, () => true)
    assert.deepEqual(focused?.state, { status: 'human-handoff', control: 'Merge' })
    assert.equal(calls.length, 0, 'handoff focus sends no preview or verdict')

    // First click arms preview with matching accessible text ("What Merge will do" / "Merge will").
    await mounted.change(() => mergeButton.click())
    await mounted.change(() => {})
    const previewBox = descendants(root).find((node) => node.attributes?.['aria-label'] === 'What Merge will do')
    assert.ok(previewBox, 'preview aria-label matches Merge')
    assert.match(previewBox.textContent, /Merge will/)
    assert.equal(String(mergeButton.attributes['aria-pressed']), 'true')

    // Second click confirms: while merging, the M row shows "Merge" above "Merging…".
    await mounted.change(() => mergeButton.click())
    assert.match(mergeButton.textContent, /^MMergeMerging…$/)
    assert.equal(calls.some(({ args }) => (args as { verdict?: string })?.verdict === 'approve'), false, 'never attempts self-approval')
    resolveMerge({ message: 'Merged acme/shop#482 into main.' })
    await mounted.change(() => {})

    // When signed out of GitHub (unknown live viewer), own-PR self-authorship is not assumed.
    await mounted.change(() => {
      hostStore.setState({ ...hostStore.getState(), slices: { github: { connection: 'signed-out', login: null, sample: false } } }, true)
    })
    assert.match(findLine('approve-merge').textContent, /^MApprove and merge/)
  } finally {
    stopSession?.()
    await mounted?.unmount()
    hostStore.setState(priorHost, true)
    if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow); else Reflect.deleteProperty(globalThis, 'window')
    if (priorDocument) Object.defineProperty(globalThis, 'document', priorDocument); else Reflect.deleteProperty(globalThis, 'document')
    if (priorStorage) Object.defineProperty(globalThis, 'localStorage', priorStorage); else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})
