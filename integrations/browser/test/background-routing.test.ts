import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { WindowUpdates } from '@/lib/window-updates.ts'
import type { CanvasClaim, RoutineClaim, RoutineReply, RoutineResult } from '../protocol.ts'
import {
  createBackgroundBrowserDispatcher,
  type BackgroundDispatcherHostState,
} from '../window/background-dispatcher.ts'
import {
  decideCanvasRoute,
  foregroundOnlyError,
  hostPageOf,
  isVisibilityFallbackError,
  isVisibleCanvasMounted,
  packBatchResults,
  registerVisibleCanvas,
  requiresForegroundCanvas,
  resolveBackgroundCanvasUrl,
  subscribeVisibleCanvas,
} from '../window/visibility.ts'

function createDispatcherHarness(initial?: Partial<BackgroundDispatcherHostState>) {
  let hostState: BackgroundDispatcherHostState = {
    canvas: null,
    canvases: null,
    integrationCatalog: null,
    slices: {},
    ...initial,
  }
  const updates = new WindowUpdates()
  const hostListeners = new Set<() => void>()
  const windowListeners = new Set<() => void>()
  let showing: string | null = null
  let docVisible = true
  let docFocused = true

  const calls = {
    claimCanvas: [] as { id: string; owner: string }[],
    finishCanvas: [] as { id: string; owner: string; text: string; failed?: boolean }[],
    runAction: [] as { owner: string; url: string; revision: number; action: unknown }[],
    runBatch: [] as { owner: string; url: string; revision: number; actions: unknown[] }[],
    closeCanvas: [] as string[],
    claimRoutine: [] as { lease: string; id: string }[],
    finishRoutine: [] as RoutineReply[],
    runRoutine: [] as { lease: string; origins: readonly string[]; step: unknown }[],
    closeRoutine: [] as string[],
  }

  let nextCanvasClaim: (key: { id: string; owner: string }) => Promise<CanvasClaim | null> = async () => ({ do: 'read', what: 'text' })
  let nextActionResult: () => Promise<string> = async () => 'ok-from-bg'
  let nextRoutineClaim: (key: { lease: string; id: string }) => Promise<RoutineClaim | null> = async () => ({
    origins: ['https://www.rentfaster.ca'],
    step: { do: 'open', url: 'https://www.rentfaster.ca/ab/calgary/' },
  })
  let nextRoutineResult: () => Promise<RoutineResult> = async () => ({ text: 'Opened page.', handedOff: false })

  const setHostState = (patch: Partial<BackgroundDispatcherHostState>) => {
    hostState = { ...hostState, ...patch }
    for (const listener of [...hostListeners]) listener()
  }

  const emitWindowSignal = (next: { visible?: boolean; focused?: boolean; showingOwner?: string | null }) => {
    if (next.visible !== undefined) docVisible = next.visible
    if (next.focused !== undefined) docFocused = next.focused
    if (next.showingOwner !== undefined) showing = next.showingOwner
    for (const listener of [...windowListeners]) listener()
  }

  const start = (opts?: { deferGraceMs?: number; foregroundGraceMs?: number }) =>
    createBackgroundBrowserDispatcher({
      getHostState: () => hostState,
      subscribeHost: listener => {
        hostListeners.add(listener)
        return () => { hostListeners.delete(listener) }
      },
      subscribeVisibleCanvas,
      isVisibleCanvasMounted,
      showingOwner: () => showing,
      isDocumentVisible: () => docVisible,
      isDocumentFocused: () => docFocused,
      subscribeWindowSignals: listener => {
        windowListeners.add(listener)
        return () => { windowListeners.delete(listener) }
      },
      claimCanvas: async key => {
        calls.claimCanvas.push(key)
        return nextCanvasClaim(key)
      },
      finishCanvas: async key => {
        calls.finishCanvas.push(key)
      },
      runBackgroundAction: async args => {
        calls.runAction.push(args)
        return nextActionResult()
      },
      runBackgroundBatch: async args => {
        calls.runBatch.push(args)
        return args.actions.map(action => ({ do: action.do, ok: true, text: 'batch-ok' }))
      },
      closeBackgroundCanvas: async owner => {
        calls.closeCanvas.push(owner)
      },
      holdWindowUpdates: () => updates.hold(),
      claimRoutine: async key => {
        calls.claimRoutine.push(key)
        return nextRoutineClaim(key)
      },
      finishRoutine: async key => {
        calls.finishRoutine.push(key)
      },
      runRoutineStep: async args => {
        calls.runRoutine.push(args)
        return nextRoutineResult()
      },
      closeRoutine: async lease => {
        calls.closeRoutine.push(lease)
      },
      deferGraceMs: opts?.deferGraceMs ?? 25,
      foregroundGraceMs: opts?.foregroundGraceMs ?? 60,
    })

  return {
    calls,
    updates,
    setHostState,
    emitWindowSignal,
    setNextCanvasClaim: (fn: typeof nextCanvasClaim) => { nextCanvasClaim = fn },
    setNextActionResult: (fn: typeof nextActionResult) => { nextActionResult = fn },
    setNextRoutineClaim: (fn: typeof nextRoutineClaim) => { nextRoutineClaim = fn },
    setNextRoutineResult: (fn: typeof nextRoutineResult) => { nextRoutineResult = fn },
    start,
  }
}

