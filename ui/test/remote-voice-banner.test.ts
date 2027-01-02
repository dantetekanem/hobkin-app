import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { mountView, readViews } from './view-draws.ts'

let hostState: { home: string | null; epoch: number; link: string; remoteVoice: boolean } = {
  home: '/tmp/home',
  epoch: 1,
  link: 'open',
  remoteVoice: false,
}
const hostListeners = new Set<(state: typeof hostState, prev: typeof hostState) => void>()
const setHostState = (patch: Partial<typeof hostState>) => {
  const prev = hostState
  hostState = { ...hostState, ...patch }
  for (const listener of hostListeners) listener(hostState, prev)
}

const address = { url: 'ws://127.0.0.1:43210/', token: 'secret-token' }

readViews({
  'features/voice/store.ts': {
    useVoice: { getState: () => ({ start: async () => {} }) },
    voiceWindowCredential: () => 'win-1',
  },
  'components/ui/button.tsx': {
    Button: () => null,
  },
  'lib/host/client.ts': {
    getLiveHostAddress: () => (hostState.link === 'open' ? address : null),
    confirmedHomeForAddress: () => hostState.home,
    hostStore: {
      getState: () => hostState,
      subscribe: (listener: (state: typeof hostState, prev: typeof hostState) => void) => {
        hostListeners.add(listener)
        return () => hostListeners.delete(listener)
      },
    },
  },
})

const { RemoteVoiceBanner, refreshRemoteState } = await import('../src/features/voice/RemoteVoiceBanner.tsx')

const flush = () => new Promise((resolve) => setTimeout(resolve, 25))

test('RemoteVoiceBanner skips /remote-voice/owner entirely when the host hello does not advertise remoteVoice', async () => {
  let fetches = 0
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    fetches += 1
    return new Response('', { status: 503 })
  }) as typeof fetch

  try {
    setHostState({ remoteVoice: false, epoch: 1 })
    const view = await mountView(() => createElement(RemoteVoiceBanner))
    await flush()
    assert.equal(fetches, 0, 'no doomed 503 fetch when host is not eligible for remote voice')
    await view.unmount()
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('RemoteVoiceBanner stops polling after repeated 503 responses instead of spamming every 10s', async () => {
  let fetches = 0
  const scheduled: number[] = []
  const callbacks: (() => void)[] = []
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout

  globalThis.fetch = (async () => {
    fetches += 1
    return new Response('', { status: 503 })
  }) as typeof fetch

  let fakeId = 1
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    if (ms === 1500 || ms === 10_000) {
      scheduled.push(ms)
      callbacks.push(fn)
      return fakeId++ as unknown as ReturnType<typeof setTimeout>
    }
    return originalSetTimeout(fn, ms)
  }) as typeof setTimeout
  globalThis.clearTimeout = ((id: unknown) => {
    if (typeof id === 'number' && id < fakeId) return
    originalClearTimeout(id as ReturnType<typeof setTimeout>)
  }) as typeof clearTimeout

  try {
    setHostState({ remoteVoice: true, epoch: 2 })
    const view = await mountView(() => createElement(RemoteVoiceBanner))
    await new Promise((r) => originalSetTimeout(r, 20))
    assert.equal(fetches, 1, 'initial probe runs once')
    assert.deepEqual(scheduled, [1500], 'schedules one startup retry after first 503')

    // Fire the single startup retry, which also returns 503.
    callbacks.shift()!()
    await new Promise((r) => originalSetTimeout(r, 20))
    assert.equal(fetches, 2, 'second probe runs')
    assert.deepEqual(scheduled, [1500], 'does not schedule a third retry once 503 repeats')

    // Explicit forced refresh resets the streak and tries again.
    await refreshRemoteState({ force: true })
    assert.equal(fetches, 3)
    await view.unmount()
  } finally {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  }
})

