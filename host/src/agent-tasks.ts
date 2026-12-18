import { FEED_STEPS, type ActivityEntry, type JobActivity } from '#shared/protocol/activity.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import { tasksOf, isTaskTool, titleOf } from '../../ui/src/features/agent-activity/tasks.ts'

const HOBKIN_TURN_KEY = /^hobkin:([a-f0-9]{8}):(\d+)$/

/** Same retained activity and oldest-to-newest turn order as TaskList. Never asks a process for more history. */
export function agentTaskRows(snapshot: Pick<WireSnapshot, 'hobkins'> & Partial<Pick<WireSnapshot, 'mainActivity' | 'jobActivity'>>, id: string) {
  const lists: (readonly ActivityEntry[])[] = []
  const jobs = snapshot.jobActivity && typeof snapshot.jobActivity === 'object' ? snapshot.jobActivity as JobActivity : undefined
  if (id === 'main:main') {
    if (!Array.isArray(snapshot.mainActivity)) return null
    lists.push(snapshot.mainActivity)
  } else if (id.startsWith('durable:')) {
    const durable = snapshot.hobkins?.find(row => `durable:${row.id}` === id)
    if (!durable) return null
    const turns = Object.entries(jobs ?? {}).flatMap(([job, entries]) => {
      const match = HOBKIN_TURN_KEY.exec(job)
      return match?.[1] === durable.id ? [{ job, n: Number(match[2]), entries }] : []
    }).sort((a, b) => a.n - b.n)
    if (!turns.length || durable.run && turns.at(-1)?.job !== durable.run) return null
    // A durable board spans turns. When prior turns are known but no longer retained, do not call the suffix a board.
    if (typeof durable.turns === 'number' && (turns.length !== durable.turns || turns.some((turn, index) => turn.n !== index + 1))) return null
    for (const turn of turns) lists.push(turn.entries)
  } else {
    const key = id.slice('job:'.length)
    const feed = jobs && Object.hasOwn(jobs, key) ? jobs[key] : undefined
    if (!Array.isArray(feed)) return null
    lists.push(feed)
  }
  // A clipped feed cannot attest to an empty or complete board; a clipped task receipt is likewise insufficient.
  if (lists.some(feed => !Array.isArray(feed) || feed.length >= FEED_STEPS || feed.some(entry => isTaskTool(entry.name) && entry.outputLength !== undefined))) return null
  return tasksOf(lists.flat()).map(task => ({ id: task.id, title: titleOf(task), state: task.state, order: task.order, ...(task.group ? { group: task.group } : {}), ...(task.blockedBy !== undefined ? { blockedBy: task.blockedBy } : {}) }))
}
