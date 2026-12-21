import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement, useState } from 'react'
import { test } from 'node:test'
import { parseUiDrive } from '../../packages/hobkin/src/cli/ui-drive.mjs'
import type { Review } from '#shared/review/types.ts'
import type { VerdictCommands } from '../src/features/review/verdict.ts'

const ID = 'pr:fixture/suggestion/93'
const REPO = 'fixture/suggestion'
const HEAD = 'a'.repeat(40)
const LAYER = '#93'
const HOME = '/synthetic/hobkin-home'
const FIRST = 'This is the first note.'
const SECOND = 'This is the second note.'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review

/** A small traversal over the test renderer's DOM nodes. */
function descendants(parent: any): any[] {
  return (parent.childNodes as any[]).flatMap((child) => [child, ...descendants(child)])
}

test('public suggestion route lists exact notes and focuses only the matching native preview control; it never clicks or submits and refuses a replaced preview', async () => {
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
  const [{ createUiDrive }, { useView }, { StageProvider, reviewMemory }, { registerActiveReviewSession, mountedReviewWorkspace }, { createSession }, { dispatchReviewDetail }, { initialHostState }, { hostStore }, { mountView, readViews }] = await Promise.all([
    import('../src/app/ui-drive.ts'), import('../src/app/view-store.ts'), import('../src/features/review/state/context.tsx'),
    import('../src/features/review/state/live-session.ts'), import('../src/features/review/state/session.ts'),
    import('../src/features/review/review-detail-drive.ts'), import('../src/lib/host/state.ts'),
    import('../src/lib/host/client.ts'), import('./view-draws.ts'),
  ])
  useView.persist.setOptions({ storage: { getItem: () => null, setItem() {}, removeItem() {} } as never })
  const priorView = useView.getState()
  const nativeMotion = new Proxy({}, { get: (_target, tag) => ({ children, initial: _initial, animate: _animate, transition: _transition, ...props }: any) => createElement(String(tag), props, children) })
  readViews({ 'motion/react': { motion: nativeMotion } })
  const { Submit } = await import('../src/features/review/panel/Submit.tsx')
  const review = {
    ...sample,
    id: ID,
    snapshot: 'b'.repeat(64),
    memoryScope: `host:${HOME}`,
    change: { ...sample.change, project: REPO, item: LAYER, head: HEAD },
  } as Review
  const first = reviewMemory.getState().addNote(review, { step: review.story[0]!.id, target: { kind: 'step' }, intent: 'comment', text: FIRST })!
  const second = reviewMemory.getState().addNote(review, { step: review.story[0]!.id, target: { kind: 'step' }, intent: 'comment', text: SECOND })!
  const session = createSession(review, reviewMemory)
  let replaceChoice: ((choice: 'comment' | 'approve') => void) | undefined
  function NativePreview() {
    const [choice, setChoice] = useState<'comment' | 'approve'>('comment')
    replaceChoice = setChoice
    const stage = { session, source: {} as never, camera: {} as never }
    const notes = reviewMemory.getState().notesOf(review)
    return createElement('div', { 'data-rv-root': '' }, createElement(StageProvider, { value: stage, children: createElement(Submit, {
      review, notes, live: true, verdict: command, saveNotes: async () => { calls.push({ name: 'saveNotes', args: null }) },
      asked: { choice, key: choice === 'comment' ? 1 : 2 }, onClose: () => {},
    }) }))
  }
  const calls: { name: string; args: unknown }[] = []
  let previewCount = 0
  let firstPreview!: () => void
  let replacementPreview!: () => void
  const firstReady = new Promise<void>((resolve) => { firstPreview = resolve })
  const replacementReady = new Promise<void>((resolve) => { replacementPreview = resolve })
  const command = (async (name: string, args: unknown) => {
    calls.push({ name, args })
    if (name !== 'review.preview') return { message: 'unexpected' }
    const version = ++previewCount
    if (version === 1) firstPreview()
    if (version === 2) replacementPreview()
    return {
      verdict: (args as { verdict: string }).verdict,
      lines: ['Synthetic preview only.'],
      confirm: String(version).repeat(64),
      suggested: [
        { original: FIRST, suggestion: 'This is the corrected first note.' },
        { original: SECOND, suggestion: 'This is the corrected second note.' },
      ],
    }
  }) as VerdictCommands

  const priorHost = hostStore.getState()
  let mounted: Awaited<ReturnType<typeof mountView>> | undefined
  let stopSession: (() => void) | undefined
  let drive: ReturnType<typeof createUiDrive> | undefined
  try {
    hostStore.setState({
      ...initialHostState, link: 'open', snapshotReady: true, home: HOME, epoch: 93,
      owner: { state: 'live' } as never, snapshot: { connection: 'connected' },
    }, true)
    useView.setState({ screen: 'review', openReview: ID } as never)
    mounted = await mountView(() => createElement(NativePreview), true)
    await firstReady
    await mounted.change(() => {})

    const root = mounted.container.querySelector('[data-rv-root]') as any
    assert.ok(root, 'the real review panel is mounted')
    const nodes = descendants(root)
    const dialog = nodes.find((node) => node.attributes?.['data-ui-drive-overlay'] === 'review-verdict')
    assert.ok(dialog, 'the native verdict preview dialog is visible')
    const buttons = () => descendants(dialog).filter((node) => node.nodeName === 'BUTTON' && Object.hasOwn(node.attributes ?? {}, 'data-rv-suggestion'))
    const suggestionButtons = buttons()
    assert.equal(suggestionButtons.length, 2)
    assert.deepEqual(suggestionButtons.map((button) => button.textContent.trim()), ['Use it', 'Use it'], 'same-label controls are present in the actual preview')
    let suggestionClicks = 0
    for (const button of suggestionButtons) {
      const click = button.click.bind(button)
      button.click = () => { suggestionClicks++; click() }
    }

    const page = mounted.container.ownerDocument as any
    page.querySelectorAll = (selector: string) => selector.includes('[role="dialog"]') ? [dialog] : []
    dialog.querySelectorAll = (selector: string) => selector === 'button[data-rv-suggestion]' ? buttons() : []
    stopSession = registerActiveReviewSession({
      reviewId: ID, session, place: 'suggestion-test', shown: { mark() {} } as never, workspaceEpoch: 93,
      workspaceReady: () => true, workspaceRoot: () => root,
    })
    const entry = mountedReviewWorkspace()!
    const identity = JSON.stringify([ID, HEAD, LAYER, review.snapshot])
    const observation = () => ({
      screen: 'review', routeKey: 'review', owner: root, visible: true, overlay: 'dialog', overlayStack: ['review-verdict'],
      focus: null, selection: ID, controls: [], reviewSeat: entry, reviewIdentity: identity,
      reviewPanel: { kind: 'review-verdict', node: dialog, text: 'Review actions' },
    }) as unknown as import('../src/app/ui-drive.ts').UiDriveObservation
    drive = createUiDrive({
      observe: observation, currentScreen: () => 'review', currentRoute: () => 'review', subscribeView: () => () => {},
      navigate: () => assert.fail('suggestion routing must not navigate'), wait: async () => {},
      reviewDetail: (action, mayAct) => dispatchReviewDetail(action, mayAct),
    })

    const exact = [ID, '--repo', REPO, '--head', HEAD, '--layer', LAYER]
    const parsedList = parseUiDrive('reviews', ['suggestion', 'list', ...exact, '--json'])
    assert.ok('action' in parsedList)
    assert.deepEqual(parsedList.action, { kind: 'review-detail', op: 'suggestion-list', id: ID, repo: REPO, head: HEAD, layer: LAYER })
    const active = mountedReviewWorkspace()!
    const activeHost = hostStore.getState()
    assert.deepEqual([active.reviewId, active.session.getState().review.id, active.session.getState().review.change.head, active.session.getState().review.change.item, active.session.getState().review.change.project, (active.session.getState().review as Review & { memoryScope?: string }).memoryScope], [ID, ID, HEAD, LAYER, REPO, `host:${HOME}`])
    assert.deepEqual([active.workspaceEpoch, active.workspaceReady?.(), active.workspaceRoot?.() === root, root.isConnected], [93, true, true, true])
    assert.deepEqual([activeHost.home, activeHost.epoch, activeHost.snapshotReady, activeHost.snapshot.connection, useView.getState().screen, useView.getState().openReview], [HOME, 93, true, 'connected', 'review', ID])
    assert.deepEqual([session.getState().editor, reviewMemory.getState().of(review).draft, root.contains(dialog), dialog.matches('[data-ui-drive-overlay="review-verdict"]'), dialog.isConnected, suggestionButtons.every(button => button.isConnected && button.getClientRects().length > 0), page.querySelectorAll('[role="dialog"],dialog[open]').length], [null, null, true, true, true, true, 1])
    const listed = await drive.run(parsedList.action)
    assert.ok(listed.ok, JSON.stringify(listed))
    const receipt = listed.view.reviewDetail as { action: unknown; state: { status: string; suggestions: { ref: string; note: string }[] } }
    assert.deepEqual(receipt.state.suggestions.map((suggestion) => suggestion.note), [first.id, second.id], 'refs distinguish same-label native buttons by exact note ID')
    assert.equal(new Set(receipt.state.suggestions.map((suggestion) => suggestion.ref)).size, 2)
    const selected = receipt.state.suggestions.find((suggestion) => suggestion.note === second.id)!
    const selectedButton = suggestionButtons.find((button) => button.parentNode.textContent.includes(SECOND))
    assert.ok(selectedButton)
    assert.notEqual(selectedButton, suggestionButtons.find((button) => button.parentNode.textContent.includes(FIRST)))

    const parsedFocus = parseUiDrive('reviews', ['suggestion', 'focus', ...exact, '--ref', selected.ref, '--json'])
    assert.ok('action' in parsedFocus)
    const focused = await drive.run(parsedFocus.action)
    assert.equal(focused.ok, true)
    assert.equal(page.activeElement, selectedButton, 'the chosen note’s native Use it button, and no same-label sibling, receives focus')
    assert.equal(suggestionClicks, 0, 'the focus route never clicks the actual Use it control')
    assert.deepEqual(reviewMemory.getState().notesOf(review).map((note) => note.text), [FIRST, SECOND])
    assert.equal(calls.some(({ name }) => name === 'review.verdict' || name === 'review.notes'), false)

    // Change the preview through the real component, retaining old listed refs; they must not follow its replacement.
    await mounted.change(() => replaceChoice!('approve'))
    await replacementReady
    await mounted.change(() => {})
    assert.equal(previewCount, 2)
    const oldRef = receipt.state.suggestions.find((suggestion) => suggestion.note === first.id)!.ref
    const oldAction = parseUiDrive('reviews', ['suggestion', 'focus', ...exact, '--ref', oldRef, '--json'])
    assert.ok('action' in oldAction)
    const before = page.activeElement
    const stale = await drive.run(oldAction.action)
    assert.equal(stale.ok, false, 'a reference from the replaced native preview is refused')
    assert.equal(page.activeElement, before)
    assert.equal(calls.filter(({ name }) => name === 'review.verdict').length, 0, 'neither preview nor focus submitted a verdict')
    assert.equal(calls.filter(({ name }) => name === 'review.notes').length, 0, 'nothing was sent as a note')
    assert.deepEqual(reviewMemory.getState().notesOf(review).map((note) => note.text), [FIRST, SECOND], 'the route focuses but does not click or edit a suggestion')
  } finally {
    drive?.dispose()
    stopSession?.()
    await mounted?.unmount()
    hostStore.setState(priorHost, true)
    useView.setState(priorView, true)
    if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow); else Reflect.deleteProperty(globalThis, 'window')
    if (priorDocument) Object.defineProperty(globalThis, 'document', priorDocument); else Reflect.deleteProperty(globalThis, 'document')
    if (priorStorage) Object.defineProperty(globalThis, 'localStorage', priorStorage); else Reflect.deleteProperty(globalThis, 'localStorage')
  }
})
