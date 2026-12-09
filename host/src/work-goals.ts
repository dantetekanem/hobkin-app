import { existsSync } from 'node:fs'
import { addGoal, changeGoal, linkGoal, type GoalRecord } from 'hobkin/src/cli/work/goals.mjs'
import { paths, readProjects } from 'hobkin/src/cli/work/store.mjs'
import { Unavailable, type HostHandlers } from './commands.ts'
import { fill, readPromptFile, titled } from './review/agent-prompt.ts'

/**
 * A project's goals from its page (080-project-goals). Plan it adds the goal in the user's words and starts the durable
 * hobkin that plans it with them, told by `work-goal.md`; the goal's buttons pause, resume and remove it. hobkin's work
 * store keeps the goals, and the plan and Work's status read them from there.
 */

export interface GoalsSeat {
  /** hobkin's data root, where work mode keeps its projects. */
  root: () => string
  /** Starts a durable hobkin in `cwd` with `text` as its first message. */
  start: (hobkin: { cwd: string; title: string; text: string }) => Promise<{ id: string; run: string | null }>
  /** Reads hobkin's state again, so the window sees the change at once. */
  refresh: () => Promise<unknown>
}

const brief = readPromptFile(new URL('./work-goal.md', import.meta.url))

/** A taken project's name and the folder its goal is planned in: the one it was added from, or hobkin's clone of it. */
export function takenProject(root: string, slug: string): { name: string; folder: string } {
  const project = readProjects(root).find((known) => known.slug === slug)
  if (project?.state !== 'chosen') throw new Unavailable(`Work mode has not taken ${slug}, so it takes no goal.`)

  const name = project.name ?? slug
  const clone = paths(root, slug).clone
  const folder = [project.path, clone].find((place) => typeof place === 'string' && existsSync(place))
  if (!folder) throw new Unavailable(`hobkin has no folder for ${name} on this Mac, so it cannot plan a goal there.`)
  return { name, folder }
}

/** The planning hobkin's first message: the goal, its id, the project and how to file the goal's tasks. */
export function goalBrief(goal: GoalRecord, slug: string, project: { name: string; folder: string }): string {
  return fill(brief.main, { words: goal.words, id: goal.id, slug, name: project.name, folder: project.folder })
}

/** "Goal: " and the first line of the user's words, cut to a title's length. */
const goalTitle = (words: string): string => titled('Goal', words.split('\n', 1)[0]!.trim())

/** What a change did, in a line under the goal. */
function changedWords(state: GoalRecord['state'], dropped: readonly string[]): string {
  if (state === 'paused') return 'Paused. Its tasks wait in the queue, and one already running finishes.'
  if (state === 'active') return 'Resumed. Its tasks can start again.'
  const count = dropped.length
  const tasks = count === 0 ? 'No task waited' : `It dropped ${count} ${count === 1 ? 'task' : 'tasks'} that waited`
  return `Removed. ${tasks}; finished work, branches and PRs stay.`
}

/** The one canonical planner launch, also used by the revision-bound CLI. A saved goal and an admitted
 * planner/turn are separate facts; merely opening the conversation is not a launch. */
export async function startGoal(seat: GoalsSeat, slug: string, words: string) {
  const root = seat.root()
  const project = takenProject(root, slug)
  const goal = addGoal(root, slug, words)
  let hobkin: Awaited<ReturnType<GoalsSeat['start']>>
  try {
    hobkin = await seat.start({ cwd: project.folder, title: goalTitle(goal.words), text: goalBrief(goal, slug, project) })
  } catch (error) {
    // A goal nobody plans would wait on the page for good.
    changeGoal(root, slug, goal.id, 'removed')
    throw error
  }
  linkGoal(root, slug, goal.id, hobkin.id)
  await seat.refresh()
  return { goal: goal.id, hobkin: hobkin.id, run: hobkin.run }
}

export function goalHandlers(seat: GoalsSeat): Pick<HostHandlers, 'work.goal.add' | 'work.goal.change'> {
  return {
    'work.goal.add': async ({ slug, words }) => {
      const { goal, hobkin } = await startGoal(seat, slug, words)
      return { goal, hobkin }
    },
    'work.goal.change': async ({ slug, goal, state }) => {
      let dropped: string[]
      try {
        dropped = changeGoal(seat.root(), slug, goal, state).dropped
      } catch (error) {
        // hobkin's refusals are plain sentences, told as the reason.
        throw error instanceof Error ? new Unavailable(error.message) : error
      }

      await seat.refresh()
      return { message: changedWords(state, dropped) }
    },
  }
}
