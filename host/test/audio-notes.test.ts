import { test } from 'bun:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, open, readdir, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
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
    const saved = await opened.playback({ id: note.id, side: 'input' })
    assert.equal(saved.file, note.file)
    assert.equal(saved.durationMs, 1000)
    saved.cleanup()
    assert.deepEqual(await readFile(saved.file), wav)
    const draft = await opened.playback({ data: pcm.toString('base64') })
    assert.deepEqual(await readFile(draft.file), wav)
    assert.equal(draft.durationMs, 1000)
    assert.equal((await stat(draft.file)).mode & 0o777, 0o600)
    draft.cleanup()
    await opened.close()
    await assert.rejects(stat(draft.file))
    await assert.rejects(opened.playback({ id: note.id, side: 'reply' }))
    assert.equal((await stat(note.file)).mode & 0o077, 0)
    await assert.rejects(opened.read('../etc', 'input'))
    const silent = await notes.create('AAA=')
    assert.equal(silent.firstSignalMs, null)
    assert.deepEqual(silent.regionsMs, [])
    assert.equal(silent.peakDb, null)
  } finally { await rm(home, { recursive: true, force: true }) }
})

test('only the window can handle audio, without exposing either direction to integrations', async () => {
  const id = '33cb42bc-50a8-4058-8f50-da93a349caf0'
  const handlers = {
    'voice.saveRecording': () => 'created',
    'voice.audioClip': () => 'bytes',
    'voice.playRecording': () => ({ played: true, durationMs: 1 }),
    'voice.stopPlayback': () => ({ stopped: true }),
    'voice.appendRecording': () => ({ ok: true }),
    'voice.finishRecording': () => 'created',
    'voice.discardRecording': () => ({ ok: true }),
  }
  for (const [name, args] of [
    ['voice.saveRecording', { data: 'AAA=' }],
    ['voice.playRecording', { clip: { data: 'AAA=' } }],
    ['voice.stopPlayback', {}],
    ['voice.audioClip', { id, side: 'input' }],
    ['voice.appendRecording', { id, index: 0, data: 'AAA=' }],
    ['voice.finishRecording', { id, count: 1 }],
    ['voice.playRecording', { clip: { upload: id, count: 1 } }],
    ['voice.discardRecording', { id }],
  ] as const) {
    assert.equal((await runCommand(handlers, name, args)).ok, false)
    const outcome = await runCommand(handlers, name, args, {
      from: 'window', before: async () => assert.fail('leaked input'), after: () => assert.fail('leaked output'),
    })
    assert.equal(outcome.ok, true)
  }
})

test('interleaved uploads commit exact PCM and bounded measurements without a 30 second cap', async () => {
  const home = await mkdtemp(join(tmpdir(), 'audio-note-'))
  const notes = new AudioNotes(() => home)
  try {
    const first = randomUUID(), second = randomUUID()
    const pcm = Buffer.alloc(720_000)
    for (let ms = 0; ms < 22_500; ms += 600) pcm.writeInt16LE(-1000, ms * 32)
    const data = pcm.toString('base64')
    await assert.rejects(notes.append({ id: first, index: 1, data }))
    await notes.append({ id: first, index: 0, data })
    await notes.append({ id: second, index: 0, data: 'AQI=' })
    await assert.rejects(stat(join(home, 'audio-notes', first, 'input.wav')))
    const concurrent = await Promise.allSettled([
      notes.append({ id: first, index: 1, data }),
      notes.append({ id: first, index: 1, data }),
    ])
    assert.deepEqual(concurrent.map(({ status }) => status), ['fulfilled', 'rejected'])
    await assert.rejects(notes.finish({ id: first, count: 3 }))
    const receipt = await notes.finish({ id: first, count: 2 })
    const wav = await readFile(receipt.file)
    assert.equal(wavDurationMs(wav), 45_000)
    assert.equal(receipt.durationMs, 45_000)
    assert.equal(receipt.firstSignalMs, 0)
    assert.deepEqual(wav.subarray(44), Buffer.concat([pcm, pcm]))
    const previewId = randomUUID()
    await notes.append({ id: previewId, index: 0, data })
    await notes.append({ id: previewId, index: 1, data })
    const preview = await notes.playback({ upload: previewId, count: 2 })
    assert.equal(preview.durationMs, 45_000)
    assert.equal((await stat(preview.file)).mode & 0o777, 0o600)
    assert.deepEqual(await readFile(preview.file), wav)
    await assert.rejects(notes.finish({ id: previewId, count: 2 }))
    await assert.rejects(notes.append({ id: previewId, index: 2, data }))
    preview.cleanup()
    await notes.discard(previewId)
    await assert.rejects(stat(preview.file))
    await assert.rejects(notes.finish({ id: first, count: 2 }))
    await notes.discard(second)
    await notes.discard(second)
    await assert.rejects(notes.finish({ id: second, count: 1 }))
    await notes.close()
    assert.deepEqual(await readdir(join(home, 'audio-notes')), [first])
  } finally {
    await notes.close()
    await rm(home, { recursive: true, force: true })
  }
})

