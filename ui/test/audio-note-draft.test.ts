import assert from 'node:assert/strict'
import { mock, test } from 'node:test'
import { spyOn } from 'bun:test'
import * as speech from '../src/features/voice/speech-protection.ts'
import { createElement } from 'react'
import { AudioNoteDraft, MicReadyButton } from '../src/features/voice/AudioNoteDraft.tsx'
import { useView } from '../src/app/view-store.ts'
import { enableMicReady, toggleAudioShortcut, useAudioNote, useMicReady } from '../src/features/voice/audio-note.ts'
import { audioNoteState, confirmAudioNote, restoreAudioNote, takeAudioNote } from '../src/features/voice/audio-note-state.ts'
import { windowUpdates } from '../src/lib/window-updates.ts'
import { soundPhase } from '../src/features/chat/gloss-playback.ts'
import { useDictation } from '../src/features/voice/dictation-window.ts'
import { useVoice } from '../src/features/voice/store.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { mountView } from './view-draws.ts'

const node = () => ({ connect() {}, disconnect() {}, gain: { value: 1 } })

function countdown() {
  for (let second = 0; second < 3; second++) mock.timers.tick(1000)
}

function fixture(worklet = false, moduleReady?: Promise<void>) {
  mock.timers.enable({ apis: ['setTimeout'] })
  let loads = 0
  type RawMode = { rawStandby?: boolean; recording?: boolean; generation?: number }
  let mode: RawMode = {}
  let port: { onmessage?: (event: { data: unknown }) => void; postMessage(message: RawMode): void } | undefined
  function receiver() {
    const { rawStandby, generation } = mode
    const receive = port!.onmessage!
    return ({ data }: { data: ArrayBuffer }) => receive({ data: rawStandby ? { type: 'pcm', generation, pcm: data } : data })
  }
  const contexts: Context[] = []
  const played: ArrayBuffer[] = []
  const constraints: MediaStreamConstraints[] = []
  const permissions: ((stream: unknown) => void)[] = []
  const mutationCallbacks = new Set<() => void>()
  class Observer {
    readonly callback: () => void
    constructor(callback: () => void) { this.callback = callback }
    observe() { mutationCallbacks.add(this.callback) }
    disconnect() { mutationCallbacks.delete(this.callback) }
  }
  class Context extends EventTarget {
    audioWorklet = worklet ? { async addModule() { loads++; if (moduleReady) await moduleReady } } : undefined
    state = 'running'
    currentTime = 0
    sampleRate = 16_000
    destination = node()
    processor = { ...node(), onaudioprocess: null as ((e: { playbackTime: number; inputBuffer: { getChannelData(): Float32Array } }) => void) | null }
    constructor() { super(); contexts.push(this) }
    async close() { this.state = 'closed' }
    async decodeAudioData(bytes: ArrayBuffer) { return bytes }
    createBufferSource() {
      return { ...node(), buffer: new ArrayBuffer(0), start() { played.push(this.buffer) }, stop() { } }
    }
    createGain = node
    createAnalyser = node
    createMediaStreamSource = node
    createScriptProcessor() { return this.processor }
    frame(count: number, level: number) {
      this.processor.onaudioprocess?.({ playbackTime: this.currentTime + 2 * count / this.sampleRate,
        inputBuffer: { getChannelData: () => new Float32Array(count).fill(level) } })
      this.currentTime += count / this.sampleRate
    }
  }
  const page = Object.assign(new EventTarget(), { hidden: false })
  const restore = Object.entries({
    document: page,
    AudioContext: Context,
    AudioWorkletNode: class {
      constructor(_context: object, _name: string, options: { processorOptions: RawMode }) { mode = options.processorOptions }
      port = (port = { postMessage(message: RawMode) { mode = { ...mode, ...message } }, onmessage: undefined })
      connect() {}
      disconnect() {}
    },
    MutationObserver: Observer,
    navigator: { mediaDevices: Object.assign(new EventTarget(), {
      getUserMedia: (request: MediaStreamConstraints) => new Promise(resolve => { constraints.push(request); permissions.push(resolve) }),
    }) },
  }).map(([key, value]) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    return () => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key) }
  })
  return {
    contexts, page, permissions, constraints, played,
    loads: () => loads,
    post(samples: number[]) {
      if (mode.rawStandby && samples.some(sample => sample !== 0)) port!.onmessage!({ data: { type: 'ready' } })
      if (!mode.rawStandby || mode.recording) receiver()({ data: new Int16Array(samples).buffer })
    },
    receiver,
    notifyMutations: () => mutationCallbacks.forEach(callback => callback()),
    grant(index: number) {
      const track = Object.assign(new EventTarget(), { readyState: 'live', stop() { track.readyState = 'ended' } })
      permissions[index]!({ getTracks: () => [track], getAudioTracks: () => [track] })
      return track
    },
    restore() { mock.timers.reset(); restore.forEach(off => off()) },
  }
}

function mountNote(target: string, header = false, selected = false) {
  function Composer() {
    const note = useAudioNote(target, selected)
    return createElement('div', null,
      createElement('button', { onClick: note.toggle }, 'Toggle'),
      createElement('textarea', { 'data-dictation': target }),
      createElement(AudioNoteDraft, { target }),
      header && createElement(MicReadyButton, { target }),
    )
  }
  return mountView(() => createElement(Composer))
}