test('decideCanvasRoute routes visible focused panes to foreground, unfocused/mounting screens to defer, and hidden/other screens to background', () => {
  assert.equal(
    decideCanvasRoute({ owner: '553437ef', mountedVisible: true, showingOwner: '553437ef', documentVisible: true, documentFocused: true }),
    'foreground',
  )
  // Unfocused window defers briefly so a live side-by-side foreground pane can win, while throttled/occluded panes fall back.
  assert.equal(
    decideCanvasRoute({ owner: '553437ef', mountedVisible: true, showingOwner: '553437ef', documentVisible: true, documentFocused: false }),
    'defer',
  )
  assert.equal(
    decideCanvasRoute({ owner: '553437ef', mountedVisible: false, showingOwner: '553437ef', documentVisible: true }),
    'defer',
  )
  assert.equal(
    decideCanvasRoute({ owner: '553437ef', mountedVisible: false, showingOwner: 'main', documentVisible: true }),
    'background',
  )
  assert.equal(
    decideCanvasRoute({ owner: '553437ef', mountedVisible: false, showingOwner: null, documentVisible: true }),
    'background',
  )
  // Minimized/hidden window always routes to background even if the pane is still mounted in React.
  assert.equal(
    decideCanvasRoute({ owner: '553437ef', mountedVisible: true, showingOwner: '553437ef', documentVisible: false, documentFocused: true }),
    'background',
  )
})

test('registerVisibleCanvas tracks exact revisions, overlapping refcounts, idempotent release, and subscribers', () => {
  const owner = 'test-refcount-owner'
  let events = 0
  const unsub = subscribeVisibleCanvas(() => { events += 1 })
  try {
    assert.equal(isVisibleCanvasMounted(owner), false)
    assert.equal(isVisibleCanvasMounted(owner, 3), false)

    const releaseA = registerVisibleCanvas(owner, 3)
    assert.equal(isVisibleCanvasMounted(owner), true)
    assert.equal(isVisibleCanvasMounted(owner, 3), true)
    assert.equal(isVisibleCanvasMounted(owner, 4), false)

    const releaseB = registerVisibleCanvas(owner, 3)
    releaseA()
    releaseA() // Idempotent release must not drop releaseB's count.
    assert.equal(isVisibleCanvasMounted(owner, 3), true)

    releaseB()
    assert.equal(isVisibleCanvasMounted(owner, 3), false)
    assert.equal(isVisibleCanvasMounted(owner), false)
    assert.equal(events, 4)
  } finally {
    unsub()
  }
})

