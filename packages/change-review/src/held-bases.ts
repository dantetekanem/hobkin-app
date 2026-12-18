/**
 * Which of the bases a pull request's CI merged a commit with that commit already holds (spec 098). A job that tested
 * the merge of a pull request with its base tested the commit's own content only when the commit holds that base: then
 * the merge changes nothing, and what the job says is of the commit.
 */
import { runProgram } from './git.ts'
import type { HostedChecks } from './types.ts'

const ANCESTRY_TIMEOUT_MS = 10_000

/**
 * The bases CI's jobs at `head` merged it with, as their logs name them, each one `head` holds in the checkout at `cwd`.
 * A base git cannot answer for, such as one never fetched there, is not held.
 */
export async function heldBases(cwd: string, head: string, checks: HostedChecks | null | undefined): Promise<Set<string>> {
  const bases = [...new Set((checks?.ci ?? []).flatMap((job) => (job.mergeBase ? [job.mergeBase] : [])))]
  const checked = await Promise.all(
    bases.map(async (base) => {
      const run = await runProgram('git', ['merge-base', '--is-ancestor', base, head], { cwd, timeoutMs: ANCESTRY_TIMEOUT_MS, ignoreStdout: true })
      return run.started && run.code === 0 ? base : null
    }),
  )
  const held = new Set<string>()
  for (const base of checked) if (base !== null) held.add(base)
  return held
}