test('default Record releases the mic on Stop, keeps Mic Ready off, and returning to a chat never calls getUserMedia', async () => {
  const mic = fixture()
  const target = 'first-audio'
  let view = await mountNote(target, true, true)
  const control = () => view.container.querySelector('button[aria-label="Mic Ready"]')
  const toggle = () => view.container.querySelector('button')!.click()
  try {
    assert.ok(!control())
    assert.equal(mic.permissions.length, 0)
    await view.change(toggle)
    assert.ok(control())
    assert.equal(mic.permissions.length, 1)
    const track = mic.grant(0)
    await view.change(countdown)
    await view.change(() => mic.contexts[0]!.frame(512, 0.25))
    await view.change(toggle)
    assert.equal(track.readyState, 'ended', 'Stop immediately releases the MediaStream when Mic Ready was not opted in')
    await view.change(() => confirmAudioNote(target, takeAudioNote(target)!))
    assert.equal(String(control()!.getAttribute('aria-pressed')), 'false', 'Record never auto-arms Mic Ready')
    await view.unmount()
    view = await mountNote('text-only', true, true)
    assert.ok(!control())
    assert.equal(mic.permissions.length, 1)
    await view.unmount()
    view = await mountNote(target, true, true)
    assert.ok(control())
    assert.equal(mic.permissions.length, 1, 'returning to an audio chat must not silently call getUserMedia')
    assert.equal(String(control()!.getAttribute('aria-pressed')), 'false')
  } finally { await view.unmount(); mic.restore() }
})

async function mountOptedInChat(target: string) {
  const view = await mountNote(target, true, true)
  await view.change(() => enableMicReady(target))
  return view
}

test('even a prewarmed mic counts down once, waits for fresh input and keeps only post-count samples', async () => {
  const mic = fixture(true)
  const target = 'count-in'
  const view = await mountOptedInChat(target)
  const toggle = () => view.container.querySelector('button')!.click()
  const status = () => view.container.querySelector('[role="status"]')?.textContent
  try {
    const track = mic.grant(0)
    await view.change(() => {})
    await view.change(() => mic.post([1234]))
    await view.change(toggle)
    for (const digit of [3, 2, 1]) {
      assert.match(status()!, new RegExp(String(digit)))
      await view.change(() => { mic.post([777]); mock.timers.tick(999) })
      assert.match(status()!, new RegExp(String(digit)))
      assert.equal(view.container.querySelector('[role="meter"]'), null)
      assert.equal(takeAudioNote(target), undefined)
      await view.change(() => mock.timers.tick(1))
    }
    await view.change(() => mic.post([0, 0]))
    assert.match(status()!, /Waiting for mic/)
    assert.equal(view.container.querySelector('[role="meter"]'), null)
    await view.change(() => mic.post([2, 3]))
    assert.match(status()!, /Speak/)
    assert.ok(view.container.querySelector('[role="meter"]'))
    await view.change(() => mock.timers.tick(1200))
    assert.match(status()!, /Recording audio note/)
    await view.change(toggle)
    await view.change(() => { toggle(); mic.post([4, 5]) })
    assert.match(status()!, /Recording audio note/)
    await view.change(toggle)
    await view.change(async () => {
      const batch = takeAudioNote(target)!
      assert.equal(batch.clips.length, 2)
      assert.deepEqual([...new Int16Array(await batch.clips[0]!.pcm.arrayBuffer())], [2, 3])
      assert.deepEqual([...new Int16Array(await batch.clips[1]!.pcm.arrayBuffer())], [4, 5])
      confirmAudioNote(target, batch)
    })
    assert.equal(track.readyState, 'live')
    assert.equal(mic.permissions.length, 1)
  } finally { await view.unmount(); mic.restore() }
})

test('canceling a countdown cannot arm or qualify the next take, even with a live device', async () => {
  const mic = fixture()
  const target = 'cancel-count'
  const view = await mountOptedInChat(target)
  const toggle = () => view.container.querySelector('button')!.click()
  try {
    const track = mic.grant(0)
    await view.change(() => {})
    await view.change(() => mic.contexts[0]!.frame(512, 0.25))
    await view.change(toggle)
    await view.change(() => mock.timers.tick(1000))
    await view.change(() => view.container.querySelector('button[aria-label="Cancel audio note recording"]')!.click())
    assert.equal(track.readyState, 'live')
    await view.change(toggle)
    await view.change(() => { mock.timers.tick(1000); mock.timers.tick(1000) })
    await view.change(() => mic.contexts[0]!.frame(512, 0.5))
    assert.match(view.container.querySelector('[role="status"]')!.textContent, /1/)
    await view.change(toggle)
    await view.change(countdown)
    assert.equal(takeAudioNote(target), undefined)
    assert.equal(audioNoteState(target).recording, false)
  } finally { await view.unmount(); mic.restore() }
})

test('a stalled mic never cues Speak, releases its device and leaves an earlier draft intact', async () => {
  const mic = fixture()
  const target = 'stalled-count'
  const view = await mountNote(target)
  try {
    await view.change(() => view.container.querySelector('button')!.click())
    await view.change(() => { mic.grant(0) })
    await view.change(countdown)
    await view.change(() => mic.contexts[0]!.frame(512, 0.3))
    await view.change(() => view.container.querySelector('button')!.click())
    await view.change(() => view.container.querySelectorAll('button').find(b => b.textContent === 'Record another')!.click())
    const stalled = mic.grant(1)
    await view.change(() => {})
    await view.change(countdown)
    await view.change(() => mic.contexts[1]!.frame(512, 0))
    assert.match(view.container.textContent, /Waiting for mic/)
    await view.change(() => mock.timers.tick(27_000))
    assert.match(view.container.textContent, /timed out/)
    assert.equal(stalled.readyState, 'ended')
    await view.change(() => {
      const batch = takeAudioNote(target)!
      assert.equal(batch.clips.length, 1)
      confirmAudioNote(target, batch)
    })
  } finally { await view.unmount(); mic.restore() }
})

