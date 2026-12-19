import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { AUDIO_NOTE_BASE64_LIMIT, AUDIO_NOTE_ID, audioNoteWav, type AudioNoteResult } from '#shared/protocol/audio-note.ts'
import { VOICE_INPUT_RATE } from '#shared/protocol/voice.ts'

const validId = new RegExp(`^${AUDIO_NOTE_ID}$`)
const BYTES_PER_MS = VOICE_INPUT_RATE * 2 / 1000
const HEADER_BYTES = 44
const MAX_PCM_BYTES = 0xffffffff - 37 // RIFF size is uint32; PCM16 must be even.
const MAX_REGIONS = 128
const STALE_UPLOAD_MS = 60 * 60 * 1000
const ORPHAN_MS = 24 * STALE_UPLOAD_MS
const READ_LIMIT = 8_000_000
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK

function decode(data: string): Buffer {
  if (!data || data.length > AUDIO_NOTE_BASE64_LIMIT) throw Error('Invalid audio chunk size.')
  const pcm = Buffer.from(data, 'base64')
  if (pcm.length % 2 || pcm.toString('base64') !== data) throw Error('Invalid audio recording.')
  return pcm
}

// A level marker, not a speech detector. Quiet samples are never gated or trimmed.
class Signal {
  private peak = 0
  private firstSignalMs: number | null = null
  private lastSignalMs = -Infinity
  private regions: [number, number][] = []

  add(pcm: Buffer, start: number) {
    const threshold = 32768 * 10 ** (-50 / 20)
    for (let offset = 0; offset < pcm.length; offset += 2) {
      const amplitude = Math.abs(pcm.readInt16LE(offset))
      this.peak = Math.max(this.peak, amplitude)
      if (amplitude < threshold) continue
      const ms = Math.floor((start + offset) / BYTES_PER_MS)
      this.firstSignalMs ??= ms
      // Keep 200 ms of padding for quiet consonants. Beyond the budget, widen the
      // last region rather than growing the chat message or dropping the later samples.
      if (ms - this.lastSignalMs >= 500 && this.regions.length < MAX_REGIONS) {
        this.regions.push([Math.max(0, ms - 200), 0])
      }
      this.lastSignalMs = ms
      this.regions[this.regions.length - 1]![1] = ms + 201
    }
  }

  result(size: number) {
    const durationMs = Math.ceil(size / BYTES_PER_MS)
    return {
      durationMs,
      regionsMs: this.regions.map(([start, end]): [number, number] => [start, Math.min(durationMs, end)]),
      peakDb: this.peak ? Math.round(200 * Math.log10(this.peak / 32768)) / 10 : null,
      firstSignalMs: this.firstSignalMs,
    }
  }
}

async function writeAt(handle: FileHandle, bytes: Uint8Array, position: number) {
  for (let offset = 0; offset < bytes.length;) {
    const { bytesWritten } = await handle.write(bytes, offset, bytes.length - offset, position + offset)
    if (!bytesWritten) throw Error('Could not write audio file.')
    offset += bytesWritten
  }
}

async function readAt(handle: FileHandle, size: number, position: number) {
  const bytes = Buffer.alloc(size)
  for (let offset = 0; offset < size;) {
    const { bytesRead } = await handle.read(bytes, offset, size - offset, position + offset)
    if (!bytesRead) throw Error('Invalid audio file.')
    offset += bytesRead
  }
  return bytes
}

/** Validate PCM WAV structure by reading only RIFF and chunk headers, not sample data. */
async function savedDuration(handle: FileHandle, size: number) {
  const invalid = () => Error('Invalid WAV file.')
  const riff = await readAt(handle, 12, 0)
  if (riff.toString('latin1', 0, 4) !== 'RIFF' || riff.toString('latin1', 8, 12) !== 'WAVE'
    || riff.readUInt32LE(4) + 8 !== size) throw invalid()
  let rate = 0, frame = 0, dataSize = 0
  let offset = 12
  // Bound malformed metadata walks; this is not a limit on PCM size or duration.
  for (let chunks = 0; offset < size && chunks < 1024; chunks++) {
    if (offset + 8 > size) throw invalid()
    const header = await readAt(handle, 8, offset)
    const name = header.toString('latin1', 0, 4)
    const length = header.readUInt32LE(4)
    const payload = offset + 8
    offset = payload + length + (length % 2)
    if (offset > size) throw invalid()
    if (name === 'fmt ') {
      if (rate || length < 16) throw invalid()
      const fmt = await readAt(handle, 16, payload)
      const channels = fmt.readUInt16LE(2)
      const samplesPerSecond = fmt.readUInt32LE(4)
      rate = fmt.readUInt32LE(8)
      frame = fmt.readUInt16LE(12)
      const bits = fmt.readUInt16LE(14)
      if (fmt.readUInt16LE(0) !== 1 || !channels || !samplesPerSecond || !bits || bits % 8
        || frame !== channels * bits / 8 || rate !== samplesPerSecond * frame) throw invalid()
    } else if (name === 'data') {
      if (dataSize || !length) throw invalid()
      dataSize = length
    }
  }
  if (offset !== size || !rate || !dataSize || dataSize % frame) throw invalid()
  return Math.ceil(dataSize / rate * 1000)
}

