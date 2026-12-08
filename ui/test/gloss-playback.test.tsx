import assert from 'node:assert/strict'
import { test } from 'node:test'
import { act, type ComponentProps, type ReactNode, type RefObject } from 'react'
import type { Gloss } from '#shared/protocol/replies.ts'
import { RESTART_NEEDED } from '../src/lib/host/refusal.ts'
import { mountView, readViews } from './view-draws.ts'

interface PopoverDetails {
  reason?: string
  isCanceled?: boolean
  cancel: () => void
}

interface PopoverRecord {
  open: boolean
  onOpenChange?: (next: boolean, details: PopoverDetails) => void
  actionsRef?: RefObject<{ close: () => void; unmount: () => void } | null>
  closedImperatively: number
}

const popovers: PopoverRecord[] = []
const triggerClicks: Array<((event: Record<string, unknown>) => void) | undefined> = []
const requests: Array<[string, unknown]> = []
let commandHandler: (name: string, args: unknown) => Promise<unknown> = async (name, args) => {
  requests.push([name, args])
  if (name === 'replies.play') return { played: false }
  if (name === 'replies.stop') return { stopped: true }
  return { audio: 'AA==' }
}

readViews({
  'components/ui/popover.tsx': {
    Popover: ({
      open = false,
      onOpenChange,
      actionsRef,
      children,
    }: {
      open?: boolean
      onOpenChange?: (next: boolean, details: PopoverDetails) => void
      actionsRef?: RefObject<{ close: () => void; unmount: () => void } | null>
      children?: ReactNode
    }) => {
      const record: PopoverRecord = { open, onOpenChange, actionsRef, closedImperatively: 0 }
      if (actionsRef) {
        actionsRef.current = {
          close: () => {
            record.closedImperatively++
            onOpenChange?.(false, { reason: 'imperative-action', cancel() {} })
          },
          unmount: () => {},
        }
      }
      popovers.push(record)
      return children ?? null
    },
    PopoverTrigger: ({ children, onClick, ...props }: ComponentProps<'span'> & Record<string, unknown>) => {
      triggerClicks.push(onClick as ((event: Record<string, unknown>) => void) | undefined)
      return <span data-sound={props['data-sound'] as string | undefined} onClick={onClick}>{children}</span>
    },
    PopoverContent: ({ children }: { children?: ReactNode }) => <div data-part="gloss-card">{children}</div>,
  },
  'components/ui/button.tsx': {
    Button: ({ children, onClick, ...props }: ComponentProps<'button'>) => (
      <button type="button" aria-label={props['aria-label']} onClick={onClick}>{children}</button>
    ),
  },
  'lib/host/client.ts': { runCommand: async (name: string, args: unknown) => commandHandler(name, args) },
})

const { GlossWord } = await import('../src/features/chat/GlossWord.tsx')
const { shouldResistGlossClose, stopPlaying } = await import('../src/features/chat/gloss-playback.ts')

function details(reason: string): PopoverDetails {
  const value: PopoverDetails = {
    reason,
    isCanceled: false,
    cancel() {
      value.isCanceled = true
    },
  }
  return value
}

