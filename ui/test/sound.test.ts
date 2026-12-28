import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { inSoundQuietHours, readSoundQuietHours } from '#shared/protocol/ui-settings.ts'
import type { Bubble } from '../src/features/chat/bubble.ts'
import { bubbleCue, hopCue, reachCue } from '../src/features/sound/cues.ts'
import { playTones, type SoundContext } from '../src/features/sound/player.ts'
import { FADE_OUT, mayPlay, pitchCurve, SOUND_NAMES, soundLength, talkPitch, TALK_RANGE, tonesOf, type SoundName, type Tone } from '../src/features/sound/sounds.ts'

/** What a press on the page would call: the sound module listens for the user's first pointer or key press. */
const presses = new Map<string, () => void>()
const page = globalThis as { AudioContext?: unknown; addEventListener?: unknown; removeEventListener?: unknown }
page.addEventListener = (type: string, listener: () => void) => presses.set(type, listener)
page.removeEventListener = (type: string) => presses.delete(type)
// The settings store keeps its choices in the page's storage, which a test does not have.
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} } } })
after(() => {
  for (const key of ['window', 'AudioContext', 'addEventListener', 'removeEventListener']) Reflect.deleteProperty(globalThis, key)
})
const { useSettings } = await import('../src/features/settings/store.ts')
const { isSoundAllowed, play, previewSound } = await import('../src/features/sound/index.ts')
const { previewMountedSound } = await import('../src/features/settings/sound-preview.ts')
const { isSoundPreviewResult } = await import('hobkin/src/cli/sound-preview-contract.mjs')

/** The longest each sound may run, in seconds. Small sounds for a small creature, never an alert. */
const LONGEST: Record<SoundName, number> = { talk: 0.115, hop: 0.13, land: 0.11, pick: 0.1, tap: 0.06, chime: 1, cheer: 0.4, nudge: 0.6 }
/** The loudest any tone may get, and the babble much softer than that. */
const LOUDEST = 0.2
const TALK_LOUDEST = 0.08

type Event = [kind: 'set' | 'linear' | 'exponential', value: number, at: number]

/** A context that records what the player makes of a sound, in place of the page's audio. */
function fakeContext(currentTime = 2) {
  const param = () => {
    const events: Event[] = []
    return {
      events,
      setValueAtTime: (value: number, at: number) => events.push(['set', value, at]),
      linearRampToValueAtTime: (value: number, at: number) => events.push(['linear', value, at]),
      exponentialRampToValueAtTime: (value: number, at: number) => events.push(['exponential', value, at]),
    }
  }
  const destination = { connected: [] as unknown[], connect() {} }
  const oscillators: { type: string; frequency: ReturnType<typeof param>; connected: unknown[]; started: number | null; stopped: number | null }[] = []
  const gains: { gain: ReturnType<typeof param>; connected: unknown[] }[] = []
  const context = {
    state: 'running' as string,
    currentTime,
    destination,
    resumes: 0,
    resume: () => Promise.resolve(),
    close: () => Promise.resolve(),
    oscillators,
    gains,
    createOscillator() {
      const oscillator = {
        type: 'sine',
        frequency: param(),
        connected: [] as unknown[],
        started: null as number | null,
        stopped: null as number | null,
        connect: (to: unknown) => void oscillator.connected.push(to),
        start: (at: number) => void (oscillator.started = at),
        stop: (at: number) => void (oscillator.stopped = at),
      }
      oscillators.push(oscillator)
      return oscillator
    },
    createGain() {
      const gain = { gain: param(), connected: [] as unknown[], connect: (to: unknown) => void gain.connected.push(to) }
      gains.push(gain)
      return gain
    },
  }
  return context
}

/** A constructor the page would have as `AudioContext`, that hands out this one context. */
const contextClass = (context: object, made = { count: 0 }) =>
  function AudioContext() {
    made.count += 1
    return context
  }