test('signal regions are bounded and continuous across chunk joins', async () => {
  const home = await mkdtemp(join(tmpdir(), 'audio-note-'))
  const notes = new AudioNotes(() => home)
  try {
    const id = randomUUID()
    const pcm = Buffer.alloc(720_000)
    for (let ms = 0; ms < 22_500; ms += 600) pcm.writeInt16LE(1000, ms * 32)
    pcm.writeInt16LE(1000, pcm.length - 2)
    const data = pcm.toString('base64')
    for (let index = 0; index < 5; index++) await notes.append({ id, index, data })
    const saved = await notes.finish({ id, count: 5 })
    assert.ok(saved.regionsMs.length <= 128)
    assert.deepEqual(saved.regionsMs[0], [0, 201])
    assert.ok(saved.regionsMs.some(([start, end]) => start === 22_000 && end === 22_701))
    assert.equal(saved.regionsMs.at(-1)?.[1], saved.durationMs)
  } finally {
    await notes.close()
    await rm(home, { recursive: true, force: true })
  }
})

test('close and home changes remove staged uploads, not committed recordings', async () => {
  const first = await mkdtemp(join(tmpdir(), 'audio-note-'))
  const second = await mkdtemp(join(tmpdir(), 'audio-note-'))
  let home = first
  const notes = new AudioNotes(() => home)
  try {
    const saved = await notes.create('AAA=')
    const id = randomUUID()
    await notes.append({ id, index: 0, data: 'AAA=' })
    const previewId = randomUUID()
    await notes.append({ id: previewId, index: 0, data: 'AAA=' })
    const preview = await notes.playback({ upload: previewId, count: 1 })
    const pending = notes.finish({ id, count: 1 })
    home = second
    await assert.rejects(pending)
    await assert.rejects(notes.finish({ id, count: 1 }))
    assert.deepEqual(await readdir(join(first, 'audio-notes')), [saved.id])
    await assert.rejects(stat(preview.file))
    const next = randomUUID()
    await notes.append({ id: next, index: 0, data: 'AAA=' })
    const nextPreview = await notes.playback({ upload: next, count: 1 })
    await notes.close()
    assert.deepEqual(await readdir(join(second, 'audio-notes')), [])
    await assert.rejects(stat(nextPreview.file))
    await assert.rejects(notes.append({ id: next, index: 0, data: 'AAA=' }))
  } finally {
    await notes.close()
    await Promise.all([first, second].map(dir => rm(dir, { recursive: true, force: true })))
  }
})

test('native playback can open large saved WAVs while fallback reads stay bounded and unsafe files fail', async () => {
  const home = await mkdtemp(join(tmpdir(), 'audio-note-'))
  const notes = new AudioNotes(() => home)
  try {
    const saved = await notes.create('AAA=')
    const valid = await open(saved.file, 'r+')
    try {
      const size = 8_100_000
      const field = Buffer.alloc(4)
      field.writeUInt32LE(36 + size)
      await valid.write(field, 0, 4, 4)
      field.writeUInt32LE(size)
      await valid.write(field, 0, 4, 40)
      await valid.truncate(44 + size)
    } finally { await valid.close() }
    assert.equal((await notes.playback({ id: saved.id, side: 'input' })).file, saved.file)
    assert.equal((await notes.playback({ id: saved.id, side: 'input' })).durationMs, 253_125)
    await assert.rejects(notes.read(saved.id, 'input'))
    await symlink(saved.file, join(home, 'audio-notes', saved.id, 'reply.wav'))
    await assert.rejects(notes.playback({ id: saved.id, side: 'reply' }))
    const alias = randomUUID()
    await symlink(join(home, 'audio-notes', saved.id), join(home, 'audio-notes', alias))
    await assert.rejects(notes.playback({ id: alias, side: 'input' }))
    await writeFile(saved.file, 'not a WAV')
    await assert.rejects(notes.playback({ id: saved.id, side: 'input' }))
  } finally {
    await notes.close()
    await rm(home, { recursive: true, force: true })
  }
})

test('first use removes old staging left by a host that went away without closing', async () => {
  const home = await mkdtemp(join(tmpdir(), 'audio-note-'))
  const notes = new AudioNotes(() => home)
  try {
    const root = join(home, 'audio-notes')
    await mkdir(root)
    const stale = await mkdtemp(join(root, '.upload-'))
    const fresh = await mkdtemp(join(root, '.preview-'))
    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000)
    await utimes(stale, old, old)
    const id = randomUUID()
    await notes.append({ id, index: 0, data: 'AAA=' })
    await assert.rejects(stat(stale))
    await stat(fresh)
  } finally {
    await notes.close()
    await rm(home, { recursive: true, force: true })
  }
})

test('invalid clips never reach disk', async () => {
  const home = await mkdtemp(join(tmpdir(), 'audio-note-'))
  try {
    const notes = new AudioNotes(() => home)
    for (const bad of ['', '??', 'AQ==', 'AAA=abc', Buffer.alloc(960002).toString('base64')]) {
      await assert.rejects(notes.create(bad))
      await assert.rejects(notes.append({ id: randomUUID(), index: 0, data: bad }))
      await assert.rejects(notes.playback({ data: bad }))
    }
    assert.deepEqual(await readdir(home), [])
    const id = randomUUID()
    await notes.append({ id, index: 0, data: 'AAA=' })
    await assert.rejects(notes.append({ id, index: 1, data: 'bad!' }))
    await assert.rejects(notes.finish({ id, count: 1 }))
    assert.deepEqual(await readdir(join(home, 'audio-notes')), [])
    await notes.close()
  } finally { await rm(home, { recursive: true, force: true }) }
})
