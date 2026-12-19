import { spyOn, test } from 'bun:test'
import { createElement } from 'react'
import { mountView } from './view-draws.ts'
import { AudioNotePlayback } from '../src/features/voice/AudioNotePlayback.tsx'
import assert from 'node:assert/strict'
import { checkArguments, commandDefinition } from '#shared/commands/registry.ts'
import { audioNoteMessage, splitAudioNote } from '#shared/protocol/audio-note.ts'
import { buildConversation } from '../src/features/chat/conversation.ts'
import { resolveKey, type KeyContext } from '../src/app/key-map.ts'
import { sendAudioMessage } from '../src/features/voice/audio-message.ts'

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
  try {
    hostStore.setState({ link: 'open' })
    audio.publish('main', { phase: 'recording' })
    assert.equal(await chat.send(), false)
    assert.equal(command.mock.calls.length, 0)
    audio.publish('main', { phase: 'ready', pcm: 'AAA=' })
    assert.equal(await chat.send(), false)
    assert.deepEqual(command.mock.calls, [['voice.saveRecording', { data: 'AAA=' }]])
    assert.deepEqual(audio.snapshot('main'), { phase: 'ready', pcm: 'AAA=' })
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
  const view = await mountView(() => createElement(AudioNotePlayback, { id }))
  Object.assign(view.container.querySelector('audio')!, { pause() {} })
  try { assert.equal(view.container.querySelectorAll('button').length, 1) }
  finally { await view.unmount() }
})

test('reopening a note does not load or play either clip; each button requests only its own audio', async () => {
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  const command = spyOn(HostConnection.prototype, 'command').mockResolvedValue('AAAA')
  const view = await mountView(() => createElement(AudioNotePlayback, { id, hasReply: true }))
  try {
    const buttons = view.container.querySelectorAll('button')
    assert.equal(buttons.length, 2)
    assert.equal(command.mock.calls.length, 0)
    for (const [index, side] of ['input', 'reply'].entries()) {
      const player = view.container.querySelectorAll('audio')[index]!
      let plays = 0
      Object.assign(player, { play: async () => { plays++ }, pause() {} })
      await view.change(() => buttons[index]!.click())
      assert.equal(plays, 1)
      assert.deepEqual(command.mock.calls[index], ['voice.audioClip', { id, side }])
    }
    assert.equal(command.mock.calls.length, 2)
  } finally {
    command.mockRestore()
    await view.unmount()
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
  for (const name of ['voice.saveRecording', 'voice.audioClip']) assert.equal(commandDefinition(name)?.hobkin, undefined)
  assert.ok(checkArguments('voice.saveRecording', { data: 'AAA=' }).ok)
  assert.ok(!checkArguments('voice.saveRecording', { data: 'a'.repeat(1280001) }).ok)
  assert.ok(checkArguments('voice.audioClip', { id, side: 'reply' }).ok)
  assert.ok(!checkArguments('voice.audioClip', { id: '../voice', side: 'input' }).ok)
})

test('the local save receives only raw samples and chat gets a local reference', async () => {
  const text = await sendAudioMessage('AAA=', 'Earlier quote\nEst?', async text => text, async args => {
    assert.deepEqual(args, { data: 'AAA=' })
    return note
  }, () => true)
  assert.equal(text, audioNoteMessage('Earlier quote\nEst?', note))
  const days = buildConversation({ now: 1, messages: [{ role: 'user', id: 'a', content: text, at: 1 }] })
  assert.deepEqual(days[0]?.entries[0], { kind: 'message', role: 'user', key: 'a', text: 'Earlier quote\nEst?', audioNote: id, at: 1 })
  await assert.rejects(sendAudioMessage('AAA=', '', async () => assert.fail('stale send'), async () => note, () => false), /changed/)
})