test('opted-in Mic Ready warms before Record, ignores digital startup silence and discards idle audio', async () => {
  const mic = fixture()
  // Returning to a chat with prior 'inactive' phase must NOT call getUserMedia until explicitly opted in.
  useMicReady.setState(state => new Map(state).set('open-study', 'inactive'), true)
  const view = await mountNote('open-study', true, true)
  const toggle = () => view.container.querySelector('button')!.click()
  try {
    assert.equal(mic.permissions.length, 0, 'returning to an inactive audio chat must not auto-open the mic')
    await view.change(() => enableMicReady('open-study'))
    assert.equal(mic.permissions.length, 1)
    const track = mic.grant(0)
    await view.change(() => {})
    const ctx = mic.contexts[0]!
    await view.change(() => ctx.frame(3200, 0))
    assert.match(view.container.textContent, /Starting mic/)
    await view.change(() => ctx.frame(512, 0.001))
    assert.match(view.container.textContent, /Mic ready/)
    await view.change(() => ctx.frame(512, 0.75))
    assert.equal(takeAudioNote('open-study'), undefined)
    assert.equal(audioNoteState('open-study').recording, false)
    await view.change(toggle)
    await view.change(countdown)
    await view.change(() => ctx.frame(512, -0.5))
    await view.change(toggle)
    await view.change(async () => {
      const batch = takeAudioNote('open-study')!
      const samples = new Int16Array(await batch.clips[0]!.pcm.arrayBuffer())
      assert.equal(samples.length, 512)
      assert.equal(samples[0], -16384)
      confirmAudioNote('open-study', batch)
    })
    assert.equal(mic.permissions.length, 1)
    assert.equal(track.readyState, 'live')
    await view.change(() => view.container.querySelector('button[aria-label="Mic Ready"]')!.click())
    assert.equal(track.readyState, 'ended')
  } finally { await view.unmount(); mic.restore() }
})

test('Record during opted-in warm-up captures the first available frame without a second request', async () => {
  const mic = fixture()
  const view = await mountOptedInChat('early-press')
  const toggle = () => view.container.querySelector('button')!.click()
  try {
    assert.equal(mic.permissions.length, 1)
    await view.change(toggle)
    assert.equal(audioNoteState('early-press').recording, true)
    await view.change(countdown)
    const track = mic.grant(0)
    assert.match(view.container.textContent, /Waiting for mic/)
    assert.equal(takeAudioNote('early-press'), undefined)
    await view.change(() => {})
    await view.change(() => mic.contexts[0]!.frame(512, 0.25))
    await view.change(toggle)
    await view.change(async () => {
      const batch = takeAudioNote('early-press')!
      assert.equal(new Int16Array(await batch.clips[0]!.pcm.arrayBuffer())[0], 8192)
      confirmAudioNote('early-press', batch)
    })
    assert.equal(track.readyState, 'live')
    assert.equal(mic.permissions.length, 1)
  } finally { await view.unmount(); mic.restore() }
})

test('a refused prewarm never commits provisional speech or automatically retries', async () => {
  const mic = fixture()
  let refuse!: (error: Error) => void
  const ready = new Promise<void>((_, reject) => { refuse = reject })
  let closes = 0
  const guard = spyOn(speech, 'protectSpeech').mockReturnValue({ ready, close() { closes++ } })
  const view = await mountOptedInChat('failed-entry')
  try {
    const track = mic.grant(0)
    await view.change(() => {})
    await view.change(() => view.container.querySelector('button')!.click())
    await view.change(countdown)
    await view.change(() => mic.contexts[0]!.frame(512, 0.25))
    assert.match(view.container.textContent, /Waiting for mic/)
    await view.change(() => refuse(Error('Host update pending')))
    assert.equal(track.readyState, 'ended')
    assert.equal(closes, 1)
    assert.equal(takeAudioNote('failed-entry'), undefined)
    assert.equal(mic.permissions.length, 1)
  } finally { guard.mockRestore(); await view.unmount(); mic.restore() }
})

test('leaving a conversation during prewarm disposes its late grant without claiming the next chat', async () => {
  const mic = fixture()
  const old = await mountOptedInChat('previous')
  await old.unmount()
  const view = await mountOptedInChat('selected')
  try {
    const obsolete = mic.grant(0)
    const selected = mic.grant(1)
    await view.change(() => {})
    assert.equal(obsolete.readyState, 'ended')
    assert.equal(selected.readyState, 'live')
    await view.change(() => mic.contexts[1]!.frame(512, 0.1))
    assert.match(view.container.textContent, /Mic ready/)
    await view.change(() => view.container.querySelector('button[aria-label="Mic Ready"]')!.click())
    assert.equal(selected.readyState, 'ended')
    assert.equal(takeAudioNote('selected'), undefined)
    assert.equal(mic.permissions.length, 2)
  } finally { await view.unmount(); mic.restore() }
})