test('every sound is short and quiet, and nothing in it runs before its start or below zero', () => {
  for (const name of SOUND_NAMES) {
    const tones = tonesOf(name, { word: 'hobkin' })
    assert.ok(tones.length > 0, name)
    assert.ok(soundLength(tones) <= LONGEST[name], `${name} lasts ${soundLength(tones)}s`)
    for (const tone of tones) {
      assert.ok(tone.peak > 0 && tone.peak <= (name === 'talk' ? TALK_LOUDEST : LOUDEST), `${name} peaks at ${tone.peak}`)
      assert.ok(tone.at >= 0 && tone.length > 0 && tone.from > 0 && tone.to > 0, name)
      // It rises from silence and has room to fade back to it, so it never clicks.
      assert.ok(tone.attack > 0 && tone.attack + FADE_OUT < tone.length, `${name} has room for its envelope`)
      const curve = pitchCurve(tone)
      assert.deepEqual([curve[0]![0], curve.at(-1)![0]], [0, tone.length], `${name}'s pitch runs from its start to its end`)
      assert.ok(curve.every(([at, hz], index) => hz > 0 && (index === 0 || at > curve[index - 1]![0])), `${name}'s pitch moves forward in time and stays above zero`)
    }
  }
})

/** The voiced part of a syllable: the tone that trills. */
const bodyOf = (word: string): Tone => tonesOf('talk', { word }).find((tone) => tone.trill)!

test('a babbled syllable rolls: a quick start, a trill of a few semitones, and a duller tail it settles into', () => {
  for (const word of ['a', 'hello', 'tomorrow', '']) {
    const tones = tonesOf('talk', { word })
    const body = bodyOf(word)
    const length = soundLength(tones)

    assert.ok(length >= 0.05 && length <= 0.11, `${JSON.stringify(word)} lasts ${length}s`)
    assert.ok(body.trill!.rate >= 18 && body.trill!.rate <= 26, `the "rr" trills ${body.trill!.rate} times a second`)
    assert.ok(body.trill!.depth >= 1 && body.trill!.depth <= 3, 'a few semitones wide')
    // The "t": the pitch falls into the word's own.
    assert.ok(body.onset!.ratio > 1 && body.onset!.length <= 0.02)
    const curve = pitchCurve(body)
    assert.ok(curve[0]![1] > curve[1]![1], 'it starts above and falls')
    // The trill goes up and down around the word's pitch, more than once.
    const turns = curve.slice(1, -1).filter(([, hz], index) => Math.sign(hz - curve[index]![1]) !== Math.sign(curve[index + 2]![1] - hz)).length
    assert.ok(turns >= 2, `${JSON.stringify(word)} turns ${turns} times`)
    // The "m": a duller wave that outlasts the voiced part, a little lower.
    const tail = tones.at(-1)!
    assert.equal(tail.wave, 'sine')
    assert.ok(tail.at + tail.length > body.at + body.length && tail.from < body.from)
  }
  assert.ok(soundLength(tonesOf('talk', { word: 'a' })) < soundLength(tonesOf('talk', { word: 'tomorrow' })), 'a longer word, a longer syllable')
  assert.deepEqual(bodyOf('hello').trill, bodyOf('Hello!').trill, 'the same word rolls the same way')
  // Called 45 ms apart, syllables run together into one mumble.
  assert.ok(soundLength(tonesOf('talk', { word: 'a' })) > 0.045)
})

test('a word babbles at its own pitch, the same every time, inside one pleasant range', () => {
  const words = ['hello', 'there', 'I', 'finished', 'the', 'review', 'and', 'it', 'looks', 'good', 'tomorrow', 'we', 'ship']
  const pitches = words.map(talkPitch)

  assert.deepEqual(words.map(talkPitch), pitches, 'the same word, the same pitch')
  assert.equal(new Set(pitches).size, words.length, 'different words, different pitches')
  assert.equal(talkPitch('Hello,'), talkPitch('hello'), 'capitals and punctuation do not change how a word sounds')
  for (const word of [...words, '', '   ', '…?!', '🦔', 'x'.repeat(500), 'naïve', '日本']) {
    const pitch = talkPitch(word)
    assert.ok(Number.isFinite(pitch) && pitch >= TALK_RANGE.low && pitch <= TALK_RANGE.high, `${JSON.stringify(word)} gives ${pitch}`)
  }
  // The syllable sits on the word's pitch and settles only a little from it.
  const body = bodyOf('hello')
  assert.equal(body.from, talkPitch('hello'))
  assert.ok(Math.abs(body.to / body.from - 1) <= 0.08)
  assert.ok(tonesOf('talk').length > 0, 'no word still babbles')
})

