import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, rename, rm, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import {
  MAX_UPLOAD_BYTES,
  messageWithFiles,
  UPLOAD_PIECE_BYTES,
  UPLOAD_REPORT,
  UPLOAD_WINDOW,
  UPLOADS_PER_MESSAGE,
  type PhoneFile,
  type UploadError,
  type UploadFile,
  type UploadState,
} from '#shared/remote/uploads.ts'

/** Files that no message has named yet. No name of a file begins with a dot, so nothing else is called that. */
const COMING = '.coming'
/** What is here of a file, until all of it is. */
const PART = '.part'
const UNSENT_MS = 24 * 60 * 60 * 1000
const SWEEP_INTERVAL_MS = 60 * 60 * 1000
/** Aggregate cap on pending/unsent files waiting in `.coming`, preventing disk exhaustion across concurrent opens. */
export const MAX_PENDING_UPLOAD_BYTES = 512 * 1024 * 1024
const READ_BYTES = 1024 * 1024

const STEM_MOST = 60
const NAME_BYTES = 200

/** A name that is safe in a path, in a shell and in a Markdown link, and still says what the file is. */
export function fileNameFor(name: string): string {
  const clean = name.normalize('NFC').replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '-')
  const dot = clean.lastIndexOf('.')
  const extension = dot > 0 && /^\.[\p{L}\p{N}]{1,16}$/u.test(clean.slice(dot)) ? clean.slice(dot) : ''
  const stem = [...clean.slice(0, extension ? dot : undefined).replace(/^[.-]+|[.-]+$/g, '')].slice(0, STEM_MOST)
  while (Buffer.byteLength(stem.join('') + extension) > NAME_BYTES) stem.pop()
  return (stem.join('') || 'file') + extension
}

const piecesOf = ({ bytes }: UploadFile) => Math.ceil(bytes / UPLOAD_PIECE_BYTES)
const namesIn = (folder: string): Promise<string[]> => readdir(folder).catch(() => [])
/** The whole file in a folder of one. Undefined while it is still coming, or not there. */
const wholeIn = async (folder: string): Promise<string | undefined> => (await namesIn(folder)).find((name) => !name.startsWith('.'))

/** A file whose pieces are arriving. */
interface Coming {
  readonly file: UploadFile
  readonly handle: FileHandle
  have: number
}

/**
 * The files the phone brought, in `phone-files` of Hobkin's folder, each in a folder of its own. One that is still
 * coming, or that no message has named yet, waits in `.coming`. The message that names it moves it out, so an agent only
 * ever sees whole files. What nobody sent within a day goes with the first file that comes after a restart.
 * `_specs/tla/remote/RemoteUpload.tla` is the model of it.
 */
export class PhoneFiles {
  readonly #root: () => string
  readonly #maxPendingBytes: number
  readonly #now: () => number
  readonly #coming = new Map<string, Coming>()
  /** The last thing asked for each file. The next one waits for it, whichever session asks. */
  readonly #last = new Map<string, Promise<unknown>>()
  #sweeping: Promise<void> | null = null
  #lastSweepAt = 0

  constructor(root: () => string, { maxPendingBytes = MAX_PENDING_UPLOAD_BYTES, now = Date.now }: { maxPendingBytes?: number; now?: () => number } = {}) {
    this.#root = root
    this.#maxPendingBytes = maxPendingBytes
    this.#now = now
  }

  get folder(): string {
    return join(this.#root(), 'phone-files')
  }

  /** How much of a file is here, once everything that was taken of it before is on the disk. */
  open(id: string, file: UploadFile): Promise<UploadState> {
    return this.#inTurn(id, () => this.#find(id, file))
  }

  /** Writes the next piece. After the last one the whole file is held against its sum, and one that is wrong goes away. */
  take(id: string, index: number, piece: Uint8Array): Promise<UploadState> {
    return this.#inTurn(id, async (): Promise<UploadState> => {
      const coming = this.#coming.get(id), at = index * UPLOAD_PIECE_BYTES
      if (!coming || index !== coming.have || piece.length !== Math.min(UPLOAD_PIECE_BYTES, coming.file.bytes - at)) throw Error('Not the piece that comes next')
      const { bytesWritten } = await coming.handle.write(piece, 0, piece.length, at)
      if (bytesWritten < piece.length) throw Object.assign(Error('The disk is full'), { code: 'ENOSPC' })
      coming.have++
      const pieces = piecesOf(coming.file)
      if (coming.have < pieces) return { state: 'part', have: coming.have }
      return (await this.#isRight(id, coming)) ? { state: 'whole', have: pieces } : { state: 'broken', have: 0 }
    })
  }

  /** Nothing more of this file comes for now. What is here stays. */
  rest(id: string): Promise<void> {
    return this.#inTurn(id, () => this.#close(id))
  }