test('Mic Ready is strictly opt-in; once enabled via trusted click it reuses one live mic across takes until turned off', async () => {
  const mic = fixture(true)
  const view = await mountNote('study', true)
  const toggle = () => view.container.querySelector('button')!.click()
  const ready = () => view.container.querySelector('button[aria-label="Mic Ready"]')!
  try {
    assert.equal(mic.permissions.length, 0)
    assert.ok(!ready())
    // First one-shot Record reveals the Mic Ready toggle in its OFF state and stops the mic immediately on Stop.
    await view.change(toggle)
    const single = mic.grant(0)
    await view.change(() => {})
    assert.match(view.container.textContent, /Get ready.*3/)
    await view.change(countdown)
    await view.change(() => mic.post([45]))
    await view.change(toggle)
    assert.equal(single.readyState, 'ended')
    assert.equal(String(ready().getAttribute('aria-pressed')), 'false')
    await view.change(() => confirmAudioNote('study', takeAudioNote('study')!))

    // Synthetic clicks cannot arm Mic Ready; only a trusted user toggle enables standby.
    await view.change(() => ready().click())
    assert.equal(mic.permissions.length, 1, 'synthetic clicks cannot arm the mic')
    await view.change(() => Reflect.get(ready(), 'bubble').call(ready(), 'click', undefined, { isTrusted: true }))
    const track = mic.grant(1)
    await view.change(() => {})
    await view.change(toggle)
    await view.change(countdown)
    await view.change(() => mic.post([]))
    assert.match(view.container.textContent, /Waiting for mic/)
    for (const sample of [41, 42]) {
      const stale = mic.receiver()
      await view.change(() => {
        if (sample === 42) {
          toggle()
          stale({ data: new Int16Array([999]).buffer })
        }
        mic.post([sample, sample + 1])
      })
      assert.equal(mic.permissions.length, 2)
      assert.equal(mic.loads(), 2)
      await view.change(toggle)
      assert.equal(track.readyState, 'live')
      await view.change(() => mic.post([888]))
    }
    await view.change(async () => {
      const batch = takeAudioNote('study')!
      assert.equal(batch.clips.length, 2)
      for (const [i, clip] of batch.clips.entries()) assert.deepEqual([...new Int16Array(await clip.pcm.arrayBuffer())], [41 + i, 42 + i])
      confirmAudioNote('study', batch)
    })
    assert.equal(String(ready().getAttribute('aria-pressed')), 'true')
    await view.change(() => ready().click())
    assert.equal(track.readyState, 'ended')
    assert.equal(String(ready().getAttribute('aria-pressed')), 'false')
  } finally { await view.unmount(); mic.restore() }
})

test('Mic Ready waits for host admission once, then the shortcut takes the first frame even after a send', async () => {
  const mic = fixture(true)
  const target = 'hobkin:abcd1234'
  const view = await mountNote(target, true)
  const previous = useView.getState()
  let admit!: () => void
  const ready = new Promise<void>(resolve => { admit = resolve })
  const guard = spyOn(speech, 'protectSpeech').mockReturnValue({ ready, close() {} })
  try {
    useView.setState({ screen: 'agent', openAgent: target, veil: null, spotlight: false })
    Object.assign(mic.page, {
      querySelectorAll: (selector: string) => view.container.querySelectorAll(selector),
      activeElement: view.container.querySelector('button'),
    })
    await view.change(() => enableMicReady(target))
    await view.change(() => { assert.equal(toggleAudioShortcut(target), true) })
    const track = mic.grant(0)
    await view.change(() => {})
    await view.change(countdown)
    await view.change(() => mic.post([1]))
    assert.match(view.container.textContent, /Waiting for mic/)
    await view.change(admit)
    for (const onset of [1, -2]) {
      await view.change(() => {
        if (onset === -2) {
          assert.equal(toggleAudioShortcut(target), true)
          mic.post([onset])
        }
        assert.equal(toggleAudioShortcut(target), true)
      })
      await view.change(async () => {
        const batch = takeAudioNote(target)!
        assert.equal(batch.clips.length, 1)
        assert.deepEqual([...new Int16Array(await batch.clips[0]!.pcm.arrayBuffer())], [onset])
        confirmAudioNote(target, batch)
      })
      assert.equal(track.readyState, 'live')
    }
    assert.equal(mic.permissions.length, 1)
    assert.equal(guard.mock.calls.length, 1)
  } finally {
    admit(); guard.mockRestore(); useView.setState(previous, true)
    await view.unmount(); mic.restore()
  }
})

test('Mic Ready Off releases pending warm-up grants and returning to any chat never opens its microphone', async () => {
  const mic = fixture()
  let view = await mountOptedInChat('opt-out')
  const toggle = () => view.container.querySelector('button')!.click()
  const control = () => view.container.querySelector('button[aria-label="Mic Ready"]')
  try {
    await view.change(() => control()!.click()) // Off even while the first permission is pending.
    const late = mic.grant(0)
    await view.change(() => {})
    assert.equal(late.readyState, 'ended')
    await view.unmount()
    view = await mountNote('other-chat', true)
    assert.ok(!control())
    await view.change(toggle)
    const other = mic.grant(1)
    await view.change(() => {})
    await view.change(countdown)
    await view.change(() => mic.contexts[1]!.frame(512, 0.5))
    await view.change(() => view.container.querySelector('button[aria-label="Cancel audio note recording"]')!.click())
    assert.equal(other.readyState, 'ended', 'Cancel releases the mic immediately without opt-in standby')
    await view.unmount()
    view = await mountNote('opt-out', true, true)
    assert.equal(mic.permissions.length, 2, 'returning to a chat marked Off never opens its microphone')
    assert.equal(String(control()!.getAttribute('aria-pressed')), 'false')
    await view.change(toggle)
    const once = mic.grant(2)
    await view.change(() => {})
    await view.change(countdown)
    await view.change(() => mic.contexts[2]!.frame(512, 0.5))
    await view.change(toggle)
    assert.equal(once.readyState, 'ended')
    await view.change(() => confirmAudioNote('opt-out', takeAudioNote('opt-out')!))
  } finally { await view.unmount(); mic.restore() }
})