interface Stage { dir: string; file: string }
interface Upload {
  stage: Stage
  size: number
  nextIndex: number
  signal: Signal
  timer?: ReturnType<typeof setTimeout>
}
type Clip = { id: string; side: 'input' | 'reply' } | { data: string } | { upload: string; count: number }
type Playback = { file: string; durationMs: number; cleanup: () => void }

/** Only the local path and measurements go to chat. The original samples stay on disk here. */
export class AudioNotes {
  private activeHome?: string
  private generation = 0
  private closed = false
  private tail: Promise<unknown> = Promise.resolve()
  private swept = false
  private readonly uploads = new Map<string, Upload>()
  private readonly stages = new Set<Stage>()
  private readonly home: () => string

  constructor(home: () => string) { this.home = home }

  private queue<T>(work: () => Promise<T>): Promise<T> {
    const pending = this.tail.then(work)
    this.tail = pending.catch(() => {})
    return pending
  }

  private observeHome() {
    const home = this.home()
    if (home !== this.activeHome) {
      this.activeHome = home
      this.generation++
      if (!this.closed) void this.queue(() => this.clear())
    }
    return home
  }

  private run<T>(work: (home: string, check: () => void) => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(Error('Audio storage is closed.'))
    const home = this.observeHome()
    const generation = this.generation
    const check = () => {
      if (this.closed || home !== this.observeHome() || generation !== this.generation) {
        throw Error('Audio storage closed or Hobkin home changed.')
      }
    }
    return this.queue(async () => {
      check()
      return work(home, check)
    })
  }

  private async root(home: string, create = false) {
    const root = join(home, 'audio-notes')
    if (create) await mkdir(root, { recursive: true, mode: 0o700 })
    if (!(await lstat(root)).isDirectory()) throw Error('Invalid audio directory.')
    return root
  }

