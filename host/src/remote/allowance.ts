import { readFileSync } from 'node:fs'
import { atomicJson } from 'hobkin/src/cli/config.mjs'
import { isObject } from '#shared/remote/canonical.ts'

/**
 * The relay carries so much for one account in a day (UTC), both ways together. Once that is used up it carries
 * nothing more until the next one, and the phone cannot reach this Mac at all. A few long videos would do that, so
 * this counts what passes and says whether a file still fits.
 */

const MiB = 1024 * 1024
const DAY_MS = 24 * 60 * 60 * 1000
const READ_AGAIN_MS = 60 * 60 * 1000
/** What the smallest plan has, for a server that does not say. */
const LEAST_DAILY_BYTES = 250 * MiB
/** Files take no more of a day than this. The rest is for messages and calls. */
const FOR_FILES = 0.8
/** 12,000 bytes of a file are 16,000 characters of a frame of about 16,250. */
const ON_THE_WAY = 1.36
const KEEP_EVERY = 4 * MiB

export interface RelayDayOptions {
  /** Where the count is kept, since a restart of the host does not start a new day. */
  file: () => string
  /** What the account's plan allows in a day. Null when nobody can say. */
  read: () => Promise<number | null>
  now?: () => number
}

export class RelayDay {
  readonly #options: RelayDayOptions
  readonly #now: () => number
  #count: { day: number; bytes: number; kept: number } | null = null
  #daily: { at: number; bytes: number } | null = null

  constructor(options: RelayDayOptions) {
    this.#options = options
    this.#now = options.now ?? Date.now
  }

  /** So many bytes went to the relay or came from it. */
  passed(bytes: number): void {
    const count = this.#today()
    count.bytes += bytes
    if (count.bytes - count.kept < KEEP_EVERY) return
    count.kept = count.bytes
    try {
      atomicJson(this.#options.file(), { day: count.day, bytes: count.bytes })
    } catch {
      // It counts on, and tries again with the next few.
    }
  }

  async hasRoomFor(bytes: number): Promise<boolean> {
    const daily = await this.#allowed()
    return this.#today().bytes + bytes * ON_THE_WAY <= daily * FOR_FILES
  }

  #today() {
    const day = Math.floor(this.#now() / DAY_MS)
    if (!this.#count) {
      let bytes = 0
      try {
        const kept: unknown = JSON.parse(readFileSync(this.#options.file(), 'utf8'))
        if (isObject(kept) && kept.day === day && typeof kept.bytes === 'number' && kept.bytes > 0) bytes = kept.bytes
      } catch {
        // Nothing was kept, or nothing that can be read.
      }
      this.#count = { day, bytes, kept: bytes }
    }
    if (this.#count.day !== day) this.#count = { day, bytes: 0, kept: 0 }
    return this.#count
  }

  async #allowed(): Promise<number> {
    if (this.#daily && this.#now() - this.#daily.at < READ_AGAIN_MS) return this.#daily.bytes
    const bytes = await this.#options.read().catch(() => null)
    if (bytes === null) return this.#daily?.bytes ?? LEAST_DAILY_BYTES
    this.#daily = { at: this.#now(), bytes }
    return bytes
  }
}