for (const interruption of ['disconnected', 'suspended', 'replaced']) {
  test(`Mic Ready stops advertising a ${interruption} input without silently reopening the mic`, async () => {
    const mic = fixture()
    const view = await mountOptedInChat(interruption)
    try {
      const button = view.container.querySelector('button[aria-label="Mic Ready"]')!
      const track = mic.grant(0)
      await view.change(() => {})
      const ctx = mic.contexts[0]!
      await view.change(() => view.container.querySelector('button')!.click())
      await view.change(countdown)
      await view.change(() => ctx.frame(512, 0.25))
      await view.change(() => view.container.querySelector('button[aria-label="Cancel audio note recording"]')!.click())
      assert.equal(track.readyState, 'live')
      await view.change(() => {
        if (interruption !== 'suspended') {
          track.readyState = 'ended'
          if (interruption === 'replaced') navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
          else track.dispatchEvent(new Event('ended'))
        } else {
          ctx.state = 'suspended'
          ctx.dispatchEvent(new Event('statechange'))
        }
      })
      assert.equal(mic.permissions.length, 1)
      assert.equal(track.readyState, 'ended')
      assert.equal(String(button.getAttribute('aria-pressed')), 'false')
      assert.equal(takeAudioNote(interruption), undefined)
    } finally { await view.unmount(); mic.restore() }
  })
}

test('Mic Ready releases a late grant on hide and never rearms itself', async () => {
  const mic = fixture()
  const view = await mountOptedInChat('leave')
  try {
    const button = view.container.querySelector('button[aria-label="Mic Ready"]')!
    await view.change(() => { mic.page.hidden = true; mic.page.dispatchEvent(new Event('visibilitychange')) })
    const track = mic.grant(0)
    await view.change(() => { mic.page.hidden = false; mic.page.dispatchEvent(new Event('visibilitychange')) })
    assert.equal(track.readyState, 'ended')
    assert.equal(String(button.getAttribute('aria-pressed')), 'false')
    assert.equal(mic.permissions.length, 1)
  } finally { await view.unmount(); mic.restore() }
})

test('Mic Ready keeps the fallback mic across blur and stops only on Off', async () => {
  const mic = fixture()
  const win = new EventTarget()
  Object.assign(mic.page, { defaultView: win })
  const view = await mountOptedInChat('blur')
  try {
    const button = view.container.querySelector('button[aria-label="Mic Ready"]')!
    const track = mic.grant(0)
    await view.change(() => {})
    const ctx = mic.contexts[0]!
    await view.change(() => view.container.querySelector('button')!.click())
    await view.change(countdown)
    await view.change(() => ctx.frame(512, -0.5))
    await view.change(() => view.container.querySelector('button')!.click())
    await view.change(() => win.dispatchEvent(new Event('blur')))
    assert.equal(track.readyState, 'live')
    await view.change(() => button.click())
    assert.equal(track.readyState, 'ended')
    assert.equal(mic.contexts.length, 1)
    await view.change(async () => {
      const batch = takeAudioNote('blur')!
      const samples = new Int16Array(await batch.clips[0]!.pcm.arrayBuffer())
      assert.equal(samples.length, 512)
      assert.equal(samples[0], -16384)
      confirmAudioNote('blur', batch)
    })
  } finally { await view.unmount(); mic.restore() }
})

test('shortcut with focus outside the textarea shows the recording in the selected chat and stops once', async () => {
  const mic = fixture()
  const target = 'hobkin:abcd1234'
  const view = await mountNote(target)
  const previous = useView.getState()
  try {
    useView.setState({ screen: 'agent', openAgent: target, veil: null, spotlight: false })
    Object.assign(mic.page, {
      querySelectorAll: (selector: string) => view.container.querySelectorAll(selector),
      activeElement: view.container.querySelector('button'),
    })
    assert.equal(toggleAudioShortcut('main'), false)
    assert.equal(mic.permissions.length, 0)
    await view.change(() => { assert.equal(toggleAudioShortcut(target), true) })
    assert.match(view.container.textContent, /Get ready/i)
    const track = mic.grant(0)
    await view.change(() => {})
    await view.change(countdown)
    assert.match(view.container.textContent, /Waiting for mic/i)
    await view.change(() => mic.contexts[0]!.frame(640, 0.1))
    assert.match(view.container.textContent, /Speak/)
    await view.change(() => { assert.equal(toggleAudioShortcut(target), true) })
    assert.equal(track.readyState, 'ended')
    assert.ok(view.container.querySelector('button[aria-label="Play audio note"]'))
    assert.equal(mic.permissions.length, 1)
    await view.change(() => view.container.querySelector('button[aria-label="Remove audio note"]')!.click())
  } finally {
    useView.setState(previous, true)
    await view.unmount()
    mic.restore()
  }
})

for (const target of ['main', 'hobkin:abcd1234']) {
  test(`queued updates wait through recording, handoff, and retry in ${target}`, async () => {
    const mic = fixture()
    const view = await mountNote(target)
    const applied: string[] = []
    const toggle = () => view.container.querySelector('button')!.click()
    const queue = (kind: 'reload' | 'restart') => windowUpdates.request(kind, () => {
      applied.push(kind)
      throw Error('Simulated update ends without replacing the test window')
    })
    try {
      // Already queued in a microtask before the recording gesture takes ownership.
      await view.change(() => { queue('reload'); toggle() })
      assert.deepEqual(applied, [], 'permission must pin the window')
      const track = mic.grant(0)
      await view.change(() => {})
      await view.change(countdown)
      await view.change(() => mic.contexts[0]!.frame(640, 0.1))
      await view.change(() => queue('restart'))
      assert.deepEqual(applied, [], 'recording must pin the window')
      await view.change(toggle)
      assert.equal(track.readyState, 'ended')
      assert.deepEqual(applied, [], 'capture release must not race the ready draft')
      let sending: ReturnType<typeof takeAudioNote>
      await view.change(() => { sending = takeAudioNote(target) })
      assert.ok(sending)
      assert.deepEqual(applied, [], 'in-flight sends must pin the window')
      await view.change(() => restoreAudioNote(target, sending!))
      assert.deepEqual(applied, [], 'retry must pin the window')
      await view.change(() => {
        const retry = takeAudioNote(target)
        assert.ok(retry)
        confirmAudioNote(target, retry)
      })
      assert.deepEqual(applied, ['restart'])
      assert.equal(mic.permissions.length, 1, 'settling an update cannot restart recording')
    } finally {
      await view.unmount()
      mic.restore()
    }
  })
}

