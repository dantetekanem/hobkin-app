/**
 * The line of each repository's reviews (spec 058): which finished changes the background keeps reviewed at the commit
 * they are at, and, for each other one, how many are ahead of it and why it waits. A repository keeps a few current,
 * three unless the workload says otherwise, and never more. The line is Work's order with P0 work first; of its places,
 * at most one goes to the change that has waited longest past two days since it finished, has no finished review at
 * its commit and would not be taken anyway; once that review finished, ready or failed, the place passes to the next,
 * so each is reviewed once in time, one at a time, and a home full of old changes still builds only its few. A change
 * that conflicts, is being brought up to date to merge, that an agent works on again, or whose build failed in the last
 * day is not in the line, and says why; a failed one comes back to its turn a day after it failed, so it is tried at
 * most once a day. A finished review that was asked in the last day for the one score it still owes, and gave none (spec 106),
 * has nothing to do until that day is over, so it stands behind the others. What the user asks for is not in here at all: it is always built, and pushes nothing out. Pure, and worked out again from what is there on every look, so a host that
 * reloads its code loses nothing.
 */
import type { Grade } from '#shared/protocol/work.ts'
import type { ReviewTurn } from '#shared/review/status.ts'

/** A finished change as the line weighs it. The background hands them in Work's order. */
export interface LineChange {
  /** Its review id. */
  id: string
  /** Its repository: the project's slug. */
  repo: string
  /** The project's name, for the words. */
  name: string
  grade?: Grade | null
  conflict?: boolean | null
  /** It is being brought up to date to merge, on the user's yes. */
  refreshing?: boolean
  /** An agent works on it again. */
  atWork?: boolean
  /** When it finished, as an ISO time: its clock for the longest wait. */
  at?: string
  /** Its review at the commit it is at has finished, ready or failed, so the place for the longest wait passes on. */
  reviewed?: boolean
  /** When its last build at this commit failed, as an ISO time. */
  failedAt?: string
  /** Its finished review was asked today for the score it still owes and gave none, so it has nothing to do until tomorrow. */
  tried?: boolean
  /** Admitted as an active YOLO candidate, so it claims review slots ahead of non-YOLO backlog. */
  yolo?: boolean
}

export interface Line {
  /** The changes whose reviews the background keeps current. */
  current: Set<string>
  /** Every other change, with how many are ahead of it in its repository's line and why it waits. */
  waits: Map<string, ReviewTurn>
}

/** How many reviews a repository keeps current unless the workload says otherwise. */
export const KEPT_CURRENT = 3
/** How long a change waits before it is taken next. */
export const LONGEST_WAIT_MS = 48 * 60 * 60 * 1000
/** How long a change whose build failed stays out of the line before it is tried again in its turn. */
export const FAILED_WAITS_MS = 24 * 60 * 60 * 1000

/** A time as the words say it, on this computer's clock: `14:05 on 2026-11-23`. */
export function clockOf(time: number): string {
  const at = new Date(time)
  const two = (value: number) => String(value).padStart(2, '0')
  return `${two(at.getHours())}:${two(at.getMinutes())} on ${at.toLocaleDateString('en-CA')}`
}

/** Why a change is not in the line at all, or null when it is. */
function outOfLine(change: LineChange, now: number): string | null {
  if (change.atWork) return 'An agent is working on it again, so its review waits until it finishes.'
  if (change.conflict) return 'It conflicts with its base, so its review waits for the rebase.'
  if (change.refreshing) return 'It is being brought up to date to merge, so it is not reviewed again now.'
  const failed = Date.parse(change.failedAt ?? '')
  if (Number.isFinite(failed) && now - failed < FAILED_WAITS_MS) return `Its last build failed at ${clockOf(failed)}; it is tried again in its turn after ${clockOf(failed + FAILED_WAITS_MS)}.`
  return null
}

/** Whether a change has waited long enough to be taken next. */
function waitedTooLong(change: LineChange, now: number): boolean {
  const since = Date.parse(change.at ?? '')
  return Number.isFinite(since) && now - since >= LONGEST_WAIT_MS
}

/**
 * The line of every repository the changes are in. `keep` is how many each keeps current, a whole number from 1 or null for none.
 */
export function lineOf(changes: readonly LineChange[], { keep = KEPT_CURRENT, now }: { keep?: number | null; now: number }): Line {
  // None, null, lifts the number: every change in the line is current.
  const kept = keep === null ? Number.POSITIVE_INFINITY : Number.isInteger(keep) && keep >= 1 ? keep : KEPT_CURRENT
  const current = new Set<string>()
  const waits = new Map<string, ReviewTurn>()
  const repos = new Map<string, LineChange[]>()
  for (const change of changes) repos.set(change.repo, [...(repos.get(change.repo) ?? []), change])

  for (const inRepo of repos.values()) {
    const inLine: LineChange[] = []
    const tried: LineChange[] = []
    for (const change of inRepo) {
      const why = outOfLine(change, now)
      if (why) waits.set(change.id, { ahead: 0, why })
      else (change.tried ? tried : inLine).push(change)
    }
    const urgent = [
      ...inLine.filter((change) => change.grade === 'P0' && change.yolo),
      ...inLine.filter((change) => change.grade === 'P0' && !change.yolo),
    ]
    const yolo = inLine.filter((change) => change.grade !== 'P0' && change.yolo)
    const other = inLine.filter((change) => change.grade !== 'P0' && !change.yolo)
    // Work's order (YOLO candidates before non-YOLO backlog) would take these anyway, so the place for the longest wait is not spent on one of them.
    const taken = new Set([...urgent, ...yolo, ...other].slice(0, kept))
    const longestOf = (pool: readonly LineChange[]) =>
      pool
        .filter((change) => !taken.has(change) && !change.reviewed && waitedTooLong(change, now))
        .reduce<LineChange | undefined>((oldest, change) => (!oldest || Date.parse(change.at!) < Date.parse(oldest.at!) ? change : oldest), undefined)
    // The one that waited longest past two days with no finished review at its commit takes one place, without letting non-YOLO backlog evict a YOLO candidate.
    const longestYolo = longestOf(yolo)
    const longestOther = longestYolo || urgent.length + yolo.length >= kept ? undefined : longestOf(other)
    const restYolo = yolo.filter((change) => change !== longestYolo)
    const restOther = other.filter((change) => change !== longestOther)
    const ordered = [
      ...urgent,
      ...(longestYolo ? [longestYolo] : []),
      ...restYolo,
      ...(longestOther ? [longestOther] : []),
      ...restOther,
      ...tried,
    ]
    ordered.forEach((change, ahead) => {
      if (ahead < kept) current.add(change.id)
      else waits.set(change.id, { ahead, why: `Waits its turn: ${ahead} ahead in ${change.name}.` })
    })
  }
  return { current, waits }
}