  /** The user took this file back. One that an agent has stays. */
  forget(id: string): Promise<void> {
    return this.#inTurn(id, async () => {
      await this.#close(id)
      await rm(this.#waiting(id), { recursive: true, force: true })
    })
  }

  /**
   * Lets `send` give an agent the words together with where the files they name are. When it cannot, the files wait
   * here again, for the phone to send them once more or to take them back.
   */
  async sendWith<Answer>(ids: readonly string[] | undefined, words: string, send: (text: string) => Promise<Answer>): Promise<Answer> {
    const files: PhoneFile[] = [], moved: string[] = []
    try {
      for (const id of ids ?? []) files.push(await this.#inTurn(id, () => this.#give(id, moved)))
      return await send(messageWithFiles(words, files))
    } catch (error) {
      for (const id of moved) await this.#inTurn(id, () => rename(this.#given(id), this.#waiting(id))).catch(() => {})
      throw error
    }
  }

  #waiting(id: string): string {
    return join(this.folder, COMING, id)
  }
  #given(id: string): string {
    return join(this.folder, id)
  }

  #inTurn<Answer>(id: string, work: () => Promise<Answer>): Promise<Answer> {
    const turn = (this.#last.get(id) ?? Promise.resolve()).then(work, work)
    this.#last.set(id, turn)
    const done = () => {
      if (this.#last.get(id) === turn) this.#last.delete(id)
    }
    turn.then(done, done)
    return turn
  }

  async #find(id: string, file: UploadFile): Promise<UploadState> {
    await this.#maybeSweep()
    await this.#close(id)
    const pieces = piecesOf(file), folder = this.#waiting(id)
    // An agent may have changed what it got, and has it all the same.
    if ((await wholeIn(folder)) || (await wholeIn(this.#given(id)))) return { state: 'whole', have: pieces }
    const otherPending = await this.#pendingBytes(id)
    if (otherPending + file.bytes > this.#maxPendingBytes) throw Object.assign(Error('Pending uploads limit reached'), { code: 'ENOSPC' })
    await mkdir(folder, { recursive: true, mode: 0o700 })
    const handle = await open(join(folder, PART), constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW, 0o600)
    const coming: Coming = { file, handle, have: 0 }
    this.#coming.set(id, coming)
    const { size } = await handle.stat()
    if (size > file.bytes) await handle.truncate(0)
    else coming.have = size === file.bytes ? pieces : Math.floor(size / UPLOAD_PIECE_BYTES)
    if (coming.have < pieces) return { state: 'part', have: coming.have }
    return (await this.#isRight(id, coming)) ? { state: 'whole', have: pieces } : this.#find(id, file)
  }

  async #maybeSweep(): Promise<void> {
    if (this.#sweeping) return this.#sweeping
    const now = this.#now()
    if (this.#lastSweepAt > 0 && now - this.#lastSweepAt < SWEEP_INTERVAL_MS) return
    this.#lastSweepAt = now
    const job = this.#sweep().catch(() => {}).finally(() => {
      if (this.#sweeping === job) this.#sweeping = null
    })
    this.#sweeping = job
    return job
  }

  async #pendingBytes(excludeId: string): Promise<number> {
    let total = 0
    const accounted = new Set<string>([excludeId])
    for (const [id, coming] of this.#coming) {
      if (id === excludeId) continue
      accounted.add(id)
      total += coming.file.bytes
    }
    const place = join(this.folder, COMING)
    for (const id of await namesIn(place)) {
      if (accounted.has(id)) continue
      const folder = join(place, id)
      for (const name of await namesIn(folder)) {
        try { total += (await lstat(join(folder, name))).size } catch { /* gone */ }
      }
    }
    return total
  }

  /** Whether the file is what the phone said it is. It gets its name then, and is gone otherwise. */
  async #isRight(id: string, { file, handle }: Coming): Promise<boolean> {
    await handle.sync()
    const sum = createHash('sha256'), some = Buffer.allocUnsafe(READ_BYTES)
    for (let at = 0; at < file.bytes; ) {
      const { bytesRead } = await handle.read(some, 0, some.length, at)
      if (!bytesRead) break
      sum.update(some.subarray(0, bytesRead))
      at += bytesRead
    }
    await this.#close(id)
    const folder = this.#waiting(id), isRight = sum.digest('hex') === file.sha256
    if (isRight) await rename(join(folder, PART), join(folder, fileNameFor(file.name)))
    else await rm(folder, { recursive: true, force: true })
    return isRight
  }

  async #give(id: string, moved: string[]): Promise<PhoneFile> {
    const waiting = await wholeIn(this.#waiting(id))
    if (waiting) {
      await rename(this.#waiting(id), this.#given(id))
      moved.push(id)
    }
    const name = waiting ?? (await wholeIn(this.#given(id)))
    if (!name) throw Error('A file of this message is not here')
    const path = join(this.#given(id), name)
    return { name, path, bytes: (await lstat(path)).size }
  }

  async #close(id: string): Promise<void> {
    const coming = this.#coming.get(id)
    this.#coming.delete(id)
    await coming?.handle.close()
  }

  async #sweep(): Promise<void> {
    const place = join(this.folder, COMING), before = this.#now() - UNSENT_MS
    for (const id of await namesIn(place)) {
      const folder = join(place, id)
      const changed = await Promise.all([folder, ...(await namesIn(folder)).map((name) => join(folder, name))].map(async (path) => (await lstat(path)).mtimeMs))
      if (Math.max(...changed) < before) await rm(folder, { recursive: true, force: true })
    }
  }
}

export interface RemoteUploadsOptions {
  lease: string
  signal: AbortSignal
  files: PhoneFiles
  /** Whether the relay would still carry so much of a file today. */
  hasRoomFor: (bytes: number) => Promise<boolean>
  send: (control: Record<string, unknown>) => void
}

/** The part of the phone in one session: `told` is how many pieces it heard are here, `waiting` how many are not written yet, `reserved` the remaining bytes held against the daily cap. */
interface Open {
  told: number
  waiting: number
  reserved: number
}

/** What the phone brings over one session. It asks for each file first, and pieces of any other go nowhere. */
export class RemoteUploads {
  readonly #options: RemoteUploadsOptions
  readonly #open = new Map<string, Open>()
  #admitting: Promise<void> = Promise.resolve()
  #isOver = false

  constructor(options: RemoteUploadsOptions) {
    this.#options = options
    options.signal.addEventListener('abort', () => this.#end(), { once: true })
    if (options.signal.aborted) this.#end()
  }

  #reservedBytes(): number {
    let total = 0
    for (const row of this.#open.values()) total += row.reserved
    return total
  }

  open(id: string, file: UploadFile): void {
    if (this.#isOver) return
    const isMore = !this.#open.has(id)
    const row: Open = { told: 0, waiting: 0, reserved: 0 }
    this.#open.set(id, row)
    if (file.bytes > MAX_UPLOAD_BYTES) return this.#fail(id, row, 'too_large')
    if (isMore && this.#open.size > UPLOADS_PER_MESSAGE) return this.#fail(id, row, 'unavailable')
    const { files, hasRoomFor } = this.#options
    // Serialize quota admission so concurrent opens never race past the daily cap or mutually reject each other.
    const check = this.#admitting.then(async () => {
      if (this.#open.get(id) !== row) return
      const state = await files.open(id, file)
      if (this.#open.get(id) !== row) return
      row.told = state.have
      if (state.state !== 'part') {
        row.reserved = 0
        this.#say(id, row, state)
        return
      }
      const need = Math.max(0, file.bytes - state.have * UPLOAD_PIECE_BYTES)
      if (!(await hasRoomFor(this.#reservedBytes() + need))) {
        this.#fail(id, row, 'too_much_today')
        return
      }
      if (this.#open.get(id) !== row) return
      row.reserved = need
      this.#say(id, row, state)
    }).catch((error: unknown) => this.#fail(id, row, errorOf(error)))
    this.#admitting = check.then(() => {}, () => {})
  }

  take(id: string, index: number, piece: Uint8Array): void {
    const row = this.#open.get(id)
    // What was still on its way when this file was over is no harm.
    if (!row) return
    if (row.waiting === UPLOAD_WINDOW) return this.#fail(id, row, 'unavailable')
    row.waiting++
    row.reserved = Math.max(0, row.reserved - piece.length)
    void this.#options.files.take(id, index, piece).then((state) => {
      row.waiting--
      if (state.state !== 'part' || state.have >= row.told + UPLOAD_REPORT) this.#say(id, row, state)
    }).catch((error: unknown) => this.#fail(id, row, errorOf(error)))
  }

  cancel(id: string): void {
    this.#open.delete(id)
    void this.#options.files.forget(id).catch(() => {})
  }

  #fail(id: string, row: Open, error_code: UploadError): void {
    if (this.#open.get(id) !== row) return
    void this.#options.files.rest(id).catch(() => {})
    this.#say(id, row, { state: 'failed', have: row.told, error_code })
  }

  #say(id: string, row: Open, state: UploadState): void {
    if (this.#open.get(id) !== row) return
    row.told = state.have
    if (state.state !== 'part') this.#open.delete(id)
    try {
      this.#options.send({ type: 'upload_state', lease_id: this.#options.lease, upload_id: id, ...state })
    } catch {
      this.#end()
    }
  }

  /** The connection is over. What the Mac took is still written, and the phone goes on from there over the next one. */
  #end(): void {
    this.#isOver = true
    for (const id of this.#open.keys()) void this.#options.files.rest(id).catch(() => {})
    this.#open.clear()
  }
}

function errorOf(error: unknown): UploadError {
  const code = (error as { code?: unknown } | null)?.code
  return code === 'ENOSPC' || code === 'EDQUOT' ? 'no_room' : 'unavailable'
}