test('hiding during permission releases the queued reload and disposes of the late grant', async () => {
  const mic = fixture()
  const view = await mountNote('hidden-for-update')
  let reloads = 0
  try {
    await view.change(() => view.container.querySelector('button')!.click())
    await view.change(() => windowUpdates.request('reload', () => {
      reloads++
      throw Error('Simulated reload ends without replacing the test window')
    }))
    assert.equal(reloads, 0)
    await view.change(() => {
      mic.page.hidden = true
      mic.page.dispatchEvent(new Event('visibilitychange'))
    })
    assert.equal(reloads, 1)
    const track = mic.grant(0)
    await view.change(() => {})
    assert.equal(track.readyState, 'ended')
    assert.equal(takeAudioNote('hidden-for-update'), undefined)
    assert.equal(mic.permissions.length, 1)
  } finally {
    await view.unmount()
    mic.restore()
  }
})

test('permission is visible while pending; unmount stops a late grant without touching a new session', async () => {
  const mic = fixture()
  const first = await mountNote('first')
  let second: Awaited<ReturnType<typeof mountNote>> | undefined
  try {
    await first.change(() => first.container.querySelector('button')!.click())
    assert.equal(audioNoteState('first').recording, true)
    assert.match(first.container.textContent, /Get ready/i)
    await first.unmount()
    assert.equal(audioNoteState('first').recording, false)
    second = await mountNote('second')
    await second.change(() => second!.container.querySelector('button')!.click())
    const late = mic.grant(0)
    const live = mic.grant(1)
    await second.change(() => {})
    assert.equal(late.readyState, 'ended')
    assert.equal(live.readyState, 'live')
    await second.change(countdown)
    await second.change(() => mic.contexts[1]!.frame(640, 0.1))
    assert.match(second.container.textContent, /Speak/i)
    await second.change(() => {
      mic.page.hidden = true
      mic.page.dispatchEvent(new Event('visibilitychange'))
    })
    assert.equal(live.readyState, 'ended')
    assert.equal(takeAudioNote('first'), undefined)
    assert.equal(takeAudioNote('second'), undefined)
  } finally {
    if (second) await second.unmount()
    mic.restore()
  }
})

test('only recorded PCM moves the level bar and advances the clock, without opening another microphone', async () => {
  const mic = fixture(true)
  const view = await mountNote('meter')
  const bar = () => view.container.querySelector('[role="meter"]')
  const level = () => Number(bar()!.getAttribute('aria-valuenow'))
  const frame = (value: number) => view.change(() => mic.post(Array(1600).fill(value)))
  try {
    const toggle = () => view.container.querySelector('button')!.click()
    await view.change(toggle)
    await view.change(() => { mic.grant(0) })
    assert.equal(bar(), null)
    await view.change(countdown)
    await frame(1)
    assert.ok(bar())
    assert.equal(level(), 0)
    assert.match(view.container.textContent, /0:00\.1/)
    await frame(250)
    const quiet = level()
    assert.ok(quiet > 0)
    await frame(-16000)
    assert.ok(level() > quiet && level() <= 100)
    await frame(0)
    assert.equal(level(), 0)
    assert.match(view.container.textContent, /0:00\.4/)
    assert.equal(mic.permissions.length, 1)
    await view.change(toggle)
    assert.equal(bar(), null)
    await view.change(() => view.container.querySelector('button[aria-label="Remove audio note"]')!.click())
    await view.change(toggle)
    await view.change(() => { mic.grant(1) })
    await view.change(countdown)
    await frame(1)
    assert.equal(level(), 0)
    assert.match(view.container.textContent, /0:00\.1/)
    await view.change(() => view.container.querySelector('button[aria-label="Cancel audio note recording"]')!.click())
    assert.equal(bar(), null)
  } finally {
    await view.unmount()
    mic.restore()
  }
})

test('the activation gesture requests the mic immediately and keeps the first syllable while the host and worklet are pending', async () => {
  let admit!: () => void, load!: () => void
  const ready = new Promise<void>(resolve => { admit = resolve })
  const mic = fixture(true, new Promise<void>(resolve => { load = resolve }))
  const view = await mountNote('instant')
  const guard = spyOn(speech, 'protectSpeech').mockReturnValue({ ready, close() {} })
  const toggle = () => view.container.querySelector('button')!.click()
  try {
    assert.equal(mic.permissions.length, 0, 'no microphone before the gesture')
    await view.change(() => {
      toggle()
      assert.equal(mic.permissions.length, 1, 'getUserMedia called synchronously, before waiting on host')
    })
    await view.change(() => { mic.grant(0) })
    await view.change(countdown)
    await view.change(() => mic.contexts[0]!.frame(160, 0.25))
    assert.equal(takeAudioNote('instant'), undefined)
    await view.change(admit)
    assert.match(view.container.textContent, /Speak/)
    await view.change(load)
    await view.change(() => mic.contexts[0]!.frame(160, -0.5))
    await view.change(toggle)
    await view.change(async () => {
      const sending = takeAudioNote('instant')!
      const bytes = Buffer.from(await sending.clips[0]!.pcm.arrayBuffer())
      assert.equal(bytes.length, 640)
      assert.equal(bytes.readInt16LE(0), 8192)
      assert.equal(bytes.readInt16LE(320), -16384)
      confirmAudioNote('instant', sending)
    })
    assert.equal(mic.permissions.length, 1)
  } finally { admit(); load(); guard.mockRestore(); await view.unmount(); mic.restore() }
})

