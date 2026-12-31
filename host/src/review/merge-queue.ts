import type { MergeAsked, MergePhase } from '#shared/review/status.ts'
import { codeHostWords, fill, readPromptFile, titled, untrustedInline } from './agent-prompt.ts'

/**
 * Per-repository FIFO background merge queue for user-confirmed `approve-merge` orders.
 *
 * Each repository runs at most one merge order at a time so sequential approvals in the same repo
 * serialize cleanly instead of racing on `main`. When a merge conflicts or is behind its base
 * branch (either upfront or after an earlier queued merge lands), the queue automatically spawns
 * at most one durable agent per order to resolve conflicts, run tests, and finish the merge.
 * Any non-fixable refusal or failed fix marks the order `failed` and immediately advances the
 * queue to the next item so one blocked change never stalls the rest.
 */

/** A merge error that an automated conflict/blocker fix agent can resolve cleanly. */
export class FixableMergeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FixableMergeError'
  }
}

const NON_FIXABLE = /not yours|not open|closed already|no longer lists|has changed since|moved since|moved to|built at|not open at the confirmed commit|layer \d+ of|confirm the new branch|uncommitted|local edits|not signed in|authentication|permission|\b401\b|\b403\b|bypass|required approving review|review is required|code owner|not mergeable.*draft|still reports this pull request as a draft/i
const FIXABLE = /conflicts? with|merge conflict|has conflicts|is behind|behind its base|mergeable_state|not mergeable|not clean|\bDIRTY\b|\bBEHIND\b|\bCONFLICTING\b|base branch was modified|cannot be cleanly|failed to fast-forward|rebase and resolve|rebase it|needs an update|required checks?.*failed|checks? failed|failing checks?/i

/** Whether a merge error represents a conflict, stale base, or fixable check failure rather than a hard safety refusal. */
export function isFixableMergeError(error: unknown): boolean {
  if (error instanceof FixableMergeError) return true
  const text = error instanceof Error ? error.message : String(error)
  if (NON_FIXABLE.test(text)) return false
  return FIXABLE.test(text)
}

export interface MergeFixFacts {
  id: string
  title: string
  repository: string
  folder: string | null
  branch: string | null
  base: string
  head: string
  reason: string
  kind: 'own' | 'mine'
  slug?: string
  item?: string
  pull?: { number: number; address: string; method: 'squash' | 'merge' | 'rebase'; host?: string }
}

export interface MergeFixEnd {
  status: 'completed' | 'failed' | 'interrupted' | 'ended'
  said: string
}

export interface BackgroundMergeSeat {
  /** Starts one durable agent to resolve conflicts, verify tests, and finish the confirmed merge. */
  startFix: (facts: MergeFixFacts) => Promise<{ id: string }>
  /** Waits until the spawned agent finishes its turn (or ends/fails) without polling loops. */
  waitFix: (hobkinId: string, signal: AbortSignal) => Promise<MergeFixEnd>
}

export type AfterFixOutcome =
  | { outcome: 'merged'; message: string }
  | { outcome: 'waiting'; message: string }
  | { outcome: 'failed'; why: string }

export interface MergeOrderInput {
  id: string
  repoKey: string
  at: string
  confirm: string
  base: string
  /** Executes the pinned merge. Throw `FixableMergeError` (or any fixable conflict error) to auto-spawn a conflict-fix agent. */
  execute: () => Promise<{ message: string; waiting?: string }>
  /** Builds facts for the conflict-fix agent if needed. Returning null skips agent spawn and reports the error directly. */
  fixFacts?: () => Promise<MergeFixFacts | null>
  /** Verifies state after the conflict-fix agent finishes, completing the merge if clean or reporting the blocker. */
  afterFix?: (hobkinId: string, end: MergeFixEnd) => Promise<AfterFixOutcome>
  onUpdate: (asked: MergeAsked) => void
  onMerged: (message: string) => Promise<void> | void
  onWaiting: (message: string) => void
  onFailed: (why: string, hobkin?: string) => void
}

const template = readPromptFile(new URL('./merge-fix.md', import.meta.url))
const NOT_KNOWN = 'not known to Hobkin: verify with git'