test('hostPageOf reads main and durable open page canvases and skips drawings or closed canvases', () => {
  const host = {
    canvas: { open: true, kind: 'page' as const, url: 'https://example.org/main', title: null, revision: 3 },
    canvases: {
      '553437ef': { open: true, kind: 'page' as const, url: 'https://www.rentfaster.ca/', title: null, revision: 7 },
      drawing1: { open: true, kind: 'drawing' as const, url: 'http://127.0.0.1:4848/d', title: null, revision: 1 },
      closed1: { open: false, kind: 'page' as const, url: 'https://example.org/old', title: null, revision: 2 },
    },
  }
  assert.deepEqual(hostPageOf(host, 'main'), { url: 'https://example.org/main', revision: 3 })
  assert.deepEqual(hostPageOf(host, '553437ef'), { url: 'https://www.rentfaster.ca/', revision: 7 })
  assert.equal(hostPageOf(host, 'drawing1'), null)
  assert.equal(hostPageOf(host, 'closed1'), null)
  assert.equal(hostPageOf(host, 'unknown'), null)
})

test('resolveBackgroundCanvasUrl survives 60 ms host debounce via request.url while rejecting newer or closed revisions', () => {
  const staleHost = {
    canvas: null,
    canvases: {
      '14117390': { open: true, kind: 'page' as const, url: 'https://www.rentfaster.ca/old', title: null, revision: 3 },
    },
  }
  assert.equal(
    resolveBackgroundCanvasUrl(staleHost, { owner: '14117390', revision: 4, url: 'https://www.rentfaster.ca/new' }),
    'https://www.rentfaster.ca/new',
  )
  // Older host without request.url falls back to exact hostPageOf match.
  assert.equal(resolveBackgroundCanvasUrl(staleHost, { owner: '14117390', revision: 4 }), null)
  assert.equal(resolveBackgroundCanvasUrl(staleHost, { owner: '14117390', revision: 3 }), 'https://www.rentfaster.ca/old')

  // Superseded by a newer revision in host -> rejected even when request.url is present.
  const newerHost = {
    canvas: null,
    canvases: {
      '14117390': { open: true, kind: 'page' as const, url: 'https://www.rentfaster.ca/v5', title: null, revision: 5 },
    },
  }
  assert.equal(
    resolveBackgroundCanvasUrl(newerHost, { owner: '14117390', revision: 4, url: 'https://www.rentfaster.ca/v4' }),
    null,
  )

  // Explicitly closed at same or newer revision -> rejected.
  const closedHost = {
    canvas: null,
    canvases: {
      '14117390': { open: false, kind: 'page' as const, url: null, title: null, revision: 4 },
    },
  }
  assert.equal(
    resolveBackgroundCanvasUrl(closedHost, { owner: '14117390', revision: 4, url: 'https://www.rentfaster.ca/v4' }),
    null,
  )
})

test('foreground-only action detection and visibility fallback error classification stay narrow', () => {
  assert.equal(requiresForegroundCanvas({ do: 'signin' }), true)
  assert.equal(requiresForegroundCanvas([{ do: 'read' }, { do: 'upload', on: 'e1' }]), true)
  assert.equal(requiresForegroundCanvas({ do: 'upload', on: 'e1', files: ['/tmp/a.pdf'] }), false)
  assert.equal(requiresForegroundCanvas({ do: 'drop', on: 'e2', files: ['/tmp/a.png'] }), false)
  assert.equal(requiresForegroundCanvas({ do: 'paste', text: 'hello' }), false)
  assert.equal(requiresForegroundCanvas({ do: 'dialog', action: 'accept' }), false)
  assert.equal(requiresForegroundCanvas({ do: 'downloads', wait: true }), false)
  assert.equal(requiresForegroundCanvas({ do: 'pdf' }), false)
  assert.equal(requiresForegroundCanvas({ do: 'zoom', action: 'in' }), false)
  assert.equal(requiresForegroundCanvas({ do: 'find', text: 'needle' }), false)
  assert.equal(requiresForegroundCanvas({ do: 'pages', action: 'list' }), false)
  assert.equal(requiresForegroundCanvas({ do: 'read', what: 'text' }), false)
  assert.equal(requiresForegroundCanvas([{ do: 'click', x: 10, y: 20 }, { do: 'screenshot' }]), false)
  assert.match(foregroundOnlyError({ do: 'signin' }), /1Password sign-in/)
  assert.match(foregroundOnlyError({ do: 'upload', on: 'e1' }), /File upload/)

  assert.equal(isVisibilityFallbackError('That canvas is no longer visible.'), true)
  assert.equal(isVisibilityFallbackError(Error('The visible canvas changed.')), true)
  assert.equal(isVisibilityFallbackError('No visible control matches "Search".'), false)
  assert.equal(isVisibilityFallbackError('The page is still loading.'), false)
})