test('a refused native update hold stops the early mic and discards provisional samples', async () => {
  const mic = fixture()
  const view = await mountNote('refused')
  let reject!: (error: Error) => void
  const ready = new Promise<void>((_, fail) => { reject = fail })
  const guard = spyOn(speech, 'protectSpeech').mockReturnValue({ ready, close() {} })
  try {
    await view.change(() => view.container.querySelector('button')!.click())
    const track = mic.grant(0)
    await view.change(() => {})
    await view.change(countdown)
    await view.change(() => mic.contexts[0]!.frame(160, 0.25))
    await view.change(() => reject(Error('Update already applying')))
    assert.equal(track.readyState, 'ended')
    assert.equal(takeAudioNote('refused'), undefined)
    assert.match(view.container.textContent, /Update already applying/)
  } finally { guard.mockRestore(); await view.unmount(); mic.restore() }
})

test('worklet setup overlaps permission and a first-frame stop keeps the quiet onset intact', async () => {
  const mic = fixture(true)
  const view = await mountNote('short')
  try {
    const toggle = () => view.container.querySelector('button')!.click()
    await view.change(toggle)
    assert.equal(mic.loads(), 1)
    await view.change(() => { mic.grant(0) })
    await view.change(countdown)
    await view.change(() => { mic.post([0, 1]); toggle() })
    await view.change(async () => {
      const note = takeAudioNote('short')!
      assert.deepEqual(Buffer.from(await note.clips[0]!.pcm.arrayBuffer()), Buffer.from([0, 0, 1, 0]))
      confirmAudioNote('short', note)
    })
    assert.equal(mic.loads(), 1)
  } finally {
    await view.unmount()
    mic.restore()
  }
})

test('a quiet onset survives an unfinished audio context resume without signaling ready on zeros', async () => {
  const mic = fixture()
  const view = await mountNote('early')
  let resume!: () => void
  const resumed = new Promise<void>(resolve => { resume = resolve })
  try {
    await view.change(() => view.container.querySelector('button')!.click())
    const context = mic.contexts[0]!
    Object.assign(context, { state: 'suspended', resume: () => resumed })
    const track = mic.grant(0)
    await view.change(() => {})
    context.state = 'running'
    await view.change(countdown)
    await view.change(() => context.frame(640, 0))
    assert.match(view.container.textContent, /Waiting for mic/)
    await view.change(() => context.frame(640, 1 / 16384))
    assert.match(view.container.textContent, /Speak/)
    resume()
    await view.change(() => {})
    await view.change(() => context.frame(640, 0.5))
    await view.change(() => view.container.querySelector('button')!.click())
    assert.equal(track.readyState, 'ended')
    await view.change(async () => {
      const note = takeAudioNote('early')!
      const samples = Buffer.from(await note.clips[0]!.pcm.arrayBuffer())
      assert.equal(samples.length, 2 * 1280)
      assert.equal(samples.readInt16LE(0), 2)
      assert.equal(samples.readInt16LE(1280), 16384)
      confirmAudioNote('early', note)
    })
    assert.deepEqual(mic.constraints[0]?.audio, {
      echoCancellation: false, autoGainControl: false, noiseSuppression: false, channelCount: 1,
    })
  } finally {
    resume()
    await view.unmount()
    mic.restore()
  }
})

test('covering a mounted composer discards its recording and releases the mic', async () => {
  const mic = fixture()
  const view = await mountNote('covered')
  try {
    await view.change(() => view.container.querySelector('button')!.click())
    const track = mic.grant(0)
    await view.change(() => {})
    await view.change(countdown)
    await view.change(() => mic.contexts[0]!.frame(640, 0.5))
    await view.change(() => {
      view.container.setAttribute('data-covered', '')
      mic.notifyMutations()
    })
    assert.equal(track.readyState, 'ended')
    assert.equal(audioNoteState('covered').recording, false)
    assert.equal(takeAudioNote('covered'), undefined)
  } finally {
    await view.unmount()
    mic.restore()
  }
})

test('record another keeps earlier clips through cancellation, individual removal and retry', async () => {
  const mic = fixture()
  const view = await mountNote('batch')
  const button = (label: string) => view.container.querySelector(`button[aria-label="${label}"]`)!
  try {
    for (const index of [0, 1, 2, 3]) {
      await view.change(() => index === 0 ? view.container.querySelector('button')!.click() :
        view.container.querySelectorAll('button').find(b => b.textContent === 'Record another')!.click())
      await view.change(() => { mic.grant(index) })
      await view.change(countdown)
      await view.change(() => mic.contexts[index]!.frame(640 + index, 0.5))
      assert.equal(takeAudioNote('batch'), undefined)
      await view.change(() => button(index === 1 ? 'Cancel audio note recording' : 'Stop audio note recording').click())
    }
    await view.change(() => button('Remove audio note 2').click())
    assert.ok(button('Play audio note 2'))
    await view.change(() => {
      const batch = takeAudioNote('batch')!
      assert.deepEqual(batch.clips.map(c => c.pcm.size), [1280, 1286])
      restoreAudioNote('batch', batch)
      const retry = takeAudioNote('batch')!
      assert.equal(retry.clips, batch.clips)
      confirmAudioNote('batch', retry)
    })
    assert.equal(audioNoteState('batch').ready, false)
  } finally { await view.unmount(); mic.restore() }
})

