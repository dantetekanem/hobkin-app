import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { test } from 'node:test'
import type { ChildProcess } from 'node:child_process'
import { checkArguments, COMMANDS } from '#shared/commands/registry.ts'
import { Unavailable } from '../src/commands.ts'
import { ReplyAudio, wavDurationMs, type AudioSpawner } from '../src/reply-audio.ts'

/** Builds a minimal valid PCM RIFF/WAVE clip, optionally with an Apple `FLLR` chunk before `data`. */
function makeWav(sampleRate: number, samples: number, fillerBytes = 0): Buffer {
  const byteRate = sampleRate * 2
  const dataBytes = samples * 2
  const fillerChunk = fillerBytes > 0 ? 8 + fillerBytes + (fillerBytes % 2) : 0
  const total = 12 + 24 + fillerChunk + 8 + dataBytes
  const buf = Buffer.alloc(total)
  buf.write('RIFF', 0, 'ascii')
  buf.writeUInt32LE(total - 8, 4)
  buf.write('WAVE', 8, 'ascii')
  buf.write('fmt ', 12, 'ascii')
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20)
  buf.writeUInt16LE(1, 22)
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(byteRate, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  let pos = 36
  if (fillerBytes > 0) {
    buf.write('FLLR', pos, 'ascii')
    buf.writeUInt32LE(fillerBytes, pos + 4)
    pos += fillerChunk
  }
  buf.write('data', pos, 'ascii')
  buf.writeUInt32LE(dataBytes, pos + 4)
  return buf
}

class FakeChild extends EventEmitter {
  stderr = new EventEmitter()
  signals: string[] = []
  killed = false

  kill(signal = 'SIGTERM'): boolean {
    this.killed = true
    this.signals.push(signal)
    queueMicrotask(() => this.emit('close', null, signal))
    return true
  }
}

test('wavDurationMs computes exact PCM duration even with Apple FLLR chunks, and rejects non-WAV data', () => {
  const plain = makeWav(22050, 22050)
  assert.equal(wavDurationMs(plain), 1000)

  const withFiller = makeWav(22050, 22684, 4044)
  assert.equal(wavDurationMs(withFiller), 1029)

  assert.equal(wavDurationMs(Buffer.from('not a wav file')), null)
  assert.equal(wavDurationMs(Buffer.alloc(20)), null)
})

test('ReplyAudio plays natively via afplay, caches synthesized clips, stops active audio, and cleans up temp files', async () => {
  const wav = makeWav(22050, 22050, 64)
  const wavBase64 = wav.toString('base64')
  let sayCalls = 0
  const spawned: Array<{ command: string; file: string; bytes: Buffer; mode: number; child: FakeChild }> = []

  const spawnProcess: AudioSpawner = (command, args) => {
    const file = args[0]!
    const child = new FakeChild()
    spawned.push({
      command,
      file,
      bytes: readFileSync(file),
      mode: statSync(file).mode & 0o777,
      child,
    })
    queueMicrotask(() => child.emit('spawn'))
    return child as unknown as ChildProcess
  }

  const audio = new ReplyAudio({
    say: async () => {
      sayCalls++
      return { audio: wavBase64, type: 'audio/wav' }
    },
    canPlay: true,
    startupCheckMs: 5,
    spawnProcess,
  })

  const first = await audio.play('learn-french-canada', 'pas de chance', 'fr-CA')
  assert.deepEqual(first, { played: true, durationMs: 1000 })
  assert.equal(sayCalls, 1)
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0]!.command, '/usr/bin/afplay')
  assert.equal(spawned[0]!.mode, 0o600)
  assert.deepEqual(spawned[0]!.bytes, wav)
  const firstDir = dirname(spawned[0]!.file)

  // Repeat click hits cache (no second synthesis) and stops the first playback cleanly.
  const second = await audio.play('learn-french-canada', 'pas de chance', 'fr-CA')
  assert.deepEqual(second, { played: true, durationMs: 1000 })
  assert.equal(sayCalls, 1)
  assert.equal(spawned.length, 2)
  assert.deepEqual(spawned[0]!.child.signals, ['SIGTERM'])
  // Wait a tick for async rm cleanup of first temp dir.
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(existsSync(firstDir), false)

  // Explicit stop kills active playback and reports true, then false once already idle.
  assert.equal(audio.stop(), true)
  assert.deepEqual(spawned[1]!.child.signals, ['SIGTERM'])
  assert.equal(audio.stop(), false)
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(existsSync(dirname(spawned[1]!.file)), false)

  // Clearing cache for the integration forces fresh synthesis on next play.
  audio.clear('learn-french-canada')
  const third = await audio.play('learn-french-canada', 'pas de chance', 'fr-CA')
  assert.deepEqual(third, { played: true, durationMs: 1000 })
  assert.equal(sayCalls, 2)
  audio.close()
})