test('packBatchResults keeps oversized batch results valid JSON under 31 KB', () => {
  const huge = Array.from({ length: 10 }, (_, i) => ({ do: 'read', ok: true, text: `item-${i}-${'x'.repeat(5000)}` }))
  const packed = packBatchResults(huge)
  assert.ok(packed.length <= 31_000, `packed length ${packed.length} exceeded 31000`)
  const parsed = JSON.parse(packed) as { do: string; ok: boolean; text: string }[]
  assert.ok(Array.isArray(parsed) && parsed.length > 0)
})

test('dispatcher claims hidden-window canvas requests immediately from hostStore with zero React render', async t => {
  const h = createDispatcherHarness()
  h.emitWindowSignal({ visible: false, focused: false, showingOwner: '14117390' })
  const releaseFg = registerVisibleCanvas('14117390', 4)
  t.after(releaseFg)

  const dispatcher = h.start({ deferGraceMs: 500, foregroundGraceMs: 500 })
  t.after(() => dispatcher.stop())

  // Host canvases has not caught up to rev 4 yet (60 ms fs.watch debounce), while request carries authoritative url.
  h.setHostState({
    canvases: { '14117390': { open: true, kind: 'page', url: 'https://www.rentfaster.ca/old', title: null, revision: 3 } },
    slices: {
      browser: {
        navigation: [{ id: 'req-hidden', owner: '14117390', revision: 4, url: 'https://www.rentfaster.ca/listing/123' }],
      },
    },
  })

  await delay(10)
  assert.deepEqual(h.calls.claimCanvas, [{ id: 'req-hidden', owner: '14117390' }])
  assert.equal(h.calls.runAction.length, 1)
  assert.equal(h.calls.runAction[0]!.url, 'https://www.rentfaster.ca/listing/123')
  assert.equal(h.calls.runAction[0]!.revision, 4)
  assert.deepEqual(h.calls.finishCanvas, [{ id: 'req-hidden', owner: '14117390', text: 'ok-from-bg' }])
  // Must NOT prematurely close the background window before host.canvases catches up.
  assert.deepEqual(h.calls.closeCanvas, [])
})

test('dispatcher rescues unfocused or foreground-stalled panes via grace timers and skips execution when foreground already claimed', async t => {
  const h = createDispatcherHarness({
    canvases: { 'owner-a': { open: true, kind: 'page', url: 'https://example.org/a', title: null, revision: 2 } },
  })
  const releaseFg = registerVisibleCanvas('owner-a', 2)
  t.after(releaseFg)

  // Case 1: Window visible + focused, foreground pane stalls -> safety-net timer rescues it.
  h.emitWindowSignal({ visible: true, focused: true, showingOwner: 'owner-a' })
  const dispatcher = h.start({ deferGraceMs: 20, foregroundGraceMs: 45 })
  t.after(() => dispatcher.stop())

  h.setHostState({
    slices: {
      browser: {
        navigation: [{ id: 'req-stall', owner: 'owner-a', revision: 2, url: 'https://example.org/a' }],
      },
    },
  })
  assert.equal(h.calls.claimCanvas.length, 0, 'does not steal immediately from a focused foreground pane')
  await delay(65)
  assert.deepEqual(h.calls.claimCanvas, [{ id: 'req-stall', owner: 'owner-a' }])
  assert.equal(h.calls.runAction.length, 1)

  // Case 2: Foreground already claimed the request (host returns null) -> background never double-executes.
  h.setNextCanvasClaim(async () => null)
  h.setHostState({
    slices: {
      browser: {
        navigation: [{ id: 'req-fg-won', owner: 'owner-a', revision: 2, url: 'https://example.org/a' }],
      },
    },
  })
  await delay(65)
  assert.equal(h.calls.claimCanvas.at(-1)?.id, 'req-fg-won')
  assert.equal(h.calls.runAction.length, 1, 'atomic null claim prevents double execution')
  assert.equal(h.calls.finishCanvas.length, 1)
})

