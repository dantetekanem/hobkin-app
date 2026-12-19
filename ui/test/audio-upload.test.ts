import assert from 'node:assert/strict'
import { spyOn, test } from 'bun:test'
import { AUDIO_NOTE_BASE64_LIMIT } from '#shared/protocol/audio-note.ts'
import { HostConnection } from '../src/lib/host/connection.ts'
import { playDraft, saveRecording } from '../src/features/voice/audio-upload.ts'

const size = AUDIO_NOTE_BASE64_LIMIT / 4 * 3
const pcm = new Blob([new Uint8Array(size * 2), new Uint8Array([1, 2])])

test('a long recording uses one ordered transfer, not a larger command or multiple notes', async () => {
  const command = spyOn(HostConnection.prototype, 'command').mockResolvedValue({ ok: true })
  try {
    for (const action of [saveRecording, playDraft]) {
      command.mockClear()
      await action(pcm, () => true)
      const calls = command.mock.calls
      assert.equal(calls.length, 4)
      const { id } = calls[0]![1] as { id: string }
      for (const [index, [name, args]] of calls.slice(0, 3).entries()) {
        assert.equal(name, 'voice.appendRecording')
        assert.deepEqual(args, { id, index, data: index === 2 ? 'AQI=' : 'A'.repeat(AUDIO_NOTE_BASE64_LIMIT) })
      }
      assert.deepEqual(calls[3], action === saveRecording ? ['voice.finishRecording', { id, count: 3 }] : ['voice.playRecording', { clip: { upload: id, count: 3 } }])
    }
  } finally { command.mockRestore() }
})

test('cancelled preview and failed upload discard partial audio and never start playback or delivery', async () => {
  const command = spyOn(HostConnection.prototype, 'command').mockResolvedValue({ ok: true })
  try {
    await assert.rejects(playDraft(pcm, () => command.mock.calls.length === 0))
    assert.deepEqual(command.mock.calls.map(([name]) => name), ['voice.appendRecording', 'voice.discardRecording'])
    command.mockClear()
    command.mockRejectedValueOnce(Error('disk full'))
    await assert.rejects(saveRecording(pcm, () => true), /disk full/)
    assert.deepEqual(command.mock.calls.map(([name]) => name), ['voice.appendRecording', 'voice.discardRecording'])
  } finally { command.mockRestore() }
})
