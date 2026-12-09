import type { SessionLog } from '../autoresearch/log.ts'

/**
 * A durable hobkin's autoresearch session as the host reads it for the page's dashboard (_specs/080-autoresearch): from
 * the files pi-autoresearch keeps in the folder it works in, and from what it last recorded in the hobkin's conversation.
 */

/**
 * pi-autoresearch's loop as it last recorded it there (`pi-autoresearch.activation`): on, paused or off. A session that
 * recorded nothing is on in the hobkin's own folder, as pi-autoresearch turns it on there, and off in a folder that
 * `workingDir` sends it to.
 */
export type AutoresearchPhase = 'on' | 'paused' | 'off'

export interface AutoresearchView {
  /** The folder pi-autoresearch works in, with ~ for the home folder: `.auto/config.json`'s `workingDir`, or the hobkin's. */
  workDir: string
  /** This local Autoresearch chat is still discussing a goal in Home. */
  homeDiscussion?: true
  phase: AutoresearchPhase
  /** Whether this conversation recorded activation, rather than Pi's checkout-based default. */
  activationRecorded?: boolean
  /** The session's playbook, `.auto/prompt.md`, is there. */
  playbook: boolean
  /** The session's log, or null before `init_experiment` writes one. */
  log: SessionLog | null
  /** Why the session could not be read, in plain words, or null. */
  problem: string | null
}

/** Conversation identity used for the scoped native dashboard read. A title is not an identity. */
export function autoresearchScope(hobkin: import('./hobkins.ts').HobkinSummary): string {
  return JSON.stringify([hobkin.id, hobkin.createdAt, hobkin.cwd, hobkin.projectSessionTurn ?? null,
    hobkin.turns, hobkin.run, hobkin.state, hobkin.waiting?.since ?? null, hobkin.mode ?? null,
    hobkin.engine, hobkin.machine ?? null, hobkin.subagentMachine ?? null])
}
export function eligibleAutoresearch(hobkin: import('./hobkins.ts').HobkinSummary): boolean {
  return hobkin.mode === 'autoresearch' && !hobkin.machine && !hobkin.subagentMachine &&
    (hobkin.engine.kind === 'pi' || hobkin.engine.kind === 'tier')
}