test('the player makes one oscillator and one gain for each tone, starts and stops each, and connects them to the speakers', () => {
  const context = fakeContext(2)
  const tones = tonesOf('chime')
  playTones(context as unknown as SoundContext, tones)

  assert.equal(context.oscillators.length, tones.length)
  assert.equal(context.gains.length, tones.length)
  tones.forEach((tone, index) => {
    const oscillator = context.oscillators[index]!
    const gain = context.gains[index]!
    assert.equal(oscillator.type, tone.wave)
    assert.deepEqual(oscillator.connected, [gain])
    assert.deepEqual(gain.connected, [context.destination])
    assert.ok(oscillator.started! >= context.currentTime + tone.at, 'never scheduled in the past')
    assert.ok(Math.abs(oscillator.stopped! - (oscillator.started! + tone.length)) < 1e-9)
    assert.deepEqual(oscillator.frequency.events[0], ['set', tone.from, oscillator.started])
    // The envelope starts and ends at silence, and its top is the tone's peak.
    const levels = gain.gain.events
    assert.deepEqual(levels[0], ['set', 0, oscillator.started])
    assert.equal(levels.at(-1)![1], 0)
    assert.ok(Math.abs(levels.at(-1)![2] - oscillator.stopped!) < 1e-9)
    assert.equal(Math.max(...levels.map(([, value]) => value)), tone.peak)
  })

  // A trilled syllable's pitch follows its curve, point by point, on the same clock.
  const babble = fakeContext(5)
  const syllable = tonesOf('talk', { word: 'hello' })
  playTones(babble as unknown as SoundContext, syllable)
  syllable.forEach((tone, index) => {
    const oscillator = babble.oscillators[index]!
    assert.deepEqual(
      oscillator.frequency.events.map(([, hz, at]) => [hz, Math.round((at - oscillator.started!) * 1e6) / 1e6]),
      pitchCurve(tone).map(([at, hz]) => [hz, Math.round(at * 1e6) / 1e6]),
    )
  })
})

test('a sound asked for again too soon is skipped, so notices that arrive together chime once, and babble keeps up', () => {
  assert.equal(mayPlay('chime', 1000, undefined), true)
  assert.equal(mayPlay('chime', 1400, 1000), false)
  assert.equal(mayPlay('chime', 3000, 1000), true)
  assert.equal(mayPlay('talk', 1045, 1000), true, 'one word every 45 ms')
})

test('a new line Hobkin says in its bubble babbles once, and what it is doing stays quiet', () => {
  const hello: Bubble = { kind: 'greeting', text: 'Hello again!' }
  const doing: Bubble = { kind: 'doing', text: "I'm thinking…" }

  assert.deepEqual(bubbleCue(doing, hello), { name: 'talk', detail: { word: 'Hello' } })
  assert.equal(bubbleCue(hello, { ...hello }), null)
  assert.equal(bubbleCue(null, doing), null)
  assert.equal(bubbleCue(doing, { kind: 'doing', text: "I'm writing…" }), null)
  assert.equal(bubbleCue(hello, null), null)
})

test('what cannot wait chimes, and what can wait a little nudges: one bell, softer and shorter than the chime', () => {
  assert.deepEqual([reachCue('chime'), reachCue('soft'), reachCue('cue')], [{ name: 'chime' }, { name: 'nudge' }, { name: 'nudge' }])
  const loudest = (name: SoundName) => Math.max(...tonesOf(name).map(({ peak }) => peak))
  assert.ok(loudest('nudge') < loudest('chime'))
  assert.ok(soundLength(tonesOf('nudge')) < soundLength(tonesOf('chime')))
})

test('Hobkin chirps once as its mood turns to one it hops in, and not while it holds still', () => {
  assert.deepEqual(hopCue('idle', 'happy', false), { name: 'hop' })
  assert.deepEqual(hopCue('thinking', 'celebrating', false), { name: 'hop' })
  assert.equal(hopCue('happy', 'happy', false), null)
  assert.equal(hopCue('happy', 'celebrating', false), null, 'already hopping')
  assert.equal(hopCue('happy', 'idle', false), null)
  assert.equal(hopCue('idle', 'happy', true), null, 'a face held still does not hop')
})