test('dispatcher promotes a deferred request to immediate background execution when the window hides', async t => {
  const h = createDispatcherHarness({
    canvases: { 'owner-b': { open: true, kind: 'page', url: 'https://example.org/b', title: null, revision: 1 } },
  })
  h.emitWindowSignal({ visible: true, focused: true, showingOwner: 'owner-b' })
  const dispatcher = h.start({ deferGraceMs: 2_000, foregroundGraceMs: 2_000 })
  t.after(() => dispatcher.stop())

  h.setHostState({
    slices: {
      browser: {
        navigation: [{ id: 'req-promote', owner: 'owner-b', revision: 1, url: 'https://example.org/b' }],
      },
    },
  })
  assert.equal(h.calls.claimCanvas.length, 0)

  // Window hides while waiting on defer timer -> claims immediately without waiting 2s.
  h.emitWindowSignal({ visible: false })
  await delay(10)
  assert.deepEqual(h.calls.claimCanvas, [{ id: 'req-promote', owner: 'owner-b' }])
  assert.equal(h.calls.runAction.length, 1)
})

test('dispatcher refuses foreground-only actions in background and closes background windows only after host closes the page', async t => {
  const h = createDispatcherHarness()
  h.emitWindowSignal({ visible: false })
  const dispatcher = h.start()
  t.after(() => dispatcher.stop())

  // Foreground-only signin fails fast without touching Rust background webview.
  h.setNextCanvasClaim(async () => ({ do: 'signin' }))
  h.setHostState({
    slices: {
      browser: {
        navigation: [{ id: 'req-signin', owner: 'owner-c', revision: 1, url: 'https://example.org/login' }],
      },
    },
  })
  await delay(10)
  assert.equal(h.calls.runAction.length, 0)
  assert.equal(h.calls.finishCanvas[0]?.failed, true)
  assert.match(h.calls.finishCanvas[0]?.text ?? '', /1Password sign-in requires the visible canvas/)

  // Regular background action opens owner-c during debounce, host later sees it, then closes it.
  h.setNextCanvasClaim(async () => ({ do: 'read', what: 'text' }))
  h.setHostState({
    slices: {
      browser: {
        navigation: [{ id: 'req-read', owner: 'owner-c', revision: 1, url: 'https://example.org/page' }],
      },
    },
  })
  await delay(10)
  assert.equal(h.calls.runAction.length, 1)
  assert.deepEqual(h.calls.closeCanvas, [], 'stays open before host.canvases catches up')

  // Host catches up with open rev 1, then closes canvas.
  h.setHostState({
    canvases: { 'owner-c': { open: true, kind: 'page', url: 'https://example.org/page', title: null, revision: 1 } },
    slices: { browser: { navigation: [] } },
  })
  assert.deepEqual(h.calls.closeCanvas, [])

  h.setHostState({
    canvases: { 'owner-c': { open: false, kind: 'page', url: null, title: null, revision: 2 } },
    slices: { browser: { navigation: [] } },
  })
  assert.deepEqual(h.calls.closeCanvas, ['owner-c'])
})

