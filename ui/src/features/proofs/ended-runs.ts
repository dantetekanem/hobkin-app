import type { ProofRun } from '#shared/protocol/proofs.ts'

/**
 * The whole of each proof run that ended, as `proof.get` answered it (053-work-control-room, "Proofs"). A run that ended
 * never changes, and Run again starts a run of its own, so it is read once while the app is open: opening it again,
 * or coming back to it with J and K, asks hobkin nothing. The newest few are kept.
 */

const MOST = 30
// The window's one copy lives on globalThis, so a hot update of this file finds it instead of starting an empty one.
const holder = globalThis as { __hobkinEndedProofs?: Map<string, ProofRun> }
const ended = (holder.__hobkinEndedProofs ??= new Map())

/** A copied run id in a different home or owner epoch never binds a previous result. */
export const proofOwner = (home: string | null, epoch: number): string => JSON.stringify([home,epoch])
const cacheKey = (owner: string, id: string) => JSON.stringify([owner,id])
export const endedRun = (owner: string, id: string | null | undefined): ProofRun | undefined => (id ? ended.get(cacheKey(owner,id)) : undefined)

/** Keeps a run read whole, when it has ended. A run still checking is read again as it moves. */
export function rememberEnded(owner: string, run: ProofRun): void {
  if (run.outcome === 'checking') return
  const key=cacheKey(owner,run.id)
  ended.delete(key)
  ended.set(key, run)
  for (const id of ended.keys()) {
    if (ended.size <= MOST) break
    ended.delete(id)
  }
}