test('with sound off, or with no audio in the page, play makes nothing and never throws', () => {
  const made = { count: 0 }
  page.AudioContext = contextClass(fakeContext(), made)
  useSettings.getState().setSound(false)
  for (const name of SOUND_NAMES) assert.doesNotThrow(() => play(name, { word: 'hi' }))
  assert.doesNotThrow(() => presses.get('pointerdown')?.())
  assert.equal(made.count, 0, 'no context while sound is off')

  useSettings.getState().setSound(true)
  Reflect.deleteProperty(page, 'AudioContext')
  for (const name of SOUND_NAMES) assert.doesNotThrow(() => play(name))
  assert.doesNotThrow(() => presses.get('keydown')?.())
  page.AudioContext = function AudioContext() {
    throw Error('No audio device.')
  }
  assert.doesNotThrow(() => play('tap'))
  Reflect.deleteProperty(page, 'AudioContext')
})

test('explicit mounted Sound preview uses the native player, and handoff, off, quiet and inactive states stay silent', async () => {
  const made = { count: 0 }, sink = fakeContext()
  page.AudioContext = contextClass(sink, made)
  const original = useSettings.getState(), realNow = Date.now
  const monotonic = Object.getOwnPropertyDescriptor(performance, 'now')
  const bounds = { top: 0, left: 0, bottom: 50, right: 50, height: 50 }
  let mounted = true, visible = true, focused = true, clipped = false, duplicate = false, ambiguousOwner = false
  let activeElement: HTMLElement | null = null
  const root = { isConnected: true, parentElement: null, scrollTop: 0, get ownerDocument() { return doc }, querySelectorAll: () => [tile], getBoundingClientRect: () => bounds }
  const tile = { isConnected: true, parentElement: root, get ownerDocument() { return doc }, getAttribute: () => 'Sound', closest: (selector: string) => selector === '[data-settings-root]' ? root : null, getClientRects: () => [bounds], getBoundingClientRect: () => bounds, focus: () => { activeElement = tile as unknown as HTMLElement }, querySelectorAll: () => duplicate ? [button, button] : [button] }
  const button = { isConnected: true, parentElement: tile, disabled: false, closest: () => null, getClientRects: () => [bounds], getBoundingClientRect: () => clipped ? { top: 1000, bottom: 1050, right: 50, left: 0 } : bounds }
  const ownerNode = { querySelectorAll: () => [root] }
  const doc = { hidden: false, visibilityState: 'visible', hasFocus: () => focused, get activeElement() { return activeElement }, defaultView: { innerWidth: 100, innerHeight: 100, getComputedStyle: () => ({ opacity: visible ? '1' : '0' }) }, querySelector: () => mounted ? ownerNode : null, querySelectorAll: () => mounted ? ambiguousOwner ? [ownerNode, ownerNode] : [ownerNode] : [] } as unknown as Document
  const quiet = { enabled: true, start: '22:00', end: '08:00' }
  const setClock = (hour: number, minute = 0) => { Date.now = () => new Date(2026, 0, 12, hour, minute).getTime() }
  let tick = -100000
  const request = () => previewMountedSound(doc, new AbortController().signal)
  try {
    Object.defineProperty(performance, 'now', { configurable: true, value: () => tick })
    useSettings.setState({ sound: false, soundStyle: 'basic', soundQuietHours: quiet })
    setClock(9)
    assert.deepEqual(await request(), { cue: 'chime', outcome: 'muted', reason: 'disabled' })
    assert.equal(made.count, 0)
    useSettings.setState({ sound: true })
    assert.deepEqual(await request(), { cue: 'chime', outcome: 'awaiting-user', reason: 'audio-activation' })
    assert.equal(made.count, 0, 'request does not unlock or create audio')
    sink.state = 'suspended'
    presses.get('pointerdown')?.()
    assert.deepEqual(await request(), { cue: 'chime', outcome: 'awaiting-user', reason: 'audio-activation' })
    assert.equal(sink.oscillators.length, 0)
    sink.state = 'running'
    for (const hour of [22, 23, 0, 7]) {
      setClock(hour)
      assert.deepEqual(await request(), { cue: 'chime', outcome: 'muted', reason: 'quiet-hours' })
    }
    assert.equal(sink.oscillators.length, 0)
    setClock(8)
    assert.deepEqual(await request(), { cue: 'chime', outcome: 'played', reason: 'scheduled' })
    const n = tonesOf('chime').length
    assert.equal(sink.oscillators.length, n)
    assert.deepEqual(await request(), { cue: 'chime', outcome: 'blocked', reason: 'cooldown' })
    useSettings.setState({ soundStyle: 'lively' }); tick += 10000
    assert.deepEqual(await request(), { cue: 'hop', outcome: 'played', reason: 'scheduled' })
    assert.equal(sink.oscillators.length, n + tonesOf('hop').length)
    assert.equal(isSoundPreviewResult(previewSound()), true)
    assert.equal(isSoundPreviewResult({ cue: 'hop', outcome: 'played', reason: 'audio-activation' }), false)
    tick += 10000
    visible = false; assert.equal(await request(), undefined); visible = true
    focused = false; assert.equal(await request(), undefined); focused = true
    mounted = false; assert.equal(await request(), undefined); mounted = true
    clipped = true; assert.equal(await request(), undefined); clipped = false
    duplicate = true; assert.equal(await request(), undefined); duplicate = false
    ambiguousOwner = true; assert.equal(await request(), undefined); ambiguousOwner = false
    const aborted = new AbortController(); aborted.abort()
    assert.equal(await previewMountedSound(doc, aborted.signal), undefined)
    assert.equal(sink.oscillators.length, n + tonesOf('hop').length, 'no additional playback from rejected owner or aborted request')

    // The central renderer dispatcher applies only the explicit preview action. Ordinary
    // status/read and the separate open-settings control cannot play a preview.
    const { createUiDrive } = await import('../src/app/ui-drive.ts')
    const { applyLiveSettings } = await import('../src/features/settings/live-window.ts')
    const { focusMountedSettings } = await import('../src/features/settings/section-navigation.ts')
    const priorDoc = Object.getOwnPropertyDescriptor(globalThis, 'document')
    Object.defineProperty(globalThis, 'document', { configurable: true, value: doc })
    const owner = {}, observation = { screen: 'settings', routeKey: 'settings', owner, visible: true, focus: 'screen', overlay: null, selection: null, controls: [] } as const
    const drive = createUiDrive({
      observe: () => ({...observation, controls: []}), currentScreen: () => 'settings', currentRoute: () => 'settings', navigate: () => {}, subscribeView: () => () => {}, wait: async () => {},
      applyLiveSettings: async (action, signal) => action.kind === 'open-settings' ? focusMountedSettings(doc, action.section) ? { status: 'applied', section: action.section } : { status:'pending' } : applyLiveSettings(action, signal),
    })
    try {
      const count = sink.oscillators.length
      const state = await drive.run({kind:'state'}), read = await drive.run({kind:'read'}), open = await drive.run({kind:'open-settings',section:'sound'})
      const readSetting = await drive.run({kind:'read-setting',key:'sound'})
      assert.equal(readSetting.ok && readSetting.view.settings?.kind, 'read-setting')
      assert.equal(state.ok && Object.hasOwn(state.view, 'settings'), false)
      assert.equal(read.ok && Object.hasOwn(read.view, 'settings'), false)
      assert.equal(open.ok && open.view.settings?.status, 'applied')
      assert.equal(sink.oscillators.length, count)
      tick += 10000
      const played = await drive.run({kind:'sound-preview'})
      assert.deepEqual(played.ok && played.view.settings, {kind:'sound-preview',status:'applied',preview:{cue:'hop',outcome:'played',reason:'scheduled'}})
      assert.equal(sink.oscillators.length, count + tonesOf('hop').length)
    } finally {
      drive.dispose()
      if (priorDoc) Object.defineProperty(globalThis, 'document', priorDoc)
      else Reflect.deleteProperty(globalThis, 'document')
    }
  } finally {
    sink.state = 'closed'
    useSettings.setState(original, true)
    Date.now = realNow
    if (monotonic) Object.defineProperty(performance, 'now', monotonic)
    else Reflect.deleteProperty(performance, 'now')
  }
})