/** Prompt given to the durable agent spawned when an approved merge hits conflicts or fixable blockers. */
export function mergeFixPrompt(facts: MergeFixFacts): string {
  const host = codeHostWords(facts.pull)
  const pull = facts.pull
    ? fill(template.part('pull'), {
        number: String(facts.pull.number),
        address: untrustedInline(facts.pull.address),
        method: facts.pull.method,
      })
    : fill(template.part('no pull'), {
        slug: untrustedInline(facts.slug ?? facts.repository),
        item: untrustedInline(facts.item ?? facts.id),
      })
  const finishKey = facts.pull ? (facts.pull.host ? 'finish named-host' : 'finish pull') : 'finish local'
  const finish = fill(template.part(finishKey), {
    slug: untrustedInline(facts.slug ?? facts.repository),
    item: untrustedInline(facts.item ?? facts.id),
    branch: facts.branch ? untrustedInline(facts.branch) : NOT_KNOWN,
    base: untrustedInline(facts.base),
    address: facts.pull ? untrustedInline(facts.pull.address) : '',
    method: facts.pull?.method ?? 'merge',
    host,
  })
  return fill(template.main, {
    id: untrustedInline(facts.id),
    title: untrustedInline(facts.title),
    repository: untrustedInline(facts.repository),
    folder: facts.folder ?? NOT_KNOWN,
    branch: facts.branch ? untrustedInline(facts.branch) : NOT_KNOWN,
    base: untrustedInline(facts.base),
    head: untrustedInline(facts.head),
    reason: untrustedInline(facts.reason),
    pull,
    finish,
  })
}