test('a restart closes a hidden page whose open snapshot never arrived, but not a newer visit', async t => {
  const h = createDispatcherHarness()
  const owner = 'session-cut-off'
  const action = Promise.withResolvers<string>()
  const started = Promise.withResolvers<void>()
  h.setNextActionResult(() => { started.resolve(); return action.promise })
  const dispatcher = h.start()
  t.after(() => dispatcher.stop())
  h.setHostState({ slices: { browser: { navigation: [{ id: 'read', owner, revision: 4, url: 'https://example.org/' }] } } })
  await started.promise
  const closed = (revision: number) => ({ [owner]: { open: false, url: null, title: null, revision } })
  h.setHostState({ slices: {}, canvases: closed(3) })
  action.resolve('read')
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.deepEqual(h.calls.closeCanvas, [])
  h.setHostState({ canvases: closed(4) })
  h.setHostState({ canvases: closed(4) })
  assert.deepEqual(h.calls.closeCanvas, [owner])
})

test('a queued window reload cannot destroy the isolated page between a read and the next click', async t => {
  const h = createDispatcherHarness()
  const dispatcher = h.start()
  t.after(() => dispatcher.stop())
  const lease = 'page'
  const read = { lease, id: 'read' }
  const click = { lease, id: 'click' }
  const events: string[] = []
  h.setNextRoutineClaim(async ({ id }) => ({
    origins: ['https://example.org'], step: id === read.id ? { do: 'read' } : { do: 'click', on: 'e7' },
  }))
  h.setNextRoutineResult(async () => {
    events.push('step')
    return { text: 'ok', handedOff: false }
  })
  h.setHostState({ slices: { browser: { routine: [read] } } })
  await new Promise(resolve => setImmediate(resolve))
  h.setHostState({ slices: { browser: { routine: [{ lease }] } } })
  h.updates.request('reload', () => events.push('reload'))
  await Promise.resolve()
  h.setHostState({ slices: { browser: { routine: [click] } } })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(events, ['step', 'step'])
  assert.deepEqual(h.calls.claimRoutine, [read, click])
  assert.deepEqual(h.calls.runRoutine.map(call => call.step), [{ do: 'read' }, { do: 'click', on: 'e7' }])
  h.setHostState({ slices: {} })
  await Promise.resolve()
  assert.deepEqual(h.calls.closeRoutine, [lease])
  assert.deepEqual(events, ['step', 'step', 'reload'])
})

test('an idle lease can intercept a scheduled update and stays protected through reconnect and partial retirement', async t => {
  const h = createDispatcherHarness()
  const dispatcher = h.start()
  t.after(() => dispatcher.stop())
  let applied = 0
  h.updates.request('reload', () => ++applied)
  h.setHostState({ slices: { browser: { routine: [{ lease: 'a' }, { lease: 'b' }] } } })
  await Promise.resolve()
  h.setHostState({ link: 'lost', slices: {} })
  h.setHostState({ link: 'open', snapshotReady: false })
  await Promise.resolve()
  assert.equal(applied, 0)
  h.setHostState({ snapshotReady: true, slices: { browser: { routine: [{ lease: 'b' }] } } })
  await Promise.resolve()
  assert.equal(applied, 0)
  assert.deepEqual(h.calls.closeRoutine, ['a'])
  dispatcher.stop()
  await Promise.resolve()
  assert.equal(applied, 1)
})

test('once a window update starts the departing dispatcher leaves new requests unclaimed', async t => {
  const h = createDispatcherHarness()
  const dispatcher = h.start()
  t.after(() => dispatcher.stop())
  h.updates.request('reload', () => {})
  await Promise.resolve()
  h.setHostState({ slices: { browser: { routine: [{ lease: 'lease', id: 'pending' }] } } })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(h.calls.claimRoutine, [])
  assert.deepEqual(h.calls.runRoutine, [])
})

