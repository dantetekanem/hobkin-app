/** Retain real parent feeds and bounded last-known child groups after the runtime releases their roots. */
interface Job {
  activity?: unknown
  children?: unknown
}

type Jobs = Record<string, unknown>

/**
 * A helper's row without its steps. hobkin keeps each helper's latest words and calls with its row, and resends every
 * run's helpers whole whenever one of them moves, but the window draws only who they are and how they stand. So the
 * steps stay here: a helper's words and calls send nothing, and its rows travel small.
 */
function withoutSteps(rows: unknown): unknown {
  if (!Array.isArray(rows)) return rows
  let hasSteps = false
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    if (row && typeof row === 'object' && 'activity' in row) {
      hasSteps = true
      break
    }
  }
  if (!hasSteps) return rows
  return rows.map((row) => {
    if (!row || typeof row !== 'object' || !('activity' in row)) return row
    const { activity: _steps, ...rest } = row as Record<string, unknown>
    return rest
  })
}

const LIVE = ['queued', 'running', 'cancelling']

/** A missing source is not proof of termination. Legacy reports keep their original meanings. A list with nothing live stays the same list. */
function lastKnown(children: unknown): unknown {
  if (!Array.isArray(children) || !children.some((child) => LIVE.includes(child?.state))) return children
  return children.map((child) => {
    if (!LIVE.includes(child?.state)) return child
    return { ...child, state: 'unknown' }
  })
}

/** Two values that encode alike as JSON: the same keys in the same order, each with the same value. */
function sameFields(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false

  const keys = Object.keys(left)
  const others = Object.keys(right)
  if (keys.length !== others.length) return false
  return keys.every((key, index) => key === others[index] && (left as Jobs)[key] === (right as Jobs)[key])
}

/**
 * hobkin copies every helper row on each publish. Rows that read the same as the ones given last time are given as
 * that same list, so the host does not encode them again and a publish with nothing new sends nothing.
 */
function sameRowsAs(held: unknown, rows: unknown): unknown {
  if (!Array.isArray(held) || !Array.isArray(rows) || held.length !== rows.length) return rows
  return rows.every((row, index) => sameFields(held[index], row)) ? held : rows
}

export class ActivityKeeper {
  private readonly most: number
  /** Jobs that ended, the one that ended last at the end, with the last of each that hobkin sent. */
  private readonly ended = new Map<string, Job>()
  private running: Record<string, Job> = {}
  /** The main chat's helper rows and every job's, as last given, so the same rows are given as the same objects. */
  private mainChildren: unknown = undefined
  private jobChildren: Jobs = {}
  private jobActivity: Jobs = {}
  private lastInput: { has: boolean; activity: unknown; jobChildren: unknown; mainChildren: unknown } = {
    has: false,
    activity: undefined,
    jobChildren: undefined,
    mainChildren: undefined,
  }

  constructor({ most = 20 }: { most?: number } = {}) {
    this.most = most
  }

  /**
   * The snapshot with the activity and agents of the jobs running now and of those that ended most recently. Helpers'
   * rows, a job's and the main chat's, come without their steps (`withoutSteps`), and as the lists given last time
   * while they read the same (`sameRowsAs`).
   */
  keep<Snapshot extends object>(snapshot: Snapshot): Snapshot & { jobActivity: Jobs; jobChildren: Jobs } {
    const { jobActivity: now, jobChildren, mainChildren } = snapshot as { jobActivity?: unknown; jobChildren?: unknown; mainChildren?: unknown }
    if (
      this.lastInput.has &&
      this.lastInput.activity === now &&
      this.lastInput.jobChildren === jobChildren &&
      this.lastInput.mainChildren === mainChildren
    ) {
      return {
        ...snapshot,
        ...(Array.isArray(mainChildren) ? { mainChildren: this.mainChildren } : {}),
        jobActivity: this.jobActivity,
        jobChildren: this.jobChildren,
      }
    }
    this.lastInput = { has: true, activity: now, jobChildren, mainChildren }
    // Saved views with neither key change nothing kept. Children can outlive their parent's feed.
    const activity = now && typeof now === 'object' ? now as Jobs : undefined
    let children: Jobs | undefined
    if (jobChildren && typeof jobChildren === 'object') {
      children = {}
      for (const [id, rows] of Object.entries(jobChildren)) {
        const given = (this.running[id] ?? this.ended.get(id))?.children
        children[id] = sameRowsAs(given, withoutSteps(rows))
      }
    }
    if (activity || children) this.follow(activity ?? {}, children ?? {})
    if (Array.isArray(mainChildren)) this.mainChildren = sameRowsAs(this.mainChildren, withoutSteps(mainChildren))

    const keptChildren: Jobs = {}
    const keptActivity: Jobs = {}
    for (const [id, job] of this.ended) {
      if (job.children !== undefined) keptChildren[id] = job.children
      if (job.activity !== undefined) keptActivity[id] = job.activity
    }
    for (const [id, job] of Object.entries(this.running)) {
      if (job.children !== undefined) keptChildren[id] = job.children
      if (job.activity !== undefined) keptActivity[id] = job.activity
    }
    this.jobChildren = sameFields(this.jobChildren, keptChildren) ? this.jobChildren : keptChildren
    this.jobActivity = sameFields(this.jobActivity, keptActivity) ? this.jobActivity : keptActivity
    return {
      ...snapshot,
      ...(Array.isArray(mainChildren) ? { mainChildren: this.mainChildren } : {}),
      jobActivity: this.jobActivity,
      jobChildren: this.jobChildren,
    }
  }

  /** A job hobkin sent last time and not now has ended: what it last sent moves to the ended ones. */
  private follow(activity: Jobs, children: Jobs): void {
    const current: Record<string, Job> = {}
    for (const id in activity) {
      if (!Object.hasOwn(activity, id)) continue
      const previous = this.running[id] ?? this.ended.get(id)
      current[id] = {
        activity: activity[id] ?? previous?.activity,
        children: children[id] ?? lastKnown(previous?.children),
      }
    }
    for (const id in children) {
      if (!Object.hasOwn(children, id) || Object.hasOwn(current, id)) continue
      const previous = this.running[id] ?? this.ended.get(id)
      current[id] = {
        activity: previous?.activity,
        children: children[id] ?? lastKnown(previous?.children),
      }
    }
    for (const [id, job] of Object.entries(this.running)) {
      if (Object.hasOwn(current, id)) continue
      // Delete first, so the one that ended last is at the end.
      this.ended.delete(id)
      this.ended.set(id, { ...job, children: lastKnown(job.children) })
    }
    for (const id in current) {
      if (Object.hasOwn(current, id)) this.ended.delete(id)
    }

    for (const oldest of this.ended.keys()) {
      if (this.ended.size <= this.most) break
      this.ended.delete(oldest)
    }
    this.running = current
  }
}