test('records past a minute, previews the entire WAV, and never restores over a newer note', async () => {
  const mic = fixture()
  const view = await mountNote('draft')
  try {
    const toggle = () => view.container.querySelector('button')!.click()
    await view.change(toggle)
    const track = mic.grant(0)
    await view.change(() => {})
    await view.change(countdown)
    await view.change(() => mic.contexts[0]!.frame(16_000 * 61 + 128, -0.5))
    assert.equal(track.readyState, 'live')
    assert.match(view.container.textContent, /1:01\.0/)
    await view.change(toggle)
    assert.equal(track.readyState, 'ended')
    assert.equal(audioNoteState('draft').ready, true)
    assert.equal(takeAudioNote('other'), undefined)
    assert.equal(mic.played.length, 0)
    await view.change(() => view.container.querySelector('button[aria-label="Play audio note"]')!.click())
    assert.equal(mic.played.length, 1)
    const wav = mic.played[0]!
    assert.equal(new DataView(wav).getInt16(44, true), -16384)
    assert.equal(new TextDecoder().decode(wav.slice(0, 4)), 'RIFF')
    assert.equal(new DataView(wav).getUint32(24, true), 16_000)
    assert.equal(new DataView(wav).getUint16(22, true), 1)
    let first: ReturnType<typeof takeAudioNote>
    await view.change(() => { first = takeAudioNote('draft') })
    assert.ok(first)
    assert.equal(soundPhase(`recording:${first.clips[0]!.id}`), 'still', 'a sent draft must release its preview')
    const pcm = Buffer.from(await first.clips[0]!.pcm.arrayBuffer())
    assert.equal(pcm.length, (16_000 * 61 + 128) * 2)
    assert.equal(wav.byteLength, pcm.length + 44)
    assert.equal(pcm.readInt16LE(0), -16_384)
    assert.equal(pcm.readInt16LE(pcm.length - 2), -16_384)
    assert.equal(audioNoteState('draft').sending, true)
    await view.change(toggle)
    assert.equal(mic.permissions.length, 1, 'sending locks new recordings for this target')
    await view.change(() => restoreAudioNote('draft', first!))
    assert.equal(audioNoteState('draft').ready, true)
    await view.change(() => {
      const retry = takeAudioNote('draft')
      assert.ok(retry)
      assert.equal(retry.clips, first!.clips)
      assert.notEqual(retry, first)
      confirmAudioNote('draft', retry)
    })
    await view.change(toggle)
    await view.change(() => { mic.grant(1) })
    await view.change(countdown)
    await view.change(() => mic.contexts.at(-1)!.frame(640, 0.5))
    await view.change(() => view.container.querySelector('button[aria-label="Stop audio note recording"]')!.click())
    await view.change(() => restoreAudioNote('draft', first!))
    let second: ReturnType<typeof takeAudioNote>
    await view.change(() => { second = takeAudioNote('draft') })
    assert.ok(second)
    assert.equal(Buffer.from(await second.clips[0]!.pcm.arrayBuffer()).readInt16LE(0), 16_384)
    await view.change(() => restoreAudioNote('draft', first!))
    assert.equal(audioNoteState('draft').ready, false, 'removing the newer preview does not resurrect the older send')
    await view.change(() => restoreAudioNote('draft', second!))
    await view.change(() => view.container.querySelector('button[aria-label="Remove audio note"]')!.click())
    assert.equal(takeAudioNote('draft'), undefined)
  } finally {
    await view.unmount()
    mic.restore()
  }
})

test('voice and dictation interrupt local capture; a host-home switch invalidates a taken note', async () => {
  const mic = fixture()
  const view = await mountNote('conflicts')
  const oldVoice = useVoice.getState()
  const oldDictation = useDictation.getState()
  const oldHome = hostStore.getState().home
  const toggle = () => view.container.querySelector('button')!.click()
  try {
    await view.change(() => { useVoice.setState({ open: true }); toggle() })
    assert.equal(mic.permissions.length, 0)
    await view.change(() => { useVoice.setState({ open: false }); toggle() })
    const first = mic.grant(0)
    await view.change(() => {})
    await view.change(() => useDictation.setState({ phase: 'starting' }))
    assert.equal(first.readyState, 'ended')
    await view.change(toggle)
    assert.equal(mic.permissions.length, 1)
    await view.change(() => { useDictation.setState({ phase: 'idle' }); toggle() })
    await view.change(() => { mic.grant(1) })
    await view.change(countdown)
    await view.change(() => mic.contexts[1]!.frame(640, 0.5))
    await view.change(toggle)
    let pcm: ReturnType<typeof takeAudioNote>
    await view.change(() => { pcm = takeAudioNote('conflicts') })
    assert.ok(pcm)
    await view.change(() => hostStore.setState({ home: '/audio-note-test-other-home' }))
    await view.change(toggle)
    await view.change(() => { mic.grant(2) })
    await view.change(countdown)
    await view.change(() => mic.contexts[2]!.frame(640, 0.5))
    await view.change(toggle)
    await view.change(() => { assert.ok(takeAudioNote('conflicts')) })
    await view.change(() => restoreAudioNote('conflicts', pcm!))
    assert.equal(audioNoteState('conflicts').sending, true, 'same samples, different owner: stale refusal must not restore')
    await view.change(() => confirmAudioNote('conflicts', pcm!))
    assert.equal(audioNoteState('conflicts').sending, true, 'stale acceptance must not clear the new send')
  } finally {
    await view.unmount()
    hostStore.setState({ home: oldHome })
    useVoice.setState(oldVoice, true)
    useDictation.setState(oldDictation, true)
    mic.restore()
  }
})