/** Concise title for the conflict-fix durable agent. */
export function mergeFixTitle(facts: Pick<MergeFixFacts, 'title' | 'pull'>): string {
  const prefix = facts.pull ? `Merge fix PR #${facts.pull.number}` : 'Merge fix'
  return titled(prefix, facts.title)
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

interface RepoQueue {
  active: ActiveEntry | null
  queued: ActiveEntry[]
}

interface ActiveEntry {
  order: MergeOrderInput
  phase: MergePhase
  agentSpawned: boolean
  hobkin?: string
  done: Promise<void>
  resolve: () => void
}

function queuedMessage(base: string, ahead: number): string {
  return ahead > 0 ? `Queued to merge into ${base} (${ahead} ahead).` : `Queued to merge into ${base}.`
}

export class BackgroundMergeQueue {
  private readonly repos = new Map<string, RepoQueue>()
  private readonly byId = new Map<string, { repoKey: string; entry: ActiveEntry }>()
  private readonly controller = new AbortController()
  private closed = false
  private readonly seat: BackgroundMergeSeat | undefined

  constructor(seat?: BackgroundMergeSeat) {
    this.seat = seat
  }

  /** Whether this review already has a merge order queued, merging, or fixing conflicts. */
  has(id: string): boolean {
    return this.byId.has(id)
  }

  /** Total queued or running merge orders across all repositories. */
  size(): number {
    return this.byId.size
  }

  /** Enqueues a confirmed merge order onto its repository's FIFO queue. Duplicate calls for an active review join idempotently. */
  enqueue(order: MergeOrderInput): { alreadyQueued: boolean; ahead: number; asked: MergeAsked } {
    const existing = this.byId.get(order.id)
    if (existing) {
      const ahead = this.aheadOf(existing.repoKey, order.id)
      const asked = this.askedOf(existing.entry, ahead)
      return { alreadyQueued: true, ahead, asked }
    }
    if (this.closed) {
      throw new Error('Hobkin is shutting down, so no new merge was queued.')
    }
    let resolve!: () => void
    const done = new Promise<void>((r) => {
      resolve = r
    })
    const entry: ActiveEntry = { order, phase: 'queued', agentSpawned: false, done, resolve }
    const queue = this.queueOf(order.repoKey)
    queue.queued.push(entry)
    this.byId.set(order.id, { repoKey: order.repoKey, entry })
    const ahead = this.aheadOf(order.repoKey, order.id)
    const asked = this.askedOf(entry, ahead)
    order.onUpdate(asked)
    // Start draining asynchronously so the caller receives the immediate queued receipt first.
    queueMicrotask(() => void this.drain(order.repoKey))
    return { alreadyQueued: false, ahead, asked }
  }

  /** Resolves once the named review's merge order (or all queued orders when omitted) finishes. */
  async settled(id?: string): Promise<void> {
    if (id) {
      await this.byId.get(id)?.entry.done
      return
    }
    while (this.byId.size > 0) {
      const all = [...this.byId.values()].map(({ entry }) => entry.done)
      await Promise.all(all)
    }
  }

  /** Stops waiting on in-flight fixes during host shutdown and cancels unstarted queued entries cleanly. */
  close(): void {
    if (this.closed) return
    this.closed = true
    this.controller.abort()
    for (const [repoKey, queue] of this.repos) {
      const pending = queue.queued.splice(0)
      for (const entry of pending) {
        this.byId.delete(entry.order.id)
        entry.order.onFailed('Hobkin stopped before this queued merge ran.')
        entry.resolve()
      }
      if (!queue.active) this.repos.delete(repoKey)
    }
  }

  private queueOf(repoKey: string): RepoQueue {
    let queue = this.repos.get(repoKey)
    if (!queue) {
      queue = { active: null, queued: [] }
      this.repos.set(repoKey, queue)
    }
    return queue
  }

  private aheadOf(repoKey: string, id: string): number {
    const queue = this.repos.get(repoKey)
    if (!queue) return 0
    if (queue.active?.order.id === id) return 0
    const index = queue.queued.findIndex((entry) => entry.order.id === id)
    if (index < 0) return 0
    return (queue.active ? 1 : 0) + index
  }

  private askedOf(entry: ActiveEntry, ahead: number): MergeAsked {
    const { at, confirm, base } = entry.order
    if (entry.phase === 'queued') {
      return { at, state: 'merging', phase: 'queued', ahead, confirm, message: queuedMessage(base, ahead) }
    }
    if (entry.phase === 'fixing') {
      return {
        at,
        state: 'merging',
        phase: 'fixing',
        confirm,
        ...(entry.hobkin ? { hobkin: entry.hobkin } : {}),
        message: `Resolving conflicts with ${base} and running checks…`,
      }
    }
    return { at, state: 'merging', phase: 'merging', confirm, message: `Merging into ${base}…` }
  }

  private broadcastQueued(repoKey: string): void {
    const queue = this.repos.get(repoKey)
    if (!queue) return
    const offset = queue.active ? 1 : 0
    queue.queued.forEach((entry, index) => {
      entry.order.onUpdate(this.askedOf(entry, offset + index))
    })
  }

  private async drain(repoKey: string): Promise<void> {
    if (this.closed) return
    const queue = this.repos.get(repoKey)
    if (!queue || queue.active) return
    const next = queue.queued.shift()
    if (!next) {
      this.repos.delete(repoKey)
      return
    }
    queue.active = next
    next.phase = 'merging'
    next.order.onUpdate(this.askedOf(next, 0))
    this.broadcastQueued(repoKey)
    try {
      await this.runEntry(next)
    } finally {
      queue.active = null
      this.byId.delete(next.order.id)
      next.resolve()
      if (this.closed) {
        if (queue.queued.length === 0) this.repos.delete(repoKey)
      } else if (queue.queued.length > 0) {
        this.broadcastQueued(repoKey)
        void this.drain(repoKey)
      } else {
        this.repos.delete(repoKey)
      }
    }
  }

  private async runEntry(entry: ActiveEntry): Promise<void> {
    const { order } = entry
    try {
      const done = await order.execute()
      if (done.waiting != null) {
        order.onWaiting(done.waiting)
      } else {
        await order.onMerged(done.message)
      }
      return
    } catch (error) {
      if (this.closed) {
        order.onFailed('Hobkin stopped before this merge finished.')
        return
      }
      if (!this.seat || entry.agentSpawned || !isFixableMergeError(error)) {
        order.onFailed(messageOf(error))
        return
      }
      await this.runConflictFix(entry, messageOf(error))
    }
  }

  private async runConflictFix(entry: ActiveEntry, reason: string): Promise<void> {
    const { order } = entry
    const facts = await order.fixFacts?.().catch(() => null)
    if (!facts || !facts.folder || !facts.branch) {
      order.onFailed(reason)
      return
    }
    entry.agentSpawned = true
    let hobkinId: string
    try {
      const started = await this.seat!.startFix({ ...facts, reason })
      hobkinId = started.id
    } catch (spawnError) {
      order.onFailed(`${reason} Could not start conflict-fix agent: ${messageOf(spawnError)}`)
      return
    }
    entry.phase = 'fixing'
    entry.hobkin = hobkinId
    order.onUpdate(this.askedOf(entry, 0))
    let end: MergeFixEnd
    try {
      end = await this.seat!.waitFix(hobkinId, this.controller.signal)
    } catch (waitError) {
      order.onFailed(
        this.controller.signal.aborted
          ? 'Hobkin stopped while the conflict-fix agent was running.'
          : `Conflict-fix agent stopped unexpectedly: ${messageOf(waitError)}`,
        hobkinId,
      )
      return
    }
    if (this.closed) {
      order.onFailed('Hobkin stopped while the conflict-fix agent was running.', hobkinId)
      return
    }
    if (!order.afterFix) {
      if (end.status === 'completed') await order.onMerged(end.said || `Merged into ${order.base}.`)
      else order.onFailed(end.said || reason, hobkinId)
      return
    }
    try {
      const checked = await order.afterFix(hobkinId, end)
      if (checked.outcome === 'merged') await order.onMerged(checked.message)
      else if (checked.outcome === 'waiting') order.onWaiting(checked.message)
      else order.onFailed(checked.why, hobkinId)
    } catch (checkError) {
      order.onFailed(messageOf(checkError), hobkinId)
    }
  }
}
