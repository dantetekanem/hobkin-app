import type { FinishedChange, WorkProject } from '#shared/protocol/work.ts'
import { isGoal } from './projects.ts'

/**
 * Try it on a finished change (_specs/068-run-guide, "In the window"): the first step that brings the change into the
 * user's own checkout, before the project's run guide. Pure, so it is tested without a window.
 */

export { firstStepOf, type FirstStep } from '../../../../packages/hobkin/src/cli/work/guide-directions.mjs'

/** A goal's changes have no Try it: a goal has no run guide. A project the window does not know yet is code. */
export function offersTryIt(change: Pick<FinishedChange, 'slug'>, projects: readonly Pick<WorkProject, 'slug' | 'kind'>[]): boolean {
  const project = projects.find(({ slug }) => slug === change.slug)
  return !project || !isGoal(project)
}