test('clicking a swapped phrase plays natively through the host and stops on click, while corrections and silent phrases stay quiet', async () => {
  requests.length = 0
  popovers.length = 0
  triggerClicks.length = 0
  const previousHandler = commandHandler
  commandHandler = async (name, args) => {
    requests.push([name, args])
    if (name === 'replies.play') return { played: true, durationMs: 400 }
    if (name === 'replies.stop') return { stopped: true }
    throw new Error(`unexpected command ${name}`)
  }

  const phrase: Gloss = { kind: 'gloss', by: 'french', from: 'French', text: 'the snow', shown: 'la neige', note: 'the snow', lang: 'fr-CA', say: true }
  const view = await mountView(() => <>
    <GlossWord gloss={phrase}>{phrase.shown}</GlossWord>
    <GlossWord gloss={{ ...phrase, kind: 'fix' }}>{phrase.text}</GlossWord>
    <GlossWord gloss={{ ...phrase, say: false }}>{phrase.shown}</GlossWord>
  </>)
  try {
    const [spoken, , fix, , silent] = view.container.childNodes
    await view.change(() => { fix!.click(); silent!.click() })
    assert.equal(requests.length, 0)

    await view.change(() => spoken!.click())
    assert.deepEqual(requests, [['replies.play', { by: 'french', text: 'la neige', lang: 'fr-CA' }]])
    assert.equal(spoken!.attributes['data-sound'], 'playing')

    // Clicking again stops native playback through the host.
    await view.change(() => spoken!.click())
    assert.deepEqual(requests, [
      ['replies.play', { by: 'french', text: 'la neige', lang: 'fr-CA' }],
      ['replies.stop', undefined],
    ])
    assert.equal(spoken!.attributes['data-sound'], 'still')
  } finally {
    await view.change(() => stopPlaying())
    commandHandler = previousHandler
    await view.unmount()
  }
})

test('falls back to Web Audio when native playback is unavailable or host is older, and surfaces synthesis errors directly', async () => {
  requests.length = 0
  popovers.length = 0
  let contexts = 0
  let starts = 0
  let stops = 0
  let closes = 0
  const original = globalThis.AudioContext
  const previousHandler = commandHandler
  class TestAudio {
    state: AudioContextState = 'suspended'
    constructor() {
      contexts++
    }
    async resume() {
      this.state = 'running'
    }
    async decodeAudioData() {
      return {}
    }
    createBufferSource() {
      return {
        connect() {},
        start() { starts++ },
        stop() { stops++ },
        disconnect() {},
      }
    }
    async close() {
      closes++
      this.state = 'closed'
    }
  }
  let playMode: 'older-host' | 'disabled' | 'error' = 'older-host'
  commandHandler = async (name, args) => {
    requests.push([name, args])
    if (name === 'replies.play') {
      if (playMode === 'older-host') throw new Error(RESTART_NEEDED)
      if (playMode === 'error') throw new Error('No French voice is installed.')
      return { played: false }
    }
    return { audio: 'AA==' }
  }
  const phrase: Gloss = { kind: 'gloss', by: 'french', from: 'French', text: 'the rain', shown: 'la pluie', note: 'the rain', lang: 'fr-CA', say: true }
  Reflect.set(globalThis, 'AudioContext', TestAudio)
  const view = await mountView(() => <GlossWord gloss={phrase}>{phrase.shown}</GlossWord>)
  try {
    const trigger = view.container.childNodes[0]!
    await view.change(() => trigger.click())
    assert.deepEqual(requests, [
      ['replies.play', { by: 'french', text: 'la pluie', lang: 'fr-CA' }],
      ['replies.say', { by: 'french', text: 'la pluie', lang: 'fr-CA' }],
    ])
    assert.equal(contexts, 1)
    assert.equal(starts, 1)
    assert.equal(trigger.attributes['data-sound'], 'playing')

    await view.change(() => trigger.click())
    assert.equal(stops, 1)
    assert.equal(closes, 0)
    assert.equal(trigger.attributes['data-sound'], 'still')

    // Second fallback play (when host reports played:false) reuses the warm AudioContext and cached bytes.
    playMode = 'disabled'
    requests.length = 0
    await view.change(() => trigger.click())
    assert.deepEqual(requests, [['replies.play', { by: 'french', text: 'la pluie', lang: 'fr-CA' }]])
    assert.equal(contexts, 1)
    assert.equal(starts, 2)
    await view.change(() => trigger.click())

    // Real synthesis errors from replies.play surface in the card without falling back to replies.say.
    playMode = 'error'
    requests.length = 0
    await view.change(() => trigger.click())
    assert.deepEqual(requests, [['replies.play', { by: 'french', text: 'la pluie', lang: 'fr-CA' }]])
    assert.equal(trigger.attributes['data-sound'], 'still')
    assert.ok(view.container.textContent.includes('No French voice is installed.'))
  } finally {
    await view.change(() => stopPlaying())
    commandHandler = previousHandler
    await view.unmount()
    if (original) globalThis.AudioContext = original
    else Reflect.deleteProperty(globalThis, 'AudioContext')
  }
})

