import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import type { SwarmProposal } from './contract.ts'

type Restored = { key: string; id: string; name: string }[]
/** `restored` is the host's own record of an approval that got its agents back but could not open the room. */
type Saved = SwarmProposal & { restored?: Restored }

const kept = 20

/** The conferences agents asked for, in one small file. Without a path they last as long as the object does. */
export class SwarmProposals {
  readonly #path?: string
  #rows: Saved[] = []

  constructor(path?: string) {
    this.#path = path
    if (!path) return
    let text
    try { text = readFileSync(path, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    try {
      const rows = JSON.parse(text)
      if (!Array.isArray(rows)) throw Error('Not a list')
      this.#rows = rows
    } catch {
      // A damaged file must not keep the user out of their rooms. Keep it aside instead of writing over it.
      renameSync(path, `${path}.unreadable`)
    }
  }

  #write(rows: Saved[]) {
    if (!this.#path) return
    const next = `${this.#path}.${crypto.randomUUID()}.tmp`
    writeFileSync(next, JSON.stringify(rows), { mode: 0o600, flag: 'wx' })
    renameSync(next, this.#path)
  }

  #pending(id: string) {
    const row = this.#rows.find(row => row.id === id)
    if (!row) throw Error('This conference proposal no longer exists.')
    if (row.status !== 'pending') throw Error(`This conference proposal was already ${row.status}.`)
    return row
  }

  #replace(id: string, change: Partial<Saved>) {
    this.#pending(id)
    return this.#rows.map(row => row.id === id ? { ...row, ...change } : row)
  }

  /** Newest first. */
  list(): SwarmProposal[] {
    return this.#rows.map(({ restored: _restored, ...proposal }) => structuredClone(proposal))
  }

  get(id: string): SwarmProposal | undefined { return this.list().find(row => row.id === id) }

  create(proposal: SwarmProposal) {
    const rows = [structuredClone(proposal), ...this.#rows].slice(0, kept)
    this.#write(rows)
    this.#rows = rows
  }

  /** The agents an earlier, unfinished approval already brought back. */
  restored(id: string): Restored | undefined { return this.#rows.find(row => row.id === id)?.restored }

  // The next two record what already happened, so this process believes them even if the disk refuses the write.
  // Forgetting either one could bring the same agents back twice.
  keepRestored(id: string, restored: Restored) {
    this.#rows = this.#replace(id, { restored })
    this.#write(this.#rows)
  }

  markApproved(id: string, roomId: string) {
    this.#rows = this.#replace(id, { status: 'approved', roomId, restored: undefined })
    this.#write(this.#rows)
  }

  markDismissed(id: string) {
    const rows = this.#replace(id, { status: 'dismissed', restored: undefined })
    this.#write(rows)
    this.#rows = rows
  }
}