  private async stage(home: string, kind: 'upload' | 'preview'): Promise<Stage> {
    const root = await this.root(home, true)
    if (!this.swept) {
      // Stages from a process that never called close are not durable notes.
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || !/^\.(upload|preview)-[a-zA-Z0-9]{6}$/.test(entry.name)) continue
        const dir = join(root, entry.name)
        const directory = await lstat(dir).catch(() => null)
        const wav = await lstat(join(dir, 'input.wav')).catch(() => null)
        if (directory?.isDirectory() && Date.now() - Math.max(directory.mtimeMs, wav?.mtimeMs ?? 0) > ORPHAN_MS) {
          await rm(dir, { recursive: true, force: true }).catch(() => {})
        }
      }
      this.swept = true
    }
    const dir = await mkdtemp(join(root, `.${kind}-`))
    const stage = { dir, file: join(dir, 'input.wav') }
    this.stages.add(stage)
    return stage
  }

  private async release(stage: Stage) {
    if (this.stages.delete(stage)) await rm(stage.dir, { recursive: true, force: true }).catch(() => {})
  }

  private take(id: string) {
    const upload = this.uploads.get(id)
    if (upload) {
      this.uploads.delete(id)
      clearTimeout(upload.timer)
    }
    return upload
  }

  private async forget(id: string) {
    const upload = this.take(id)
    if (upload) await this.release(upload.stage)
  }

  private touch(id: string, upload: Upload) {
    clearTimeout(upload.timer)
    const timer = setTimeout(() => {
      void this.queue(async () => {
        if (this.uploads.get(id) === upload && upload.timer === timer) await this.forget(id)
      })
    }, STALE_UPLOAD_MS)
    upload.timer = timer
    timer.unref()
  }

  private async clear() {
    for (const upload of this.uploads.values()) clearTimeout(upload.timer)
    this.uploads.clear()
    await Promise.all([...this.stages].map(stage => this.release(stage)))
    this.swept = false
  }

  close(): Promise<void> {
    if (!this.closed) {
      this.closed = true
      return this.queue(() => this.clear())
    }
    return this.tail.then(() => {})
  }

  async append({ id, index, data }: { id: string; index: number; data: string }): Promise<void> {
    if (!validId.test(id) || !Number.isSafeInteger(index) || index < 0) throw Error('Invalid audio chunk reference.')
    return this.run(async (home, check) => {
      const current = this.uploads.get(id)
      if (index !== (current?.nextIndex ?? 0)) throw Error('Audio chunk is out of order.')
      let pcm: Buffer
      try { pcm = decode(data) } catch (error) {
        await this.forget(id)
        throw error
      }
      const upload = current ?? {
        stage: await this.stage(home, 'upload'), size: 0, nextIndex: 0, signal: new Signal(),
      }
      this.uploads.set(id, upload)
      try {
        if (upload.size + pcm.length > MAX_PCM_BYTES) throw Error('Audio recording is too large for a WAV file.')
        const handle = await open(upload.stage.file, current ? (constants.O_WRONLY | constants.O_NOFOLLOW) : 'wx', 0o600)
        try { await writeAt(handle, pcm, HEADER_BYTES + upload.size) } finally { await handle.close() }
        check()
        upload.signal.add(pcm, upload.size)
        upload.size += pcm.length
        upload.nextIndex++
        this.touch(id, upload)
      } catch (error) {
        await this.forget(id)
        throw error
      }
    })
  }

  async discard(id: string): Promise<void> {
    if (!validId.test(id)) throw Error('Invalid audio reference.')
    return this.run(async () => this.forget(id))
  }

  private completed(id: string, count: number) {
    const upload = this.uploads.get(id)
    if (!upload || !count || count !== upload.nextIndex) throw Error('Audio upload is incomplete.')
    return upload
  }

  private async seal(upload: Upload) {
    const header = Buffer.from(audioNoteWav(Buffer.alloc(0), VOICE_INPUT_RATE))
    header.writeUInt32LE(36 + upload.size, 4)
    header.writeUInt32LE(upload.size, 40)
    const handle = await open(upload.stage.file, constants.O_WRONLY | constants.O_NOFOLLOW)
    try { await writeAt(handle, header, 0) } finally { await handle.close() }
  }

  private async commit(home: string, check: () => void, id: string, stage: Stage, result: ReturnType<Signal['result']>): Promise<AudioNoteResult> {
    const directory = join(await this.root(home), id)
    const file = join(directory, 'input.wav')
    await mkdir(directory, { mode: 0o700 })
    try {
      check()
      await rename(stage.file, file)
      await this.release(stage)
      check()
      return { id, file, ...result }
    } catch (error) {
      await rm(directory, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }

  async finish({ id, count }: { id: string; count: number }): Promise<AudioNoteResult> {
    return this.run(async (home, check) => {
      const upload = this.completed(id, count)
      try {
        await this.seal(upload)
        return await this.commit(home, check, id, upload.stage, upload.signal.result(upload.size))
      } finally { await this.forget(id) }
    })
  }

  async create(data: string): Promise<AudioNoteResult> {
    return this.run(async (home, check) => {
      const pcm = decode(data)
      const id = randomUUID()
      const signal = new Signal()
      signal.add(pcm, 0)
      const stage = await this.stage(home, 'upload')
      try {
        const handle = await open(stage.file, 'wx', 0o600)
        try { await writeAt(handle, audioNoteWav(pcm, VOICE_INPUT_RATE), 0) } finally { await handle.close() }
        return await this.commit(home, check, id, stage, signal.result(pcm.length))
      } finally { await this.release(stage) }
    })
  }

  private async saved(home: string, id: string, side: 'input' | 'reply') {
    if (!validId.test(id) || (side !== 'input' && side !== 'reply')) throw Error('Invalid audio reference.')
    const directory = join(await this.root(home), id)
    if (!(await lstat(directory)).isDirectory()) throw Error('Invalid audio directory.')
    const file = join(directory, side + '.wav')
    const handle = await open(file, READ_FLAGS)
    try {
      const info = await handle.stat()
      if (!info.isFile()) throw Error('Invalid audio file.')
      return { file, handle, size: info.size }
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  async read(id: string, side: 'input' | 'reply'): Promise<string> {
    return this.run(async (home, check) => {
      const { handle, size } = await this.saved(home, id, side)
      let bytes: Buffer
      try {
        if (size > READ_LIMIT) throw Error('Audio is too long for web playback.')
        bytes = await readAt(handle, size, 0)
      } finally { await handle.close() }
      check()
      return bytes.toString('base64')
    })
  }

  private preview(stage: Stage, size: number): Playback {
    return {
      file: stage.file,
      durationMs: Math.ceil(size / BYTES_PER_MS),
      cleanup: () => { void this.queue(() => this.release(stage)) },
    }
  }

  async playback(clip: Clip): Promise<Playback> {
    return this.run(async (home, check) => {
      if ('id' in clip) {
        const { file, handle, size } = await this.saved(home, clip.id, clip.side)
        let durationMs: number
        try { durationMs = await savedDuration(handle, size) } finally { await handle.close() }
        check()
        return { file, durationMs, cleanup: () => {} }
      }
      if ('upload' in clip) {
        const upload = this.completed(clip.upload, clip.count)
        // A preview owns this one-use upload from here on. Neither Send nor another
        // append can touch the samples, and the playback callback removes the stage.
        this.take(clip.upload)
        try {
          await this.seal(upload)
          check()
          return this.preview(upload.stage, upload.size)
        } catch (error) {
          await this.release(upload.stage)
          throw error
        }
      }
      const pcm = decode(clip.data)
      const stage = await this.stage(home, 'preview')
      try {
        const handle = await open(stage.file, 'wx', 0o600)
        try { await writeAt(handle, audioNoteWav(pcm, VOICE_INPUT_RATE), 0) } finally { await handle.close() }
        check()
        return this.preview(stage, pcm.length)
      } catch (error) {
        await this.release(stage)
        throw error
      }
    })
  }
}
