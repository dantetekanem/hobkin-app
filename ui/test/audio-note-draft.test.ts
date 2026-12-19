import assert from 'node:assert/strict'
import { resolveObjectURL } from 'node:buffer'
import { test } from 'node:test'
import { createElement } from 'react'
import { AudioNoteDraft } from '../src/features/voice/AudioNoteDraft.tsx'
import { useView } from '../src/app/view-store.ts'
import { toggleAudioShortcut, useAudioNote } from '../src/features/voice/audio-note.ts'
import { audioNoteState, confirmAudioNote, restoreAudioNote, takeAudioNote } from '../src/features/voice/audio-note-state.ts'
import { useDictation } from '../src/features/voice/dictation-window.ts'
import { useVoice } from '../src/features/voice/store.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { mountView } from './view-draws.ts'

const node = () => ({ connect() {}, disconnect() {}, gain: { value: 1 } })

function fixture(worklet = false) {
  let loads = 0
  let port: { onmessage?: (event: { data: ArrayBuffer }) => void } | undefined
  const contexts: Context[] = []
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
    audioWorklet = worklet ? { async addModule() { loads++ } } : undefined
    state = 'running'
    currentTime = 0
    sampleRate = 16_000
    destination = node()
    processor = { ...node(), onaudioprocess: null as ((e: { inputBuffer: { getChannelData(): Float32Array } }) => void) | null }
    constructor() { super(); contexts.push(this) }
    async close() { this.state = 'closed' }
    createGain = node
    createAnalyser = node
    createMediaStreamSource = node
    createScriptProcessor() { return this.processor }
    frame(count: number, level: number) {
      this.processor.onaudioprocess?.({ inputBuffer: { getChannelData: () => new Float32Array(count).fill(level) } })
      this.currentTime += count / this.sampleRate
    }
  }
  const page = Object.assign(new EventTarget(), { hidden: false })
  const restore = Object.entries({
    document: page,
    AudioContext: Context,
    AudioWorkletNode: class {
      port = (port = {})
      connect() {}
      disconnect() {}
    },
    MutationObserver: Observer,
    navigator: { mediaDevices: { getUserMedia: (request: MediaStreamConstraints) => new Promise(resolve => { constraints.push(request); permissions.push(resolve) }) } },
  }).map(([key, value]) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    return () => { if (previous) Object.defineProperty(globalThis, key, previous); else Reflect.deleteProperty(globalThis, key) }
  })
  return {
    contexts, page, permissions, constraints,
    loads: () => loads,
    post: (samples: number[]) => port!.onmessage!({ data: new Int16Array(samples).buffer }),
    notifyMutations: () => mutationCallbacks.forEach(callback => callback()),
    grant(index: number) {
      const track = Object.assign(new EventTarget(), { readyState: 'live', stop() { track.readyState = 'ended' } })
      permissions[index]!({ getTracks: () => [track], getAudioTracks: () => [track] })
      return track
    },
    restore: () => restore.forEach(off => off()),
  }
}

