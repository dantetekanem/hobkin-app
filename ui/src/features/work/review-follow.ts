import type { CommandArgs, CommandResults } from '#shared/commands/registry.ts'
import type { AssessmentStatus } from '#shared/review/assessment.ts'
import type { PreparePhase, ReviewStatus } from '#shared/review/status.ts'
import { onReviewStarted } from './review-started.ts'

/**
 * Following one card's change review (spec 032): the host is asked how it stands, and asked again while it is queued
 * or running, and "Review again" asks the host to run it once more. Without React, so it is tested alone; the card's
 * hook around it is `use-change-review.ts`.
 */

type FollowCommand = 'review.status' | 'review.prepare'

/** The two host commands a card's change review uses. */
export type ChangeReviewCommands = <Name extends FollowCommand>(name: Name, args: CommandArgs<Name>) => Promise<CommandResults[Name]>

/** How often a card asks while its change review is queued or running. */
const ASK_EVERY_MS = 5000
/** How often a card asks while its change review has not started: the host starts it in the background, a few at a time. */
const ASK_WHILE_IDLE_MS = 30_000
/** Cap for exponential backoff after consecutive poll errors. */
const MAX_BACKOFF_MS = 60_000

export function underWay(status: AssessmentStatus | undefined): boolean {
  return status?.state === 'queued' || status?.state === 'running'
}

/** What preparing the review itself is doing, in the words the review list uses. Waiting its turn is no work yet. */
const PREPARING: Record<Exclude<PreparePhase, 'queued'>, string> = { reading: 'Reading the change', arranging: 'Arranging the story', checking: 'Checking the result' }

/**
 * How a review's change review stands as the window shows it, on a card, a stack's step or the review itself, from its
 * status or its row in the list. While the host prepares the review itself, as it does when a review is opened or
 * asked for again, it is reviewing, with what it is doing; while that waits its turn, it is queued. The change review
 * the host puts behind the graph it draws says queued until that graph is drawn, which is no wait. A host that runs no
 * change review says nothing of one, and neither does this.
 */
export function assessmentOf(status: Pick<ReviewStatus, 'assessment' | 'phase' | 'head'>): AssessmentStatus | undefined {
  const { assessment, phase } = status
  if (!assessment || !phase || assessment.state === 'running') return assessment
  if (phase === 'queued') return underWay(assessment) ? assessment : { state: 'queued', head: status.head }
  return { state: 'running', head: status.head, now: PREPARING[phase] }
}

export interface ChangeReviewFollow {
  /** Asks the host to prepare the review again at the same commit, which runs its change review once more. Rejects with the host's reason. */
  again(): Promise<void>
  /** Asks nothing more, and drops any answer still on its way. */
  stop(): void
}

export interface FollowChangeReviewOptions {
  id: string
  run: ChangeReviewCommands
  onStatus: (status: AssessmentStatus | undefined) => void
  /** Optional scope key (e.g. `${home}\0${epoch}`) for ref-counted deduplication across cards sharing one review. */
  scope?: string
  /** Optional gate returning whether polling is allowed right now (in addition to page visibility / `data-away`). */
  canPoll?: () => boolean
  /** Optional subscription notified when `canPoll()` may have flipped to true. */
  onResume?: (listener: () => void) => () => void
}

function isPagePaused(): boolean {
  if (typeof document === 'undefined') return false
  return document.visibilityState === 'hidden' || document.documentElement?.hasAttribute?.('data-away') === true
}

function watchPagePause(onChange: () => void): () => void {
  if (typeof document === 'undefined') return () => {}
  document.addEventListener?.('visibilitychange', onChange)
  let observer: MutationObserver | undefined
  if (typeof MutationObserver === 'function' && document.documentElement) {
    try {
      observer = new MutationObserver(onChange)
      observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-away'] })
    } catch {
      observer = undefined
    }
  }
  return () => {
    document.removeEventListener?.('visibilitychange', onChange)
    observer?.disconnect()
  }
}

