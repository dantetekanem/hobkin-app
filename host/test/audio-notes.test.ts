import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCommand } from '../src/commands.ts'
import { AudioNotes } from '../src/audio-notes.ts'
import { audioNoteMessage, splitAudioNote } from '#shared/protocol/audio-note.ts'
import { wavDurationMs } from '../src/reply-audio.ts'

test('a local note keeps all samples including leading silence and the first consonant, and reports its level', async () => {
  const home = await mkdtemp(join(tmpdir(), 'audio-note-'))
  try {
    const pcm = Buffer.alloc(32000)
    pcm.writeInt16LE(-16384, 3200)
    const notes = new AudioNotes(() => home)
    const note = await notes.create(pcm.toString('base64'))
    assert.equal(note.durationMs, 1000)
    assert.equal(note.peakDb, -6)
    assert.equal(note.firstSignalMs, 100)
    assert.deepEqual(note.regionsMs, [[0, 301]])
    const attempts = Buffer.alloc(64000)
    for (const ms of [400, 510, 1700, 1999]) attempts.writeInt16LE(2000, ms * 32)
    const separated = await notes.create(attempts.toString('base64'))
    assert.deepEqual(separated.regionsMs, [[200, 711], [1500, 2000]])
    assert.deepEqual(Buffer.from(await notes.read(separated.id, 'input'), 'base64').subarray(44), attempts)
    assert.equal(note.file, join(home, 'audio-notes', note.id, 'input.wav'))
    assert.deepEqual(await readdir(join(home, 'audio-notes', note.id)), ['input.wav'])
    const message = audioNoteMessage('sucré?', note)
    assert.ok(message.includes(note.file))
    assert.deepEqual(splitAudioNote(message), { text: 'sucré?', audioNote: note.id })
    assert.deepEqual(splitAudioNote(audioNoteMessage('', note)), { text: '', audioNote: note.id })
    assert.deepEqual(splitAudioNote('a <audio-note> sample'), { text: 'a <audio-note> sample' })
    const opened = new AudioNotes(() => home)
    const wav = Buffer.from(await opened.read(note.id, 'input'), 'base64')
    assert.deepEqual(wav.subarray(44), pcm)
    assert.equal(wavDurationMs(wav), 1000)
    assert.equal((await stat(note.file)).mode & 0o077, 0)
    await assert.rejects(opened.read('../etc', 'input'))
    const silent = await notes.create('AAA=')
    assert.equal(silent.firstSignalMs, null)
    assert.deepEqual(silent.regionsMs, [])
    assert.equal(silent.peakDb, null)
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('only the window can handle audio, without exposing either direction to integrations', async () => {
  const handlers = { 'voice.saveRecording': () => 'created', 'voice.audioClip': () => 'bytes' }
  for (const [name, args] of [
    ['voice.saveRecording', { data: 'AAA=' }],
    ['voice.audioClip', { id: '33cb42bc-50a8-4058-8f50-da93a349caf0', side: 'input' }],
  ] as const) {
    assert.equal((await runCommand(handlers, name, args)).ok, false)
    const outcome = await runCommand(handlers, name, args, {
      from: 'window', before: async () => assert.fail('leaked input'), after: () => assert.fail('leaked output'),
    })
    assert.equal(outcome.ok, true)
  }
})

test('invalid clips never reach disk', async () => {
  const home = await mkdtemp(join(tmpdir(), 'audio-note-'))
  try {
    const notes = new AudioNotes(() => home)
    for (const bad of ['', '??', 'AQ==', 'AAA=abc', Buffer.alloc(960002).toString('base64')]) {
      await assert.rejects(notes.create(bad))
    }
    assert.deepEqual(await readdir(home), [])
  } finally { await rm(home, { recursive: true, force: true }) }
})
