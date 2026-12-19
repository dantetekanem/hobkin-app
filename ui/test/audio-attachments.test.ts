import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { audioNoteMessage, audioNotesMessage, splitAudioNote, splitAudioNotes } from '#shared/protocol/audio-note.ts'
import { buildConversation } from '../src/features/chat/conversation.ts'
import { HistoryView } from '../src/features/chat/HistoryView.tsx'
import { MessageList } from '../src/features/chat/MessageList.tsx'
import { sendAudioMessage } from '../src/features/voice/audio-message.ts'
import { hostStore } from '../src/lib/host/client.ts'

const ids = ['33cb42bc-50a8-4058-8f50-da93a349caf0', '33cb42bc-50a8-4058-8f50-da93a349caf1'] as const
const attachment = (id: string, index: number) => ({ id, file: '/local/input.wav', durationMs: 3200 + index * 2000, peakDb: -10, firstSignalMs: 0, regionsMs: [] })
const notes = ids.map(attachment)
const draftClips = () => ids.map(id => ({ id, pcm: new Blob([new Uint8Array(2)]) }))
const legacy = `<audio-note id="${ids[0]}">\nGemini Live heard the recording. Its playable reply is attached.\n</audio-note>`

test('ordered audio blocks preserve prose, audio-only messages, and legacy replies', () => {
  const first = notes[0]!
  const refs = notes.map(({ id, durationMs }) => ({ id, durationMs }))
  const prose = 'Compare both recordings.\n\nSecond paragraph.'
  const contents = audioNotesMessage(prose, notes)
  assert.equal(contents, audioNoteMessage(audioNoteMessage(prose, first), notes[1]!))
  assert.deepEqual(splitAudioNotes(contents), { text: prose, audioNotes: refs })
  assert.deepEqual(splitAudioNotes(audioNotesMessage('', notes)), { text: '', audioNotes: refs })
  assert.deepEqual(splitAudioNote(contents), { text: prose, audioNote: ids[1] })
  assert.deepEqual(splitAudioNote(legacy), { text: '', audioNote: ids[0], hasReply: true })
  assert.deepEqual(splitAudioNotes(audioNotesMessage(legacy, notes.slice(1))), {
    text: '', audioNotes: [{ id: ids[0], hasReply: true }, refs[1]],
  })
  assert.deepEqual(splitAudioNotes(`${contents}\n\nMore prose`), { text: `${contents}\n\nMore prose` })
  assert.deepEqual(splitAudioNotes(audioNoteMessage(`${legacy}\n\nThen prose`, first)), {
    text: `${legacy}\n\nThen prose`, audioNotes: [refs[0]],
  })
})

test('unknown or invalid duration metadata keeps the recording playable', () => {
  for (const json of ['{}', 'null', '{', '{"durationMs":"3000"}', '{"durationMs":-1}', '{"durationMs":1e999}']) {
    const message = `<audio-note id="${ids[0]}">\nLocal WAV attachment: ${json}\nAnalyze locally.\n</audio-note>`
    assert.deepEqual(splitAudioNotes(message), { text: '', audioNotes: [{ id: ids[0] }] })
  }
})

// Other view tests install a partial window. Render these views under actual server conditions.
function withoutWindow<T>(render: () => T): T {
  const page = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Reflect.deleteProperty(globalThis, 'window')
  try { return render() }
  finally { if (page) Object.defineProperty(globalThis, 'window', page) }
}

const scroll = { pinned: true, scroller: { current: null }, content: { current: null }, jumpToLatest() {}, stick() {}, scrollByPage() {}, onScroll() {} }