test('an expired claim arriving after disconnect or lease revocation never touches the native window', async t => {
  const h = createDispatcherHarness()
  const claim = Promise.withResolvers<RoutineClaim>()
  h.setNextRoutineClaim(() => claim.promise)
  const dispatcher = h.start()
  t.after(() => dispatcher.stop())
  h.setHostState({ slices: { browser: { routine: [{ lease: 'lease', id: 'retired' }] } } })
  h.setHostState({ slices: { browser: { routine: [] } } })
  claim.resolve({ origins: ['https://example.org'], step: { do: 'click', on: 'e1' } })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(h.calls.runRoutine, [])
  assert.deepEqual(h.calls.finishRoutine, [])
})

test('a lost claim reply does not strand a fresh id or later run the retired action', async t => {
  const h = createDispatcherHarness()
  const old = Promise.withResolvers<RoutineClaim>()
  h.setNextRoutineClaim(() => old.promise)
  const dispatcher = h.start()
  t.after(() => dispatcher.stop())
  const issue = (id: string) => h.setHostState({ slices: { browser: { routine: [{ lease: 'lease', id }] } } })
  issue('old')
  const claim = { origins: ['https://example.org'], step: { do: 'read' as const } }
  h.setNextRoutineClaim(async () => claim)
  issue('current')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(h.calls.finishRoutine.map(r => r.id), ['current'])
  old.resolve(claim)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.calls.runRoutine.length, 1)
})

test('a lost connection during native work delivers only the original receipt on reconnect before another claim', async t => {
  const h = createDispatcherHarness()
  const native = Promise.withResolvers<RoutineResult>()
  h.setNextRoutineResult(() => native.promise)
  const dispatcher = h.start()
  t.after(() => dispatcher.stop())
  const key = { lease: 'lease', id: 'issued' }
  h.setHostState({ slices: { browser: { routine: [key] } } })
  await new Promise(resolve => setImmediate(resolve))
  h.setHostState({ link: 'lost' })
  const result = { text: 'Verify you are human', handedOff: false }
  native.resolve(result)
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(h.calls.finishRoutine, [])
  h.setHostState({ link: 'open', snapshotReady: false })
  h.setHostState({ snapshotReady: true, slices: { browser: { routine: [{ lease: key.lease }] } } })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(h.calls.finishRoutine, [{ ...key, ...result }])
  assert.equal(h.calls.runRoutine.length, 1)
})

test('unrelated snapshot changes do not claim or execute a completed write again', async t => {
  const h = createDispatcherHarness()
  const dispatcher = h.start()
  t.after(() => dispatcher.stop())
  h.setNextRoutineClaim(async () => ({ origins: ['https://example.org'], step: { do: 'click', on: 'e7' } }))
  const key = { lease: 'lease', id: 'write' }
  for (let i = 0; i < 4; i++) {
    h.setHostState({ slices: { browser: { routine: [key] } } })
    await new Promise(resolve => setImmediate(resolve))
  }
  assert.deepEqual(h.calls.claimRoutine, [key])
  assert.equal(h.calls.runRoutine.length, 1)
  assert.equal(h.calls.finishRoutine.length, 1)
})

test('a new id cannot overlap a native step on the same lease, and expires before a newer id runs', async t => {
  const h = createDispatcherHarness()
  const native = Promise.withResolvers<RoutineResult>()
  const issue = (id: string) => h.setHostState({ slices: { browser: { routine: [{ lease: 'lease', id }] } } })
  h.setNextRoutineResult(() => native.promise)
  const dispatcher = h.start()
  t.after(() => dispatcher.stop())
  issue('first')
  await new Promise(resolve => setImmediate(resolve))
  issue('expired')
  issue('current')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(h.calls.runRoutine.length, 1)
  h.setNextRoutineClaim(async () => ({ origins: ['https://example.org'], step: { do: 'read' } }))
  h.setNextRoutineResult(async () => ({ text: 'current', handedOff: false }))
  native.resolve({ text: 'late', handedOff: false })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(h.calls.claimRoutine.map(call => call.id), ['first', 'current'])
  assert.deepEqual(h.calls.finishRoutine.map(call => [call.id, call.text]), [['first', 'late'], ['current', 'current']])
  assert.equal(h.calls.runRoutine.length, 2)
})

