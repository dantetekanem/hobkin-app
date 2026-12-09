/**
 * hobkin's goals for a project (080-project-goals), typed here because hobkin ships plain JavaScript. Paths and
 * signatures are those of `packages/hobkin` on `main`. hobkin stays the owner of all of it.
 */

declare module 'hobkin/src/cli/work/goals.mjs' {
  export type GoalState = 'active' | 'paused' | 'removed'

  /** A goal as its events fold: the user's words, its state, the hobkin that plans it, and when it was added. */
  export interface GoalRecord {
    id: string
    words: string
    state: GoalState
    hobkin: string | null
    at: string
    updatedAt?: string
  }

  export function goalRows(root: string, slug: string): import('#shared/protocol/work.ts').WorkGoal[]
  /** Every goal of a project, removed ones included, oldest first. */
  export function readGoals(root: string, slug: string): GoalRecord[]
  /** A new active goal in the user's words. Throws for no words, or more than 4000 characters. */
  export function addGoal(root: string, slug: string, words: string, now?: number): GoalRecord
  /** Records the durable hobkin that plans it. Throws for a goal the project does not have, or one removed. */
  export function linkGoal(root: string, slug: string, id: string, hobkin: string, now?: number): GoalRecord
  /** Pauses, resumes or removes it, with the titles of the waiting tasks a removal dropped. Throws as `linkGoal` does. */
  export function changeGoal(root: string, slug: string, id: string, state: GoalState, now?: number): { goal: GoalRecord; dropped: string[] }
}

declare module 'hobkin/src/cli/file-version.mjs' {
  export function fileVersion(file: string): string | null
}