function createFollow({ id, run, onStatus, canPoll, onResume }: Omit<FollowChangeReviewOptions, 'scope'>): ChangeReviewFollow {
  let stopped = false
  let turn = 0
  let errorStreak = 0
  let paused = false
  let shown: AssessmentStatus | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const allowed = () => !isPagePaused() && (canPoll ? canPoll() : true)

  const next = () => {
    clearTimeout(timer)
    timer = undefined
    const baseWait = underWay(shown) ? ASK_EVERY_MS : shown?.state === 'idle' ? ASK_WHILE_IDLE_MS : null
    if (baseWait === null) return
    if (!allowed()) {
      paused = true
      return
    }
    const wait = errorStreak > 0 ? Math.min(MAX_BACKOFF_MS, baseWait * 2 ** (errorStreak - 1)) : baseWait
    timer = setTimeout(ask, wait)
  }
  const send = async (call: () => Promise<ReviewStatus>) => {
    const asked = ++turn
    try {
      const status = await call()
      if (stopped || asked !== turn) return
      errorStreak = 0
      shown = assessmentOf(status)
      onStatus(shown)
      next()
    } catch (error) {
      // What the card shows stays, and while it is under way the next turn asks again with capped exponential backoff.
      if (!stopped && asked === turn) {
        errorStreak += 1
        next()
      }
      throw error
    }
  }
  function ask() {
    if (stopped) return
    if (!allowed()) {
      paused = true
      clearTimeout(timer)
      timer = undefined
      return
    }
    paused = false
    send(() => run('review.status', { id })).catch(() => {})
  }

  const syncGate = () => {
    if (stopped) return
    if (!allowed()) {
      if (timer !== undefined) {
        paused = true
        clearTimeout(timer)
        timer = undefined
      }
      return
    }
    if (paused) {
      paused = false
      errorStreak = 0
      ask()
    }
  }

  ask()
  // A review started in this window is asked about at once, so the card says it is reviewing as it starts.
  const stopHearing = onReviewStarted(id, () => {
    if (!stopped) ask()
  })
  const stopPageWatch = watchPagePause(syncGate)
  const stopResume = onResume ? onResume(syncGate) : () => {}
  return {
    again: () => send(() => run('review.prepare', { id, refresh: true })),
    stop() {
      stopped = true
      clearTimeout(timer)
      timer = undefined
      stopHearing()
      stopPageWatch()
      stopResume()
    },
  }
}

interface SharedListener {
  onStatus: (status: AssessmentStatus | undefined) => void
}

interface SharedReviewFollow {
  follow: ChangeReviewFollow
  listeners: Set<SharedListener>
  hasStatus: boolean
  status: AssessmentStatus | undefined
}

const sharedFollows = new Map<string, SharedReviewFollow>()

/**
 * Asks the host at once how the change review of review `id` stands, again every five seconds while it is queued or
 * running, and every thirty while it has not started. It stops asking once it is ready or failed, when the host runs
 * no change review, or once stopped. Only the newest answer is shown. When `scope` is given, subscribers sharing
 * `(scope, id)` reuse one ref-counted poll loop.
 */
export function followChangeReview({ id, run, onStatus, scope, canPoll, onResume }: FollowChangeReviewOptions): ChangeReviewFollow {
  if (scope === undefined) return createFollow({ id, run, onStatus, canPoll, onResume })

  const key = `${scope}\0${id}`
  const subscriber: SharedListener = { onStatus }
  let entry = sharedFollows.get(key)
  if (!entry) {
    const created: SharedReviewFollow = {
      follow: { again: () => Promise.reject(new Error('Review follow not started.')), stop() {} },
      listeners: new Set([subscriber]),
      hasStatus: false,
      status: undefined,
    }
    sharedFollows.set(key, created)
    created.follow = createFollow({
      id,
      run,
      canPoll,
      onResume,
      onStatus: (status) => {
        created.hasStatus = true
        created.status = status
        for (const listener of [...created.listeners]) listener.onStatus(status)
      },
    })
    entry = created
  } else {
    entry.listeners.add(subscriber)
    if (entry.hasStatus) subscriber.onStatus(entry.status)
  }

  return {
    again: () => entry.follow.again(),
    stop() {
      if (!entry.listeners.delete(subscriber)) return
      if (entry.listeners.size === 0) {
        if (sharedFollows.get(key) === entry) sharedFollows.delete(key)
        entry.follow.stop()
      }
    },
  }
}
