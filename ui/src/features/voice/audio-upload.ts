import { AUDIO_NOTE_BASE64_LIMIT, type AudioNoteResult } from '#shared/protocol/audio-note.ts'
import type { Played } from '#shared/protocol/replies.ts'
import { runCommand } from '@/lib/host/client.ts'

// Bound the transient encoded copy and each command, not the user's recording.
const partBytes = AUDIO_NOTE_BASE64_LIMIT / 4 * 3

async function encode(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  if ('toBase64' in bytes && typeof bytes.toBase64 === 'function') return bytes.toBase64() as string
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

async function transfer<T>(pcm: Blob, current: () => boolean, small: (data: string) => Promise<T>, finish: (id: string, count: number) => Promise<T>) {
  const check = () => { if (!current()) throw Error('Recording transfer cancelled.') }
  if (pcm.size <= partBytes) {
    const data = await encode(pcm)
    check()
    return small(data)
  }
  const id = crypto.randomUUID()
  let index = 0
  try {
    for (let offset = 0; offset < pcm.size; offset += partBytes) {
      const data = await encode(pcm.slice(offset, offset + partBytes))
      check()
      await runCommand('voice.appendRecording', { id, index, data })
      index++
      check()
    }
    return await finish(id, index)
  } catch (error) {
    await runCommand('voice.discardRecording', { id }).catch(() => {})
    throw error
  }
}

export function saveRecording(pcm: Blob, current: () => boolean): Promise<AudioNoteResult> {
  return transfer(pcm, current, data => runCommand('voice.saveRecording', { data }),
    (id, count) => runCommand('voice.finishRecording', { id, count }))
}

export function playDraft(pcm: Blob, current: () => boolean): Promise<Played> {
  return transfer(pcm, current, data => runCommand('voice.playRecording', { clip: { data } }),
    (upload, count) => runCommand('voice.playRecording', { clip: { upload, count } }))
}