test('resumes an AudioContext suspended during synthesis and keeps playback state across remounts', async () => {
  requests.length = 0
  popovers.length = 0
  let resumes = 0
  let starts = 0
  let stops = 0
  let finishAudio: (() => void) | null = null
  let resolveAudio!: (value: { audio: string }) => void
  const pending = new Promise<{ audio: string }>((resolve) => {
    resolveAudio = resolve
  })
  const original = globalThis.AudioContext
  const previousHandler = commandHandler
  let activeContext: TestAudio | null = null
  class TestAudio {
    state: AudioContextState = 'suspended'
    constructor() {
      activeContext = this
    }
    async resume() {
      resumes++
      this.state = 'running'
    }
    async decodeAudioData() {
      return {}
    }
    createBufferSource() {
      const source = {
        onended: null as (() => void) | null,
        connect() {},
        start() {
          assert.equal(activeContext?.state, 'running')
          starts++
          finishAudio = () => source.onended?.()
        },
        stop() { stops++ },
        disconnect() {},
      }
      return source
    }
  }
  commandHandler = async (name, args) => {
    requests.push([name, args])
    if (name === 'replies.play') return { played: false }
    return pending
  }
  const phrase: Gloss = { kind: 'gloss', by: 'french', from: 'French', text: 'rotten luck', shown: 'pas de chance', note: 'rotten luck', lang: 'fr-CA', say: true }
  Reflect.set(globalThis, 'AudioContext', TestAudio)
  let mounted = true
  const view = await mountView(() => (mounted ? <GlossWord gloss={phrase}>{phrase.shown}</GlossWord> : null))
  try {
    const trigger = view.container.childNodes[0]!
    await view.change(() => trigger.click())
    assert.equal(trigger.attributes['data-sound'], 'loading')
    assert.equal(resumes, 1)

    // Simulate a remount (e.g. turn handoff from live step to finished answer) while synthesis is in flight.
    await view.change(() => { mounted = false })
    await view.change(() => { mounted = true })
    const remounted = view.container.childNodes[0]!
    assert.equal(remounted.attributes['data-sound'], 'loading')

    // Simulate WebKit suspending the context during the async host round-trip.
    activeContext!.state = 'suspended'
    await act(async () => {
      resolveAudio({ audio: 'AA==' })
      await pending
    })
    assert.equal(resumes, 2)
    assert.equal(starts, 1)
    assert.equal(remounted.attributes['data-sound'], 'playing')

    // Natural end settles the remounted word back to still without double-stopping.
    await view.change(() => finishAudio?.())
    assert.equal(stops, 1)
    assert.equal(remounted.attributes['data-sound'], 'still')
  } finally {
    await view.change(() => stopPlaying())
    commandHandler = previousHandler
    await view.unmount()
    if (original) globalThis.AudioContext = original
    else Reflect.deleteProperty(globalThis, 'AudioContext')
  }
})