/** The context the sound module holds from the test before. */
let held = fakeContext()

test('basic plays alerts but skips interaction sounds; lively still requires focus for activity', () => {
  const context = (held = fakeContext())
  page.AudioContext = contextClass(context)
  useSettings.getState().setSound(true)
  useSettings.getState().setSoundStyle('basic')
  play('hop')
  play('talk')
  assert.equal(context.oscillators.length, 0)
  play('chime')
  play('nudge')
  assert.equal(context.oscillators.length, tonesOf('chime').length, 'nearby alert sounds do not stack')
  useSettings.getState().setSoundStyle('lively')
  const before = context.oscillators.length
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document')
  try {
    const doc = { visibilityState: 'visible', hasFocus: () => false }
    Object.defineProperty(globalThis, 'document', { configurable: true, value: doc })
    play('hop')
    assert.equal(context.oscillators.length, before)
    doc.hasFocus = () => true
    presses.get('keydown')!()
    assert.equal(context.oscillators.length, before, 'a user keystroke can unlock audio but must not play a sound')
    play('hop')
    assert.equal(context.oscillators.length, before + 1)
  } finally {
    if (original) Object.defineProperty(globalThis, 'document', original)
    else Reflect.deleteProperty(globalThis, 'document')
    held.state = 'closed'
  }
})