test('recordings share the native speaker with glosses without synthesis, caching, or late starts', async () => {
  const released: string[] = []
  const clip = (file: string) => ({ file, durationMs: 1000, cleanup: () => { released.push(file) } })
  const children: FakeChild[] = []
  const audio = new ReplyAudio({
    canPlay: true, startupCheckMs: 1,
    say: async () => assert.fail('a recording must never reach synthesis'),
    spawnProcess(command, [file]) {
      assert.equal(command, '/usr/bin/afplay')
      assert.equal(file, '/private/current.wav')
      const child = new FakeChild()
      children.push(child)
      queueMicrotask(() => child.emit('spawn'))
      return child as unknown as ChildProcess
    },
  })
  try {
    let resolve!: (value: ReturnType<typeof clip>) => void
    assert.equal(audio.busy, false)
    const first = audio.playRecording(() => new Promise(done => { resolve = done }))
    assert.equal(audio.busy, true, 'a host refresh must wait even while opening the recording')
    assert.deepEqual(await audio.playRecording(async () => clip('/private/current.wav')), { played: true, durationMs: 1000 })
    resolve(clip('late'))
    assert.deepEqual(await first, { played: true, durationMs: 0 })
    assert.equal(children.length, 1)
    assert.equal(audio.busy, true, 'a superseded open must not unpin the newer player')
    const pending = audio.playRecording(async () => clip('cancelled'))
    assert.deepEqual(children[0]!.signals, ['SIGTERM'])
    audio.stop()
    assert.deepEqual(await pending, { played: true, durationMs: 0 })
    assert.equal(children.length, 1)
    assert.deepEqual(released.sort(), ['/private/current.wav', 'cancelled', 'late'])
    assert.equal(audio.busy, false)
    await assert.rejects(audio.playRecording(async () => { throw Error('missing WAV') }), /missing WAV/)
    assert.equal(audio.busy, false)
  } finally { audio.close() }
})

test('ReplyAudio supersedes in-flight synthesis on stop or a newer play, and never spawns stale audio', async () => {
  const wavBase64 = makeWav(22050, 11025).toString('base64')
  let resolveFirst!: (value: { audio: string; type: string }) => void
  const firstPending = new Promise<{ audio: string; type: string }>((resolve) => {
    resolveFirst = resolve
  })
  const calls: string[] = []
  const spawned: FakeChild[] = []

  const audio = new ReplyAudio({
    say: async (_by, text) => {
      calls.push(text)
      if (text === 'first') return firstPending
      return { audio: wavBase64, type: 'audio/wav' }
    },
    canPlay: true,
    startupCheckMs: 5,
    spawnProcess: () => {
      const child = new FakeChild()
      spawned.push(child)
      queueMicrotask(() => child.emit('spawn'))
      return child as unknown as ChildProcess
    },
  })

  const firstRun = audio.play('french', 'first', 'fr-CA')
  const secondRun = audio.play('french', 'second', 'fr-CA')
  const secondResult = await secondRun
  assert.deepEqual(secondResult, { played: true, durationMs: 500 })
  assert.equal(spawned.length, 1)

  resolveFirst({ audio: wavBase64, type: 'audio/wav' })
  assert.deepEqual(await firstRun, { played: true, durationMs: 0 })
  assert.equal(spawned.length, 1, 'stale synthesis never spawns afplay')
  assert.deepEqual(calls, ['first', 'second'])
  audio.close()
})

test('ReplyAudio returns played:false when disabled or afplay fails, and propagates synthesis refusals', async () => {
  let sayCalls = 0
  const disabled = new ReplyAudio({
    say: async () => {
      sayCalls++
      return { audio: makeWav(22050, 1000).toString('base64'), type: 'audio/wav' }
    },
    canPlay: false,
  })
  assert.deepEqual(await disabled.play('french', 'bonjour', 'fr-CA'), { played: false })
  assert.equal(sayCalls, 0)

  const logs: string[] = []
  const missingBinary = new ReplyAudio({
    say: async () => ({ audio: makeWav(22050, 1000).toString('base64'), type: 'audio/wav' }),
    canPlay: true,
    startupCheckMs: 5,
    log: (line) => logs.push(line),
    spawnProcess: () => {
      const child = new FakeChild()
      queueMicrotask(() => child.emit('error', Object.assign(new Error('ENOENT'), { code: 'ENOENT' })))
      return child as unknown as ChildProcess
    },
  })
  assert.deepEqual(await missingBinary.play('french', 'bonjour', 'fr-CA'), { played: false })
  assert.ok(logs.some((line) => line.includes('ENOENT')))

  const immediateCrash = new ReplyAudio({
    say: async () => ({ audio: makeWav(22050, 1000).toString('base64'), type: 'audio/wav' }),
    canPlay: true,
    startupCheckMs: 25,
    log: (line) => logs.push(line),
    spawnProcess: () => {
      const child = new FakeChild()
      queueMicrotask(() => {
        child.emit('spawn')
        child.stderr.emit('data', 'AudioQueueStart failed')
        child.emit('close', 1, null)
      })
      return child as unknown as ChildProcess
    },
  })
  assert.deepEqual(await immediateCrash.play('french', 'salut', 'fr-CA'), { played: false })
  assert.ok(logs.some((line) => line.includes('AudioQueueStart failed')))

  const synthesisError = new ReplyAudio({
    say: async () => {
      throw new Unavailable('No French voice is installed.')
    },
    canPlay: true,
  })
  await assert.rejects(synthesisError.play('french', 'bonjour', 'fr-CA'), (error: Error) => error instanceof Unavailable && error.message === 'No French voice is installed.')
})

test('replies.play and replies.stop are window-only host commands with strict argument checks', () => {
  for (const name of ['replies.play', 'replies.stop'] as const) {
    assert.equal(COMMANDS[name].runs, 'host', name)
    assert.equal('hobkin' in COMMANDS[name], false, name)
    assert.equal('outside' in COMMANDS[name], false, name)
  }
  assert.equal(checkArguments('replies.play', { by: 'learn-french-canada', text: 'pas de chance', lang: 'fr-CA' }).ok, true)
  assert.equal(checkArguments('replies.play', { by: 'learn-french-canada', text: '' }).ok, false)
  assert.equal(checkArguments('replies.play', { by: '../bad', text: 'bonjour' }).ok, false)
  assert.equal(checkArguments('replies.stop', {}).ok, true)
  assert.equal(checkArguments('replies.stop', { extra: true }).ok, false)
})
