/**
 * A review's part in what hobkin knows of a project's checks (spec 098). How much of them a review runs itself is the
 * project's own choice, else Work's. And what a review learned is kept in the project's ledger by content, in every
 * mode, so no other reader runs it again: each test file the review ran at the commit, and each one a job of the code
 * host's CI ran there. hobkin owns the ledger and its rules; this writes to it and reads the choice.
 */
import { checksMode } from 'hobkin/src/cli/work/build-settings.mjs'
import { evidenceAt, recordEvidence, treeOf } from 'hobkin/src/cli/work/evidence.mjs'
import { projectOfRepo } from 'hobkin/src/cli/work/issues.mjs'
import type { ReviewTarget } from '#shared/review/ids.ts'
import { heldBases } from '../../../packages/change-review/src/held-bases.ts'
import { receiptsAtHead } from '../../../packages/change-review/src/hosted-checks.ts'
import type { ChecksMode, Graph, HostedChecks } from '../../../packages/change-review/src/types.ts'

/**
 * The Work project a review is of, by its slug: a finished change's own project, and a GitHub pull request's when its
 * repository is one hobkin has a project for. Null for a pull request on another code host, or in a repository hobkin
 * has no project for: nothing is guessed.
 */
export async function projectOfReview(root: string, target: ReviewTarget): Promise<string | null> {
  if (target.kind === 'change') return target.slug
  if (target.host) return null
  return (await projectOfRepo(root, `${target.owner}/${target.repo}`))?.slug ?? null
}

/**
 * How much of its checks hobkin runs itself in a project's reviews: the project's own choice, else Work's, else every
 * one again. With no project, Work's. Every one again too when the choice cannot be read, as before there was one.
 */
export function reviewChecks(root: string, project: string | null): ChecksMode {
  try {
    const chosen = checksMode(root, project)
    return chosen === 'once' || chosen === 'hosted' ? chosen : 'again'
  } catch {
    return 'again'
  }
}

/** One result a review learned of a test file at its commit, as the ledger keeps it. */
export interface LearnedCheck {
  check: string
  outcome: 'passed' | 'failed'
  /** The review's own run in its checkout, or a job of the code host's CI. */
  source: 'review' | 'ci'
  /** The job that ran it, and that job's page, for CI's. */
  by?: string
  url?: string
  /** The command and how long it took, for the review's. */
  command?: string
  durationMs?: number
}

/** A test file's check in the ledger: its path as the review lists it. */
const checkOf = (path: string) => `test:${path}`

/**
 * What a review learned of its test files at the commit, from its graph and the code host's jobs there. Each file it
 * ran alone at head with nothing changed is the review's: failed when a run of it failed, passed when one passed whole.
 * A run that skipped a test, could not start or was cut short is no result, and neither is a probe's run. Each file a
 * job's log names is CI's, by `receiptsAtHead`: only from complete results of this commit, a pass only when every CI
 * check there passed, and never from a job that was cancelled, skipped or is still running. A job that tested the pull
 * request merged with its base counts only when that base is in `held`, the bases this commit already holds. Pure.
 */
export function learnedChecks(
  graph: Pick<Graph, 'runs' | 'nodes' | 'not_run' | 'passed_in_ci'>,
  hostedChecks: HostedChecks | undefined,
  head: string,
  held: ReadonlySet<string> = new Set(),
): LearnedCheck[] {
  const own = new Map<string, LearnedCheck>()
  for (const run of graph.runs ?? []) {
    if (run.kind !== 'baseline' || run.node || run.tests.length !== 1) continue
    const path = run.tests[0]!
    const failed = run.outcome === 'failed' && run.failed.includes(path)
    const passed = run.outcome === 'passed' && run.exit_code === 0 && !run.not_run && run.failed.length === 0
    if ((!failed && !passed) || own.get(path)?.outcome === 'failed') continue
    own.set(path, { check: checkOf(path), outcome: failed ? 'failed' : 'passed', source: 'review', command: run.command, durationMs: Math.round(run.seconds * 1000) })
  }
  // Every test file the review lists that is still there: those its runs held, those of its parts, and those it left to CI or could not run.
  const listed = [
    ...new Set([
      ...(graph.runs ?? []).flatMap((run) => run.tests),
      ...graph.nodes.flatMap((node) => (node.tests ?? []).flatMap((test) => (test.relation === 'removed' ? [] : [test.path]))),
      ...(graph.passed_in_ci ?? []).map((left) => left.path),
      ...(graph.not_run ?? []).map((unrun) => unrun.path),
    ]),
  ]
  const ci = hostedChecks ? receiptsAtHead(hostedChecks, head, listed, held).map(({ path, outcome, job, url }): LearnedCheck => ({ check: checkOf(path), outcome, source: 'ci', by: job, url })) : []
  return [...own.values(), ...ci]
}

/**
 * Keeps what a review learned in its project's ledger, under the tree of the reviewed commit, and says how many
 * results it wrote. One the ledger already holds the same, from the same source at this commit, is not written twice.
 * Never rejects: a ledger that cannot be written leaves the review as it is, and `log` hears why.
 */
export async function keepEvidence({
  root,
  project,
  cwd,
  head,
  graph,
  hostedChecks,
  log,
  now = Date.now(),
}: {
  /** hobkin's data folder. */
  root: string
  /** The project's slug, as `projectOfReview` names it. */
  project: string
  /** A checkout that has the reviewed commit. */
  cwd: string
  head: string
  graph: Pick<Graph, 'runs' | 'nodes' | 'not_run' | 'passed_in_ci'>
  hostedChecks?: HostedChecks
  log?: (line: string) => void
  now?: number
}): Promise<number> {
  try {
    const tree = treeOf(cwd, head)
    if (!tree) return 0
    const bases = hostedChecks ? await heldBases(cwd, head, hostedChecks) : new Set<string>()
    const before = new Map(evidenceAt(root, project, tree).map((record) => [`${record.check}\u0000${record.source}`, record]))
    let kept = 0
    for (const learned of learnedChecks(graph, hostedChecks, head, bases)) {
      const was = before.get(`${learned.check}\u0000${learned.source}`)
      if (was?.outcome === learned.outcome && was.head === head) continue
      try {
        if (recordEvidence(root, project, { ...learned, tree, head }, now)) kept += 1
      } catch {
        // A name the ledger does not take, such as a path too long for it, is left out: the rest is still kept.
      }
    }
    return kept
  } catch (error) {
    log?.(`Check evidence of ${project} at ${head.slice(0, 7)} could not be kept: ${error instanceof Error ? error.message : String(error)}`)
    return 0
  }
}