test('both stored and sent main rows expose all recordings in a single bubble with the prose', () => {
  const audioNotes = notes.map(({ id, durationMs }) => ({ id, durationMs }))
  const content = audioNotesMessage('Listen to both.', notes)
  const days = buildConversation({
    now: 1,
    messages: [{ role: 'user', id: 'stored', content, at: 1 }],
    outbox: [{ id: 2, text: content, at: 1, accepted: true, images: 1 }],
  })
  assert.deepEqual(days[0]?.entries, ['stored', 'outbox:2'].map(key => ({
    kind: 'message', role: 'user', key, text: 'Listen to both.', at: 1, audioNotes,
    ...(key === 'outbox:2' ? { images: 1 } : {}),
  })))
  const html = withoutWindow(() => renderToStaticMarkup(createElement(MessageList, { days, epoch: 1, scroll, empty: '' })))
  const bubbles = html.split('data-part="message"').slice(1)
  assert.equal(bubbles.length, 2)
  for (const bubble of bubbles) assert.match(bubble, /Listen to both\..*Play your recording.*>0:03<.*Play your recording.*>0:05</s)
  assert.match(bubbles[1]!, />0:05<.*>1 image</s)
  assert.doesNotMatch(html, /Local WAV attachment/)
})

test('history renders an audio-only bubble with ordered recordings, including a legacy reply', () => {
  const html = withoutWindow(() => renderToStaticMarkup(createElement(HistoryView, {
    title: 'Chat', when: 'Earlier', error: null, onBack() {}, onClose() {},
    conversation: { messages: [{ role: 'user', id: 'stored', text: audioNoteMessage(legacy, notes[1]!), at: 1 }], earlier: 0, cut: false },
  })))
  assert.equal([...html.matchAll(/aria-label="Play ([^"]+)"/g)].map(match => match[1]).join(', '), 'your recording, Live Voice reply, your recording')
  assert.equal([...html.matchAll(/rounded-br-md/g)].length, 1)
  assert.match(html, /rounded-br-md.*Play your recording.*>Recording<.*Play Live Voice reply.*Play your recording.*>0:05</s)
  assert.doesNotMatch(html, /Local WAV attachment|Gemini Live heard/)
})

test('retry reuses a saved clip and delivers only after every clip is saved, in order', async () => {
  const clips = draftClips()
  const [first, second] = clips
  const saves: Blob[] = []
  const deliveries: string[] = []
  const deliver = async (text: string) => { deliveries.push(text); return 'sent' }
  const save = async (pcm: Blob, current: () => boolean) => {
    assert.equal(current(), true)
    saves.push(pcm)
    if (saves.length === 2) throw Error('Save refused')
    return pcm === first?.pcm ? notes[0]! : notes[1]!
  }
  await assert.rejects(sendAudioMessage(clips, '', deliver, save, () => true), /Save refused/)
  assert.deepEqual(deliveries, [])
  assert.equal(await sendAudioMessage(clips, '', deliver, save, () => true), 'sent')
  assert.equal(saves.length, 3)
  assert.equal(saves[0], first?.pcm)
  assert.equal(saves[1], second?.pcm)
  assert.equal(saves[2], second?.pcm)
  assert.deepEqual(deliveries, [audioNotesMessage('', notes)])
})

test('a host change during a save prevents later saves and delivery, even with a saved retry receipt', async () => {
  const original = hostStore.getState()
  const clips = [...draftClips(), { id: 'third-draft-clip', pcm: new Blob([new Uint8Array(2)]) }]
  let saves = 0
  const deliver = async () => assert.fail('stale send')
  const save = async (_pcm: Blob, current: () => boolean) => {
    assert.equal(current(), true)
    if (++saves === 1) return notes[0]!
    hostStore.setState(state => ({ epoch: state.epoch + 1 }))
    assert.equal(current(), false)
    return notes[1]!
  }
  try {
    hostStore.setState({ link: 'open' })
    await assert.rejects(sendAudioMessage(clips, '', deliver, save), /host changed/)
    assert.equal(saves, 2)
    const cachedClip = clips.slice(0, 1)
    await assert.rejects(sendAudioMessage(cachedClip, '', deliver, save), /host changed/)
    assert.equal(saves, 3, 'the new owner did not reuse the earlier receipt')
  } finally {
    hostStore.setState(original, true)
  }
})