test('until the user presses something the page plays nothing, and a press lets sound start', async () => {
  // The Mac's web view starts audio suspended until the user does something.
  const context = (held = fakeContext())
  context.state = 'suspended'
  context.resume = () => {
    context.resumes += 1
    return new Promise(() => {})
  }
  page.AudioContext = contextClass(context)
  useSettings.getState().setSound(true)
  useSettings.getState().setSoundStyle('lively')

  play('pick')
  await new Promise((done) => setTimeout(done, 5))
  assert.equal(context.oscillators.length, 0, 'nothing waits to burst out later')
  presses.get('pointerdown')!()
  assert.ok(context.resumes >= 2, 'the press asks the page to start audio')

  context.state = 'running'
  play('tap')
  assert.equal(context.oscillators.length, tonesOf('tap').length)
})

test('a sound asked for in the press that starts audio still plays, when audio becomes available', async () => {
  const context = fakeContext()
  context.state = 'suspended'
  context.resume = async () => void (context.state = 'running')
  // The context before is gone, so the page makes a new one.
  held.state = 'closed'
  page.AudioContext = contextClass(context)

  play('cheer')
  await new Promise((done) => setTimeout(done, 5))
  assert.equal(context.oscillators.length, tonesOf('cheer').length)
  context.state = 'closed'
  useSettings.getState().setSound(false)
})

test('quiet hours mute both overnight and daytime windows and never mute when disabled or empty', () => {
  const at = (h: number, m: number) => new Date(2026, 11, 6, h, m, 0)
  const overnight = readSoundQuietHours({ enabled: true, start: '22:00', end: '08:00' })
  assert.equal(inSoundQuietHours(overnight, at(21, 59)), false)
  assert.equal(inSoundQuietHours(overnight, at(22, 0)), true)
  assert.equal(inSoundQuietHours(overnight, at(2, 30)), true)
  assert.equal(inSoundQuietHours(overnight, at(7, 59)), true)
  assert.equal(inSoundQuietHours(overnight, at(8, 0)), false)

  const daytime = readSoundQuietHours({ enabled: true, start: '13:00', end: '15:00' })
  assert.equal(inSoundQuietHours(daytime, at(12, 59)), false)
  assert.equal(inSoundQuietHours(daytime, at(13, 0)), true)
  assert.equal(inSoundQuietHours(daytime, at(14, 59)), true)
  assert.equal(inSoundQuietHours(daytime, at(15, 0)), false)

  assert.equal(inSoundQuietHours({ enabled: true, start: '22:00', end: '22:00' }, at(22, 0)), false)
  assert.equal(inSoundQuietHours({ enabled: false, start: '22:00', end: '08:00' }, at(23, 0)), false)

  assert.equal(isSoundAllowed('chime', { sound: true, soundStyle: 'basic', soundQuietHours: overnight }, at(23, 15)), false)
  assert.equal(isSoundAllowed('chime', { sound: true, soundStyle: 'basic', soundQuietHours: overnight }, at(9, 0)), true)
  assert.equal(isSoundAllowed('hop', { sound: true, soundStyle: 'lively', soundQuietHours: overnight }, at(1, 0)), false)
})

