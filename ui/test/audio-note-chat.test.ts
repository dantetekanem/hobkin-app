import { afterAll, spyOn, test } from 'bun:test'
import { createElement } from 'react'
import { mountView } from './view-draws.ts'
import { AudioNotePlayback } from '../src/features/voice/AudioNotePlayback.tsx'
import assert from 'node:assert/strict'
import { checkArguments, commandDefinition } from '#shared/commands/registry.ts'
import { audioNoteMessage, splitAudioNote } from '#shared/protocol/audio-note.ts'
import { buildConversation } from '../src/features/chat/conversation.ts'
import { resolveKey, type KeyContext } from '../src/app/key-map.ts'
import { sendAudioMessage } from '../src/features/voice/audio-message.ts'

// Don't let later stores bind persistence to mountView's partial browser window.
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
afterAll(() => {
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
  else Reflect.deleteProperty(globalThis, 'window')
})

const id = '33cb42bc-50a8-4058-8f50-da93a349caf0'
const note = { id, file: '/local/input.wav', durationMs: 200, peakDb: -10, firstSignalMs: 0, regionsMs: [] }

test('main chat sends an audio-only draft, but not during capture or on a failed local save', async () => {
  const { canSendDraft } = await import('../src/features/chat/chat-store.ts')
  assert.equal(canSendDraft({ text: '', attachments: [], hasAudio: true }), true)
  assert.equal(canSendDraft({ text: '', attachments: [] }), false)
  const { useChat } = await import('../src/features/chat/chat-store.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  const audio = await import('../src/features/voice/audio-note-state.ts')
  const host = hostStore.getState(), chat = useChat.getState()
  const command = spyOn(HostConnection.prototype, 'command')
    .mockRejectedValueOnce(Error('No connection'))
    .mockResolvedValueOnce(note)
    .mockResolvedValueOnce({ id: 'sent', queued: false })
  const original = audio.snapshot('main')
  const clips = [{ id, pcm: new Blob([new Uint8Array(2)]) }]
  try {
    hostStore.setState({ link: 'open' })
    audio.publish('main', { phase: 'recording' })
    assert.equal(await chat.send(), false)
    assert.equal(command.mock.calls.length, 0)
    audio.publish('main', { phase: 'ready', clips })
    assert.equal(await chat.send(), false)
    assert.deepEqual(command.mock.calls, [['voice.saveRecording', { data: 'AAA=' }]])
    assert.deepEqual(audio.snapshot('main'), { phase: 'ready', clips })
    assert.equal(await chat.send(), true)
    assert.deepEqual(command.mock.calls.slice(1), [
      ['voice.saveRecording', { data: 'AAA=' }],
      ['conversation.send', { text: audioNoteMessage('', note) }],
    ])
    assert.equal(audio.snapshot('main').phase, 'idle')
  } finally {
    command.mockRestore()
    audio.publish('main', original)
    hostStore.setState(host, true)
    useChat.setState(chat, true)
  }
})

test('only historic paired notes offer playback of a saved reply', async () => {
  const legacy = `<audio-note id="${id}">\nGemini Live heard the recording. Its playable reply is attached.\n</audio-note>`
  assert.deepEqual(splitAudioNote(legacy), { text: '', audioNote: id, hasReply: true })
  const view = await mountView(() => createElement(AudioNotePlayback, { id, durationMs: 64200 }))
  try {
    const buttons = view.container.querySelectorAll('button')
    assert.equal(buttons.length, 1)
    const button = buttons[0]!
    assert.equal(button.getAttribute('aria-label'), 'Play your recording')
    assert.equal(button.querySelector(`[id="${button.getAttribute('aria-describedby')}"]`)?.textContent, '1:04')
  } finally { await view.unmount() }
})

test('reopening a note does not load or play either clip; each button requests only its own audio', async () => {
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  const command = spyOn(HostConnection.prototype, 'command').mockResolvedValue('AQID')
  const original = globalThis.AudioContext
  const events: string[] = []
  class Output {
    state = 'suspended'
    destination = {}
    async resume() { this.state = 'running'; events.push('resume') }
    async decodeAudioData(bytes: ArrayBuffer) {
      assert.deepEqual([...new Uint8Array(bytes)], [1, 2, 3])
      events.push('decode')
      return {}
    }
    createBufferSource() {
      return { connect() {}, start() { events.push('start') }, stop() { events.push('stop') }, disconnect() {} }
    }
  }
  Reflect.set(globalThis, 'AudioContext', Output)
  const view = await mountView(() => createElement(AudioNotePlayback, { id, hasReply: true }))
  try {
    const buttons = view.container.querySelectorAll('button')
    assert.equal(buttons.length, 2)
    assert.equal(command.mock.calls.length, 0)
    for (const [index, side] of ['input', 'reply'].entries()) {
      const button = buttons[index]!
      const label = side === 'input' ? 'your recording' : 'Live Voice reply'
      assert.equal(button.getAttribute('aria-label'), `Play ${label}`)
      await view.change(() => button.click())
      assert.equal(events.at(-1), 'start')
      assert.equal(button.getAttribute('aria-label'), `Stop ${label}`)
      await view.change(() => button.click())
      assert.equal(events.at(-1), 'stop')
      assert.equal(button.getAttribute('aria-label'), `Play ${label}`)
      assert.deepEqual(command.mock.calls[index], ['voice.audioClip', { id, side }])
    }
    assert.equal(command.mock.calls.length, 2)
    assert.deepEqual(events, ['resume', 'decode', 'start', 'stop', 'decode', 'start', 'stop'])
    let resolve!: (data: string) => void
    command.mockReturnValueOnce(new Promise<string>(done => { resolve = done }))
    await view.change(() => buttons[0]!.click())
    await view.change(() => buttons[0]!.click())
    await view.change(() => resolve('AQID'))
    assert.equal(events.at(-1), 'stop', 'late data cannot restart cancelled playback')
  } finally {
    if (original) globalThis.AudioContext = original
    else Reflect.deleteProperty(globalThis, 'AudioContext')
    command.mockRestore()
    await view.unmount()
  }
})

test('Mac playback belongs to the saved clip, not its chat row, and holds updates until Stop', async () => {
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  const { windowUpdates } = await import('../src/lib/window-updates.ts')
  const { stopPlaying } = await import('../src/features/chat/gloss-playback.ts')
  const command = spyOn(HostConnection.prototype, 'command').mockResolvedValue({ played: true, durationMs: 30000 })
  let holds = 0
  const hold = spyOn(windowUpdates, 'hold').mockImplementation(() => { holds++; return () => { holds-- } })
  const mount = () => mountView(() => createElement(AudioNotePlayback, { id, hasReply: true }))
  let view = await mount()
  const button = (side: number) => view.container.querySelectorAll('button')[side]!
  Reflect.set(window, '__TAURI_INTERNALS__', {})
  try {
    await view.change(() => button(0).click())
    assert.deepEqual(command.mock.calls, [['voice.playRecording', { clip: { id, side: 'input' } }]])
    await view.unmount()
    view = await mount()
    assert.equal(holds, 1)
    assert.equal(command.mock.calls.length, 1)
    assert.equal(button(0).getAttribute('aria-label'), 'Stop your recording')
    assert.equal(button(1).getAttribute('aria-label'), 'Play Live Voice reply')
    await view.change(() => button(0).click())
    assert.deepEqual(command.mock.calls[1], ['voice.stopPlayback', {}])
    assert.equal(holds, 0)
    let resolve!: (result: { played: boolean; durationMs: number }) => void
    command.mockReturnValueOnce(new Promise(done => { resolve = done }))
    await view.change(() => button(1).click())
    assert.deepEqual(command.mock.calls[2], ['voice.playRecording', { clip: { id, side: 'reply' } }])
    await view.change(() => button(1).click())
    await view.change(() => resolve({ played: true, durationMs: 30000 }))
    assert.equal(holds, 0)
    assert.equal(button(1).getAttribute('aria-label'), 'Play Live Voice reply')
  } finally {
    Reflect.deleteProperty(window, '__TAURI_INTERNALS__')
    await view.change(stopPlaying)
    await view.unmount()
    hold.mockRestore()
    command.mockRestore()
  }
})

test('Control Command A works from the conversation, not just its input; no repeats, dialogs or other fields', () => {
  const chat: KeyContext = { screen: 'agent', zone: 'other', messageEmpty: true, screens: ['home'], inOverlay: false, veilOpen: false, asking: false, outOfMenu: [] }
  const key = { key: 'a', code: 'KeyA', ctrl: true, meta: true }
  for (const where of [chat, { ...chat, agentComposer: true, typing: true }, { ...chat, zone: 'input' as const }]) {
    assert.deepEqual(resolveKey(key, where), { do: 'toggle-audio-note' })
    assert.deepEqual(resolveKey({ ...key, code: '', key: 'A' }, where), { do: 'toggle-audio-note' })
  }
  for (const change of [{ ctrl: false }, { meta: false }, { alt: true }, { shift: true }, { repeat: true }]) {
    assert.equal(resolveKey({ ...key, ...change }, chat), null)
  }
  for (const change of [{ inOverlay: true }, { veilOpen: true }, { typing: true }]) {
    assert.equal(resolveKey(key, { ...chat, ...change }), null)
  }
})

test('voice commands are window-only, with bounded payload and opaque clip handles', () => {
  for (const name of ['voice.saveRecording', 'voice.audioClip', 'voice.playRecording', 'voice.stopPlayback']) assert.equal(commandDefinition(name)?.hobkin, undefined)
  assert.ok(checkArguments('voice.saveRecording', { data: 'AAA=' }).ok)
  assert.ok(!checkArguments('voice.saveRecording', { data: 'a'.repeat(1280001) }).ok)
  assert.ok(checkArguments('voice.audioClip', { id, side: 'reply' }).ok)
  assert.ok(checkArguments('voice.playRecording', { clip: { id, side: 'reply' } }).ok)
  for (const clip of [{ id: '../voice', side: 'input' }, { data: 'a'.repeat(1280001) }, { id, side: 'reply', data: 'AAA=' }, { file: '/tmp/a.wav' }]) {
    assert.ok(!checkArguments('voice.playRecording', { clip }).ok)
  }
  assert.ok(!checkArguments('voice.audioClip', { id: '../voice', side: 'input' }).ok)
})

test('the local save receives only raw samples and chat gets a local reference', async () => {
  const clips = [{ id, pcm: new Blob([new Uint8Array(2)]) }]
  const text = await sendAudioMessage(clips, 'Earlier quote\nEst?', async text => text, async pcm => {
    assert.equal(pcm, clips[0]!.pcm)
    return note
  }, () => true)
  assert.equal(text, audioNoteMessage('Earlier quote\nEst?', note))
  const days = buildConversation({ now: 1, messages: [{ role: 'user', id: 'a', content: text, at: 1 }] })
  assert.deepEqual(days[0]?.entries[0], { kind: 'message', role: 'user', key: 'a', text: 'Earlier quote\nEst?', audioNotes: [{ id, durationMs: 200 }], at: 1 })
  await assert.rejects(sendAudioMessage(clips, '', async () => assert.fail('stale send'), async () => note, () => false), /changed/)
})