function mountNote(target: string) {
  function Composer() {
    const note = useAudioNote(target)
    return createElement('div', null,
      createElement('button', { onClick: note.toggle }, 'Toggle'),
      createElement('textarea', { 'data-dictation': target }),
      createElement(AudioNoteDraft, { target }),
    )
  }
  return mountView(() => createElement(Composer))
}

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
    assert.match(view.container.textContent, /starting microphone/i)
    const track = mic.grant(0)
    await view.change(() => {})
    assert.match(view.container.textContent, /starting microphone/i)
    await view.change(() => mic.contexts[0]!.frame(640, 0))
    assert.match(view.container.textContent, /Recording audio note/)
    await view.change(() => { assert.equal(toggleAudioShortcut(target), true) })
    assert.equal(track.readyState, 'ended')
    assert.ok(view.container.querySelector('audio'))
    assert.equal(mic.permissions.length, 1)
    await view.change(() => view.container.querySelector('button[aria-label="Remove audio note"]')!.click())
  } finally {
    useView.setState(previous, true)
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
    assert.match(first.container.textContent, /starting microphone/i)
    await first.unmount()
    assert.equal(audioNoteState('first').recording, false)
    second = await mountNote('second')
    await second.change(() => second!.container.querySelector('button')!.click())
    const late = mic.grant(0)
    const live = mic.grant(1)
    await second.change(() => {})
    assert.equal(late.readyState, 'ended')
    assert.equal(live.readyState, 'live')
    await second.change(() => mic.contexts[1]!.frame(640, 0))
    assert.match(second.container.textContent, /recording audio note/i)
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

test('worklet setup overlaps permission and a first-frame stop keeps even a silent recording', async () => {
  const mic = fixture(true)
  const view = await mountNote('short')
  try {
    const toggle = () => view.container.querySelector('button')!.click()
    await view.change(toggle)
    assert.equal(mic.loads(), 1)
    await view.change(() => { mic.grant(0) })
    await view.change(() => { mic.post([0, 0]); toggle() })
    await view.change(() => {
      const note = takeAudioNote('short')!
      assert.deepEqual(Buffer.from(note.pcm, 'base64'), Buffer.alloc(4))
      confirmAudioNote('short', note)
    })
    assert.equal(mic.loads(), 1)
  } finally {
    await view.unmount()
    mic.restore()
  }
})

test('first frames, including silence and a quiet onset, survive an unfinished audio context resume', async () => {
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
    await view.change(() => context.frame(640, 0))
    assert.match(view.container.textContent, /Recording audio note/)
    await view.change(() => context.frame(640, 1 / 16384))
    resume()
    await view.change(() => {})
    await view.change(() => context.frame(640, 0.5))
    await view.change(() => view.container.querySelector('button')!.click())
    assert.equal(track.readyState, 'ended')
    await view.change(() => {
      const note = takeAudioNote('early')!
      const samples = Buffer.from(note.pcm, 'base64')
      assert.equal(samples.length, 3 * 1280)
      assert.equal(samples.readInt16LE(0), 0)
      assert.equal(samples.readInt16LE(1280), 2)
      assert.equal(samples.readInt16LE(2560), 16384)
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

test('records bounded little-endian PCM, previews a local WAV, and never restores over a newer note', async () => {
  const mic = fixture()
  const view = await mountNote('draft')
  try {
    const toggle = () => view.container.querySelector('button')!.click()
    await view.change(toggle)
    const track = mic.grant(0)
    await view.change(() => {})
    await view.change(() => mic.contexts[0]!.frame(16_000 * 30 + 128, -0.5))
    assert.equal(track.readyState, 'ended')
    assert.equal(audioNoteState('draft').ready, true)
    assert.equal(takeAudioNote('other'), undefined)
    const src = view.container.querySelector('audio')!.getAttribute('src')!
    assert.match(src, /^blob:/)
    const wav = await resolveObjectURL(src)!.arrayBuffer()
    assert.equal(new TextDecoder().decode(wav.slice(0, 4)), 'RIFF')
    assert.equal(new DataView(wav).getUint32(24, true), 16_000)
    assert.equal(new DataView(wav).getUint16(22, true), 1)
    let first: ReturnType<typeof takeAudioNote>
    await view.change(() => { first = takeAudioNote('draft') })
    assert.ok(first)
    const pcm = Buffer.from(first.pcm, 'base64')
    assert.equal(pcm.length, 16_000 * 30 * 2)
    assert.equal(pcm.readInt16LE(0), -16_384)
    assert.equal(pcm.readInt16LE(pcm.length - 2), -16_384)
    assert.equal(resolveObjectURL(src), undefined)
    assert.equal(audioNoteState('draft').sending, true)
    await view.change(toggle)
    assert.equal(mic.permissions.length, 1, 'sending locks new recordings for this target')
    await view.change(() => restoreAudioNote('draft', first!))
    assert.equal(audioNoteState('draft').ready, true)
    await view.change(() => {
      const retry = takeAudioNote('draft')
      assert.ok(retry)
      assert.equal(retry.pcm, first!.pcm)
      assert.notEqual(retry, first)
      confirmAudioNote('draft', retry)
    })
    await view.change(toggle)
    await view.change(() => { mic.grant(1) })
    await view.change(() => mic.contexts[1]!.frame(640, 0.5))
    await view.change(() => view.container.querySelector('button[aria-label="Stop audio note recording"]')!.click())
    await view.change(() => restoreAudioNote('draft', first!))
    let second: ReturnType<typeof takeAudioNote>
    await view.change(() => { second = takeAudioNote('draft') })
    assert.ok(second)
    assert.equal(Buffer.from(second.pcm, 'base64').readInt16LE(0), 16_384)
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
    await view.change(() => mic.contexts[1]!.frame(640, 0.5))
    await view.change(toggle)
    let pcm: ReturnType<typeof takeAudioNote>
    await view.change(() => { pcm = takeAudioNote('conflicts') })
    assert.ok(pcm)
    await view.change(() => hostStore.setState({ home: '/audio-note-test-other-home' }))
    await view.change(toggle)
    await view.change(() => { mic.grant(2) })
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
