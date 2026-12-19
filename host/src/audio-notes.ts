import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { mkdir, open, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AUDIO_NOTE_BASE64_LIMIT, AUDIO_NOTE_ID, audioNoteWav, type AudioNoteResult } from '#shared/protocol/audio-note.ts'
import { VOICE_INPUT_RATE } from '#shared/protocol/voice.ts'

// A level marker, not a speech detector. Quiet samples are never gated or trimmed.
function signal(pcm: Buffer) {
  const bytesPerMs = VOICE_INPUT_RATE * 2 / 1000
  const durationMs = Math.ceil(pcm.length / bytesPerMs)
  const regionsMs: [number, number][] = []
  let peak = 0
  let firstSignalMs: number | null = null
  let lastSignalMs = -Infinity
  const threshold = 32768 * 10 ** (-50 / 20)
  for (let offset = 0; offset < pcm.length; offset += 2) {
    const amplitude = Math.abs(pcm.readInt16LE(offset))
    peak = Math.max(peak, amplitude)
    if (amplitude < threshold) continue
    const ms = Math.floor(offset / bytesPerMs)
    firstSignalMs ??= ms
    // Keep 200 ms either side of each attempt for quiet consonants. No samples are removed.
    if (ms - lastSignalMs >= 500) regionsMs.push([Math.max(0, ms - 200), 0])
    lastSignalMs = ms
    regionsMs[regionsMs.length - 1]![1] = Math.min(durationMs, ms + 201)
  }
  return {
    durationMs, regionsMs,
    peakDb: peak ? Math.round(200 * Math.log10(peak / 32768)) / 10 : null,
    firstSignalMs,
  }
}

const validId = new RegExp(`^${AUDIO_NOTE_ID}$`)

/** Only the local path and measurements go to chat. The original samples stay on disk here. */
export class AudioNotes {
  private readonly home: () => string

  constructor(home: () => string) {
    this.home = home
  }

  async create(data: string): Promise<AudioNoteResult> {
    if (!data || data.length > AUDIO_NOTE_BASE64_LIMIT) throw Error('Record up to 30 seconds of audio.')
    const pcm = Buffer.from(data, 'base64')
    if (pcm.length % 2 || pcm.toString('base64') !== data) throw Error('Invalid audio recording.')
    const home = this.home()
    const id = randomUUID()
    const root = join(home, 'audio-notes')
    const directory = join(root, id)
    await mkdir(root, { recursive: true, mode: 0o700 })
    await mkdir(directory, { mode: 0o700 })
    try {
      const file = join(directory, 'input.wav')
      await writeFile(file, audioNoteWav(pcm, VOICE_INPUT_RATE), { mode: 0o600, flag: 'wx' })
      if (home !== this.home()) throw Error('Hobkin home changed. Audio was not attached.')
      return { id, file, ...signal(pcm) }
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }

  async read(id: string, side: 'input' | 'reply'): Promise<string> {
    if (!validId.test(id) || (side !== 'input' && side !== 'reply')) throw Error('Invalid audio reference.')
    const file = await open(join(this.home(), 'audio-notes', id, side + '.wav'), constants.O_RDONLY | constants.O_NOFOLLOW)
    try {
      const info = await file.stat()
      if (!info.isFile() || info.size > 8_000_000) throw Error('Invalid audio file.')
      return await file.readFile('base64')
    } finally { await file.close() }
  }
}
