import type { WireSnapshot } from '#shared/protocol/snapshot.ts'

/** What Hobkin's turn is doing, in one word, or null when no turn is running. The words are Hobkin's (`src/cli/doing.mjs`). */
export function doingNow(snapshot: WireSnapshot): string | null {
  if (snapshot.context?.compacting) return 'compacting'
  return snapshot.busy ? (snapshot.doing ?? 'thinking') : null
}

/** When the running turn started, in milliseconds, if Hobkin's runs say. */
export function turnStartedAt(snapshot: WireSnapshot): number | null {
  const turn = snapshot.runs?.find((run) => run.kind === 'main' && run.state === 'running' && run.title === 'Conversation')
  const at = Date.parse(turn?.startedAt ?? '')
  return Number.isFinite(at) ? at : null
}

/** What a message the user sent can wait behind. Each ends by itself, and the message goes then. */
export type Holder = 'compacting' | 'turn'

/**
 * What holds a message the user sent at `sentAt` until Hobkin takes it: Hobkin compacting the conversation, or a turn that began before
 * the message. Null when nothing does and only the host's answer is on its way.
 */
export function heldBy(snapshot: WireSnapshot, sentAt: number): Holder | null {
  if (snapshot.context?.compacting) return 'compacting'

  const startedAt = turnStartedAt(snapshot)
  const turnBeganBefore = startedAt !== null && startedAt <= sentAt
  return snapshot.busy && turnBeganBefore ? 'turn' : null
}