test('an open gloss card resists hover and trigger-click closes during playback, and closes after playback ends once left', async () => {
  assert.equal(shouldResistGlossClose('trigger-hover', { sound: 'loading', hasError: false, playInline: true, hovered: false }), true)
  assert.equal(shouldResistGlossClose('trigger-hover', { sound: 'playing', hasError: false, playInline: true, hovered: false }), true)
  assert.equal(shouldResistGlossClose('trigger-hover', { sound: 'still', hasError: true, playInline: true, hovered: false }), true)
  assert.equal(shouldResistGlossClose('trigger-hover', { sound: 'still', hasError: false, playInline: true, hovered: true }), true)
  assert.equal(shouldResistGlossClose('trigger-hover', { sound: 'still', hasError: false, playInline: true, hovered: false }), false)
  assert.equal(shouldResistGlossClose('trigger-press', { sound: 'still', hasError: false, playInline: true, hovered: false }), true)
  assert.equal(shouldResistGlossClose('trigger-press', { sound: 'still', hasError: false, playInline: false, hovered: false }), false)
  assert.equal(shouldResistGlossClose('escape-key', { sound: 'playing', hasError: true, playInline: true, hovered: true }), false)
  assert.equal(shouldResistGlossClose('outside-press', { sound: 'playing', hasError: true, playInline: true, hovered: true }), false)

  requests.length = 0
  popovers.length = 0
  triggerClicks.length = 0
  let finishAudio: (() => void) | null = null
  const original = globalThis.AudioContext
  const previousHandler = commandHandler
  commandHandler = async (name, args) => {
    requests.push([name, args])
    if (name === 'replies.play') return { played: false }
    return { audio: 'AA==' }
  }
  class TestAudio {
    state: AudioContextState = 'running'
    async resume() {}
    async decodeAudioData() { return {} }
    createBufferSource() {
      const source = {
        onended: null as (() => void) | null,
        connect() {},
        start() { finishAudio = () => source.onended?.() },
        stop() {},
        disconnect() {},
      }
      return source
    }
  }
  const phrase: Gloss = { kind: 'gloss', by: 'french', from: 'French', text: 'bad luck', shown: 'malchance', note: 'bad luck', lang: 'fr-CA', say: true }
  Reflect.set(globalThis, 'AudioContext', TestAudio)
  const view = await mountView(() => <GlossWord gloss={phrase}>{phrase.shown}</GlossWord>)
  try {
    const latest = () => popovers.at(-1)!
    // Hover opens the card.
    await view.change(() => latest().onOpenChange?.(true, details('trigger-hover')))
    assert.equal(latest().open, true)

    // Pointer-clicking a spoken phrase calls preventBaseUIHandler so PopoverTrigger's click toggle never closes the card.
    let prevented = false
    await view.change(() => triggerClicks.at(-1)?.({
      detail: 1,
      currentTarget: { ownerDocument: { getSelection: () => ({ isCollapsed: true }) } },
      preventBaseUIHandler() { prevented = true },
    }))
    assert.equal(prevented, true)
    const pressClose = details('trigger-press')
    await view.change(() => latest().onOpenChange?.(false, pressClose))
    assert.equal(pressClose.isCanceled, true)
    assert.equal(latest().open, true)

    // A hover-leave while playing is canceled so the card stays up.
    const hoverClose = details('trigger-hover')
    await view.change(() => latest().onOpenChange?.(false, hoverClose))
    assert.equal(hoverClose.isCanceled, true)
    assert.equal(latest().open, true)

    // Explicit Escape still closes immediately even while playing.
    const escapeClose = details('escape-key')
    await view.change(() => latest().onOpenChange?.(false, escapeClose))
    assert.equal(escapeClose.isCanceled, false)
    assert.equal(latest().open, false)

    // Re-open while still playing, resist a hover-leave, then finish audio -> card closes after grace delay.
    await view.change(() => latest().onOpenChange?.(true, details('trigger-hover')))
    const hoverAgain = details('trigger-hover')
    await view.change(() => latest().onOpenChange?.(false, hoverAgain))
    assert.equal(hoverAgain.isCanceled, true)
    assert.equal(latest().open, true)
    await view.change(() => finishAudio?.())
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 320))
    })
    assert.equal(latest().open, false)
  } finally {
    await view.change(() => stopPlaying())
    commandHandler = previousHandler
    await view.unmount()
    if (original) globalThis.AudioContext = original
    else Reflect.deleteProperty(globalThis, 'AudioContext')
  }
})
