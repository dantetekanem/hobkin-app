import { realpathSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { HobkinCreation } from 'hobkin/src/cli/application.mjs'
import { HOBKIN_ID, type HobkinConversation, type HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { SourceUpdaterOwner } from '#shared/protocol/snapshot.ts'

/** A local checkout identity survives a fast-forward, but not replacing the checkout at the same path. */
export function checkoutIdentity(repo: string): string | null {
  try {
    const path = realpathSync(repo)
    const folder = statSync(path)
    const git = statSync(join(path, '.git'))
    return JSON.stringify([path, folder.dev, folder.ino, git.dev, git.ino])
  } catch { return null }
}

type Seat = { home: string; epoch: string }
type Started = { id: string; run: string | null }

/** Host-local custody, never inferred from titles, a current turn, or an arbitrary conversation.
 * Losing the native execution owner (including a host restart) loses this evidence. */
export class SourceUpdaterRecord {
  private record: { seat: Seat; checkout: string; proof: SourceUpdaterOwner } | null = null
  private readonly repo: string
  private readonly checkout: (repo: string) => string | null

  constructor(repo: string, checkout = checkoutIdentity) {
    this.repo = repo
    this.checkout = checkout
  }

  async start<T extends Started>(seat: () => Seat | null, begin: (created: (proof: HobkinCreation) => void) => Promise<T> | T, read: (id: string) => Promise<HobkinConversation> | HobkinConversation): Promise<T> {
    const before = seat()
    const checkout = this.checkout(this.repo)
    const creations: HobkinCreation[] = []
    const started = await begin(proof => creations.push({ ...proof }))
    const [creation] = creations
    // A successful original launch supersedes any old proof, even if the new row cannot be attested.
    this.record = null
    if (!before || !checkout || !HOBKIN_ID.test(started.id) || !started.run || seat() !== before ||
      creations.length !== 1 || !creation || creation.id !== started.id || creation.run !== started.run ||
      !creation.createdAt || !Number.isFinite(Date.parse(creation.createdAt))) return started
    try {
      const { hobkin, turns } = await read(started.id)
      const first = turns[0]
      if (seat() !== before || this.checkout(this.repo) !== checkout || hobkin.id !== started.id ||
        (hobkin.cwd !== this.repo && this.checkout(hobkin.cwd) !== checkout) || hobkin.createdAt !== creation.createdAt ||
        first?.n !== 1 || first.run !== started.run || (first.from && first.from.kind !== 'user')) return started
      this.record = { seat: before, checkout, proof: { home: before.home, epoch: before.epoch, id: hobkin.id, createdAt: creation.createdAt } }
    } catch { /* A launch already happened; a failed attestation must not turn it into a failed launch. */ }
    return started
  }

  /** A replacement/ended row is not recoverable by ID, even if it reappears at a later publish. */
  current(seat: Seat | null, rows: readonly HobkinSummary[] | undefined): SourceUpdaterOwner | null {
    const record = this.record
    if (!record) return null
    if (record.seat !== seat || this.checkout(this.repo) !== record.checkout) { this.record = null; return null }
    if (!rows) return null
    let matched: HobkinSummary | null = null
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!
      if (row.id !== record.proof.id) continue
      if (matched) { this.record = null; return null }
      matched = row
    }
    if (!matched || matched.createdAt !== record.proof.createdAt ||
      (matched.cwd !== this.repo && this.checkout(matched.cwd) !== record.checkout)) { this.record = null; return null }
    return record.proof
  }
}