test('native chat pet reacts to a human click without playing sound in quiet hours or with sound off', async () => {
  const { mountView } = await import('./view-draws.ts')
  const { createElement } = await import('react')
  const { ChatAvatar } = await import('../src/features/chat/ChatAvatar.tsx')
  const settings = useSettings.getState()
  const context = fakeContext(); page.AudioContext = contextClass(context)
  const now = new Date(), start = new Date(now.valueOf()-60_000), end = new Date(now.valueOf()+60_000)
  const clock = (d:Date) => `${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`
  try {
    useSettings.setState({pet:'ears',sound:true,soundStyle:'lively',soundQuietHours:{enabled:true,start:clock(start),end:clock(end)}})
    const view=await mountView(()=>createElement(ChatAvatar,{typing:false,followWithin:{current:null}}))
    try {
      const pet=view.container.firstChild!
      assert.ok('data-chat-pet' in pet.attributes)
      assert.equal(context.oscillators.length,0)
      await view.change(()=>pet.click())
      assert.equal(pet.firstChild?.attributes['data-mood'],'surprised')
      assert.equal(context.oscillators.length,0)
      await view.change(()=>useSettings.setState({sound:false}))
      await view.change(()=>pet.click())
      assert.equal(pet.firstChild?.attributes['data-mood'],'wink')
      assert.equal(context.oscillators.length,0)
    }finally{await view.unmount()}
  }finally{useSettings.setState(settings,true);Reflect.deleteProperty(page,'AudioContext')}
})

test('the setup character is audible on first run and with Basic, but Quiet and closing still win', async () => {
  const before = useSettings.getState()
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '' } })
  const { useSetup } = await import('../src/features/onboarding/store.ts')
  const { playStory, chooseStorySound, wakeCharacter } = await import('../src/features/onboarding/sound.ts')
  const initial = useSetup.getState()
  const context = fakeContext()
  const originalClock = Object.getOwnPropertyDescriptor(performance, 'now')
  let tick = 1_000_000
  try {
    Object.defineProperty(performance, 'now', { configurable: true, value: () => tick += 1000 })
    page.AudioContext = contextClass(context)
    useSettings.setState({ sound: false, soundStyle: 'basic', soundQuietHours: { enabled: false, start: '00:00', end: '23:59' } })
    useSetup.getState().openSetup()
    context.state = 'suspended'
    context.resume = async () => void (context.state = 'running')
    wakeCharacter()
    assert.equal(context.state, 'running')
    playStory('talk', { word: 'Hello' })
    assert.equal(context.oscillators.length, tonesOf('talk', { word: 'Hello' }).length)
    assert.equal(useSettings.getState().sound, false, 'a greeting does not change the saved preference')
    const greeting = context.oscillators.length
    chooseStorySound(false)
    playStory('hop')
    assert.equal(context.oscillators.length, greeting, 'Quiet takes effect before the choice animation ends')
    chooseStorySound(true)
    assert.equal(useSettings.getState().soundStyle, 'basic')
    assert.equal(context.oscillators.length, greeting + tonesOf('cheer').length)
    playStory('hop')
    const heard = context.oscillators.length
    assert.equal(heard, greeting + tonesOf('cheer').length + tonesOf('hop').length)
    play('talk')
    assert.equal(context.oscillators.length, heard, 'unrelated activity is still Basic')
    const now = new Date()
    const clock = (offset: number) => String((now.getHours() + 24 + offset) % 24).padStart(2, '0') + ':00'
    useSettings.setState({ soundQuietHours: { enabled: true, start: clock(-1), end: clock(1) } })
    playStory('talk')
    assert.equal(context.oscillators.length, heard, 'quiet hours still apply')
    useSettings.setState({ soundQuietHours: before.soundQuietHours })
    context.state = 'suspended'
    let resume!: () => void
    context.resume = () => new Promise<void>(done => { resume = done })
    Object.defineProperty(performance, 'now', { configurable: true, value: () => tick })
    playStory('land')
    useSetup.getState().openSetup()
    context.state = 'running'
    resume()
    await Promise.resolve()
    useSetup.setState({ open: false })
    playStory('talk')
    assert.equal(context.oscillators.length, heard, 'late audio is not played into a later setup or after close')
  } finally {
    context.state = 'closed'
    Reflect.deleteProperty(page, 'AudioContext')
    useSetup.setState(initial)
    useSettings.setState(before)
    if (originalClock) Object.defineProperty(performance, 'now', originalClock)
    else Reflect.deleteProperty(performance, 'now')
    if (location) Object.defineProperty(globalThis, 'location', location)
    else Reflect.deleteProperty(globalThis, 'location')
  }
})