test('the bar shows during a call and not while the phone only follows its messages', async () => {
  const originalFetch = globalThis.fetch
  let talking = false
  globalThis.fetch = (async () => Response.json({
    active: { deviceId: 'd', deviceName: 'iPhone', mode: 'relay_audio', leaseId: 'l', talking }, enabled: true, registration: null, relay: 'online', pendingRevocations: [], devices: [],
  })) as unknown as typeof fetch
  try {
    setHostState({ remoteVoice: true, link: 'open', epoch: 7 })
    const view = await mountView(() => createElement(RemoteVoiceBanner))
    await flush()
    assert.equal(String(view.container.textContent).includes('Remote Active'), false)
    talking = true
    await refreshRemoteState()
    await flush()
    assert.equal(String(view.container.textContent).includes('Remote Active'), true)
    await view.unmount()
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('RemoteVoiceBanner pauses while hidden or data-away, refreshes once on return, and skips publish on unchanged JSON', async () => {
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const originalObserver = Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver')

  let visibility: 'visible' | 'hidden' = 'visible'
  let away = false
  const visibilityListeners = new Set<() => void>()
  const observerCallbacks = new Set<() => void>()
  Object.defineProperty(globalThis, 'MutationObserver', {
    configurable: true,
    value: class {
      private cb: () => void
      constructor(cb: () => void) { this.cb = cb }
      observe() { observerCallbacks.add(this.cb) }
      disconnect() { observerCallbacks.delete(this.cb) }
    },
  })

  let fetches = 0
  let renders = 0
  const scheduled: number[] = []
  const callbacks: (() => void)[] = []
  let fakeId = 1

  const payload = {
    active: null,
    enabled: true,
    registration: { hostDeviceId: 'host-1', apiBaseUrl: 'https://relay.example' },
    relay: 'online',
    pendingRevocations: [],
    devices: [],
  }
  globalThis.fetch = (async () => {
    fetches += 1
    return Response.json(payload)
  }) as unknown as typeof fetch

  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    if (ms === 1500 || ms === 10_000) {
      scheduled.push(ms)
      callbacks.push(fn)
      return fakeId++ as unknown as ReturnType<typeof setTimeout>
    }
    return originalSetTimeout(fn, ms)
  }) as typeof setTimeout
  globalThis.clearTimeout = ((id: unknown) => {
    if (typeof id === 'number' && id < fakeId) return
    originalClearTimeout(id as ReturnType<typeof setTimeout>)
  }) as typeof clearTimeout

  function Probe() {
    renders += 1
    return createElement(RemoteVoiceBanner)
  }

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      get visibilityState() { return visibility },
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') visibilityListeners.add(fn)
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') visibilityListeners.delete(fn)
      },
      documentElement: { hasAttribute: (name: string) => name === 'data-away' && away },
    },
  })

  try {
    setHostState({ remoteVoice: true, link: 'open', epoch: 11 })
    const mounted = await mountView(() => createElement(Probe))
    await new Promise((r) => originalSetTimeout(r, 20))
    assert.equal(fetches, 1)
    const rendersAfterFirst = renders
    assert.deepEqual(scheduled, [1500])

    // Identical JSON on the next poll must NOT re-render listeners.
    callbacks.shift()!()
    await new Promise((r) => originalSetTimeout(r, 20))
    assert.equal(fetches, 2)
    assert.equal(renders, rendersAfterFirst, 'unchanged JSON skips publish() and causes zero re-renders')

    // Hide page -> pending timer cleared, no polling while hidden.
    visibility = 'hidden'
    for (const fn of visibilityListeners) fn()
    await refreshRemoteState()
    assert.equal(fetches, 2, 'no fetch while hidden')

    // Return to visible -> refreshes once immediately.
    visibility = 'visible'
    for (const fn of visibilityListeners) fn()
    await new Promise((r) => originalSetTimeout(r, 20))
    assert.equal(fetches, 3, 'refreshes once on return from hidden')

    // Mark data-away -> pauses; clear data-away -> refreshes once.
    away = true
    for (const fn of observerCallbacks) fn()
    await refreshRemoteState()
    assert.equal(fetches, 3, 'no fetch while data-away')
    away = false
    for (const fn of observerCallbacks) fn()
    await new Promise((r) => originalSetTimeout(r, 20))
    assert.equal(fetches, 4, 'refreshes once on return from data-away')

    await mounted.unmount()
  } finally {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument)
    else Reflect.deleteProperty(globalThis, 'document')
    if (originalObserver) Object.defineProperty(globalThis, 'MutationObserver', originalObserver)
    else Reflect.deleteProperty(globalThis, 'MutationObserver')
  }
})

test('RemoteVoiceBanner applies capped exponential backoff on errors and stops on 401/403/404/409 until host changes', async () => {
  const originalFetch = globalThis.fetch
  const originalSetTimeout = globalThis.setTimeout
  const originalClearTimeout = globalThis.clearTimeout
  let status = 500
  let fetches = 0
  const scheduled: number[] = []
  const callbacks: (() => void)[] = []
  let fakeId = 1

  globalThis.fetch = (async () => {
    fetches += 1
    return new Response('', { status })
  }) as typeof fetch
  globalThis.setTimeout = ((fn: () => void, ms?: number) => {
    if (ms && ms >= 1500) {
      scheduled.push(ms)
      callbacks.push(fn)
      return fakeId++ as unknown as ReturnType<typeof setTimeout>
    }
    return originalSetTimeout(fn, ms)
  }) as typeof setTimeout
  globalThis.clearTimeout = ((id: unknown) => {
    if (typeof id === 'number' && id < fakeId) return
    originalClearTimeout(id as ReturnType<typeof setTimeout>)
  }) as typeof clearTimeout

  try {
    setHostState({ remoteVoice: true, link: 'open', epoch: 21 })
    const view = await mountView(() => createElement(RemoteVoiceBanner))
    await new Promise((r) => originalSetTimeout(r, 20))
    for (let i = 0; i < 4; i++) {
      callbacks.shift()!()
      await new Promise((r) => originalSetTimeout(r, 20))
    }
    assert.deepEqual(scheduled, [10_000, 20_000, 40_000, 60_000, 60_000], 'exponential backoff capped at 60s')

    // Terminal statuses (401/403/404/409) stop polling completely until host epoch/link changes.
    for (const [idx, code] of [401, 403, 404, 409].entries()) {
      scheduled.length = 0
      callbacks.length = 0
      fetches = 0
      status = code
      setHostState({ epoch: 30 + idx })
      await new Promise((r) => originalSetTimeout(r, 20))
      assert.equal(fetches, 1, `HTTP ${code} probes once`)
      assert.deepEqual(scheduled, [], `HTTP ${code} stops polling until host epoch/link changes`)
    }
    await view.unmount()
  } finally {
    globalThis.fetch = originalFetch
    globalThis.setTimeout = originalSetTimeout
    globalThis.clearTimeout = originalClearTimeout
  }
})
