import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { GoalPhase, WorkGoal } from '#shared/protocol/work.ts'

/**
 * A project's goals as its page shows them (080-project-goals): the user's words, where each goal stands, how far its
 * tasks are, and whether its conversation waits for the user. Pure, so the rules are tested without a window.
 */

/** Its planning hobkin now: waiting for the user's answer, at work, or ended. */
export type Talk = 'your-turn' | 'working' | 'ended'

export interface GoalRow {
  id: string
  /** The first line of the user's words, and the rest, when there is more. */
  title: string
  rest: string | null
  phase: GoalPhase
  /** Where it stands, in a few words. */
  standing: string
  /** How far its tasks are, from 0 to 1, or null while it has none. */
  progress: number | null
  /** The hobkin that plans it with the user, and how its conversation stands. Null for a goal with none. */
  hobkin: string | null
  talk: Talk | null
  /** Pause shows while it is under way, and Resume while it is paused. */
  pausable: boolean
  resumable: boolean
}

type Planner = Pick<HobkinSummary, 'id' | 'state' | 'waiting'>

const TALK_WORDS: Record<Talk, string> = {
  'your-turn': 'your turn',
  working: 'it is working on it',
  ended: 'its conversation has ended',
}

function talkOf(hobkin: string | null, planners: readonly Planner[]): Talk | null {
  if (!hobkin) return null
  const planner = planners.find(({ id }) => id === hobkin)
  if (!planner) return 'ended'
  return planner.state === 'working' ? 'working' : 'your-turn'
}

const tasksWord = (count: number) => (count === 1 ? 'task' : 'tasks')

function standingOf({ phase, tasks }: WorkGoal, talk: Talk | null): string {
  const { total, finished, working } = tasks
  const counted = `${finished} of ${total} ${tasksWord(total)} finished`
  switch (phase) {
    case 'planning':
      return talk ? `Planning with you · ${TALK_WORDS[talk]}` : 'Planning with you'
    case 'building':
      return working ? `Building · ${counted}, ${working} running` : `Building · ${counted}`
    case 'done':
      return `Done · ${total} ${tasksWord(total)} finished`
    case 'paused':
      return total ? `Paused · ${counted}` : 'Paused before its tasks were filed'
  }
}

/** Each goal as a row of the page, in the order the user added them. */
export function goalRowsOf(goals: readonly WorkGoal[], planners: readonly Planner[]): GoalRow[] {
  return goals.map((goal) => {
    const [title = '', ...more] = goal.words.split('\n')
    const rest = more.join('\n').trim()
    const talk = talkOf(goal.hobkin, planners)
    return {
      id: goal.id,
      title: title.trim(),
      rest: rest || null,
      phase: goal.phase,
      standing: standingOf(goal, talk),
      progress: goal.tasks.total ? goal.tasks.finished / goal.tasks.total : null,
      hobkin: goal.hobkin,
      talk,
      pausable: goal.phase === 'planning' || goal.phase === 'building',
      resumable: goal.phase === 'paused',
    }
  })
}