test('the dispatcher only forwards a typed pre-input receipt on a routine click', async t => {
  const h = createDispatcherHarness()
  const dispatcher = h.start()
  t.after(() => dispatcher.stop())
  const text = 'The canvas page changed. Read it again.'
  const receipt = { routineClick: 'stale', text }
  for (const [id, error, expected] of [
    ['confirmed', receipt, true], ['exception', text, false], ['wrong-verb', receipt, false],
  ] as const) {
    const step = id === 'wrong-verb' ? { do: 'read' as const } : { do: 'click' as const, on: 'e1' }
    h.setNextRoutineClaim(async () => ({ origins: ['https://example.org'], step }))
    h.setNextRoutineResult(async () => { throw error })
    const key = { lease: 'lease', id }
    h.setHostState({ slices: { browser: { routine: [key] } } })
    await new Promise(resolve => setImmediate(resolve))
    const reply = h.calls.finishRoutine.at(-1)
    assert.equal(reply?.failed, true)
    assert.equal(reply?.staleClick, expected ? true : undefined)
    assert.equal(reply?.id, id)
  }
})

test('the dispatcher forwards native timeout tags but never derives them from arbitrary errors', async t => {
  const h = createDispatcherHarness()
  h.setNextRoutineClaim(async () => ({ origins: ['https://example.org'], step: { do: 'read' } }))
  const dispatcher = h.start()
  t.after(() => dispatcher.stop())
  const text = 'The page is still loading.'
  for (const error of [{ routineTimeout: 'load', text }, text]) {
    h.setNextRoutineResult(async () => { throw error })
    const key = { lease: 'lease', id: typeof error }
    h.setHostState({ slices: { browser: { routine: [key] } } })
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(h.calls.finishRoutine.at(-1), { ...key, failed: true, handedOff: false, text,
      ...(typeof error === 'object' && { timeout: 'load' }) })
  }
})

test('dispatcher runs isolated routine browser steps directly from hostStore and respects paused catalog + handoff retirement', async t => {
  const h = createDispatcherHarness({
    integrationCatalog: [{ id: 'browser', name: 'Browser', line: 'Native Canvas and routine browser', running: false }],
  })
  h.emitWindowSignal({ visible: false })
  const dispatcher = h.start()
  t.after(() => dispatcher.stop())

  // While browser integration is paused in catalog, nothing dispatches.
  h.setHostState({
    slices: { browser: { routine: [{ lease: 'lease-1', id: 'step-1' }] } },
  })
  await delay(10)
  assert.equal(h.calls.claimRoutine.length, 0)

  // Resume browser integration -> routine step executes immediately even while window is hidden.
  h.setHostState({
    integrationCatalog: [{ id: 'browser', name: 'Browser', line: 'Native Canvas and routine browser', running: true }],
  })
  await delay(10)
  assert.deepEqual(h.calls.claimRoutine, [{ lease: 'lease-1', id: 'step-1' }])
  assert.equal(h.calls.runRoutine.length, 1)
  assert.deepEqual(h.calls.finishRoutine, [{ lease: 'lease-1', id: 'step-1', text: 'Opened page.', handedOff: false }])

  // Removing an active non-handed-off lease closes its ephemeral routine window.
  h.setHostState({ slices: { browser: { routine: [] } } })
  assert.deepEqual(h.calls.closeRoutine, ['lease-1'])

  // A handed-off lease must NOT be destroyed when removed from slices.browser.routine.
  h.setNextRoutineClaim(async () => ({ origins: ['https://www.rentfaster.ca'], step: { do: 'handoff' } }))
  h.setNextRoutineResult(async () => ({ text: 'Handed off.', handedOff: true }))
  h.setHostState({ slices: { browser: { routine: [{ lease: 'lease-2', id: 'step-2' }] } } })
  await delay(10)
  h.setHostState({ slices: { browser: { routine: [] } } })
  assert.deepEqual(h.calls.closeRoutine, ['lease-1'])
})
