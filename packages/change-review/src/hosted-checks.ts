/**
 * Hosted CI at the reviewed commit, read without trust: whether its checks count as tests that ran and passed there,
 * whether they are still to come, and what a pass changes in a review. A pass is never local proof: it says that tests
 * ran, not what they reach. So a changed definition no local test could answer for, whose proof is `unknown`, becomes
 * `ci-passed`: still worth a look, never safe, and with no missing test said of it.
 */
import { type CiReceipt, receiptsOf } from './ci-receipts.ts'
import { floor } from './floor.ts'
import { isTestPath } from './triage.ts'
import type { Fact, Finding, Floor, HostedChecks, Level, Proof, ReviewNode, Unit } from './types.ts'

type Check = HostedChecks['checks'][number]

/** Checks that wait on people, not on CI: reviews, merge restrictions, code owners. */
const APPROVAL = /^(?:reviews|restricted-merges|codeowners)(?:$|[\s/:(])/i
/** Checks a repository names as the CI that must pass. */
const REQUIRED = /^(?:Required CI|required_checks)/
/** How a CI check that did not pass ends. */
const ENDED_BADLY: ReadonlySet<string> = new Set(['failure', 'timed_out', 'action_required', 'cancelled'])
/** How a job ends when a test it names as failed is a result: one cancelled or skipped says nothing (spec 098). */
const JOB_FAILED: ReadonlySet<string> = new Set(['failure', 'timed_out'])
const RANK: Record<Level, number> = { safe: 0, mid: 1, high: 2 }

const ciChecks = (checks: HostedChecks) => checks.checks.filter((check) => !APPROVAL.test(check.name.trim()))
const isRequired = (check: Check) => REQUIRED.test(check.name.trim())
const succeeded = (check: Check) => check.status === 'completed' && check.conclusion === 'success'
/** Complete results of exactly this commit: none cut off, and none of another commit among them. */
const completeAt = (checks: HostedChecks, head: string) => checks.status === 'available' && !checks.truncated && checks.headSha === head && checks.checks.every((check) => check.headSha === head)

/**
 * Whether CI passed at `head`: complete results of that exact commit, no CI check that ended badly, and every required
 * check succeeded; or, where no check is named required, every CI check completed and one at least succeeded. Checks
 * that wait on reviews or code owners are no CI, whatever they say.
 */
export function ciPassedAtHead(checks: HostedChecks, head: string): boolean {
  if (!completeAt(checks, head)) return false
  const ci = ciChecks(checks)
  if (ci.some((check) => check.conclusion !== null && ENDED_BADLY.has(check.conclusion))) return false
  const required = ci.filter(isRequired)
  if (required.length) return required.every(succeeded)
  return ci.length > 0 && ci.every((check) => check.status === 'completed') && ci.some(succeeded)
}

/** Whether CI is still to come at the commit: no CI check there yet, or one not completed. Never for results that are not available. */
export function checksPending(checks: HostedChecks): boolean {
  if (checks.status !== 'available') return false
  const ci = ciChecks(checks)
  return ci.length === 0 || ci.some((check) => check.status !== 'completed')
}

/**
 * What CI's jobs say of each of `files` at exactly `head`, as results that stand for a run of the file on that commit's
 * content (spec 098). Only a file a job's log names counts: a whole suite that passed names none, and a runner's whole
 * suite can leave folders out, such as Rails' system tests, or run in one package of several. Only a job whose log shows
 * its checkout ending on `head` ran on it; one that tested a pull request's merge of `head` with its base ran on other
 * content, unless `head` already holds that base (`held`, the bases it holds). A log cut before its checkout says none.
 * A pass stands only when every CI check at the commit completed and none ended badly, since a job whose log was not read
 * could have failed the same file, and when no job's word is that the file failed. A failure is kept from a job that
 * failed or ran out of time. Nothing from results that are not complete results of that commit. Pure.
 */
export function receiptsAtHead(checks: HostedChecks, head: string, files: readonly string[], held: ReadonlySet<string> = new Set()): CiReceipt[] {
  if (!completeAt(checks, head)) return []
  const named = { wholeSuites: false }
  const jobs = checks.ci ?? []
  // A job ran on the commit's own content when its checkout ended on it, or on a pull request's merge of it with a base it holds.
  const ofHead = jobs.filter((job) => job.checkedOut === head || (job.merge === true && job.mergeHead === head && job.mergeBase !== undefined && held.has(job.mergeBase)))
  // Any job's word that a file failed stands against a pass of it, whatever became of that job, whatever it checked out, and before it ends.
  const anyJob = jobs.map((job) => ({ ...job, conclusion: job.conclusion ?? 'in_progress' }))
  const failedSomewhere = new Set(receiptsOf(anyJob, files, named).flatMap((receipt) => (receipt.outcome === 'failed' ? [receipt.path] : [])))
  const allWell = ciChecks(checks).every((check) => check.status === 'completed' && !(check.conclusion !== null && ENDED_BADLY.has(check.conclusion)))
  const passed = allWell ? receiptsOf(ofHead.filter((job) => job.conclusion === 'success'), files, named).filter((receipt) => receipt.outcome === 'passed' && !failedSomewhere.has(receipt.path)) : []
  const failed = receiptsOf(ofHead.filter((job) => job.conclusion !== null && JOB_FAILED.has(job.conclusion)), files, named).filter((receipt) => receipt.outcome === 'failed')
  const said = new Map([...passed, ...failed].map((receipt) => [receipt.path, receipt]))
  return files.flatMap((file) => said.get(file) ?? [])
}

/** The test files of `files` CI ran and passed on `head`'s own content, each with the job that ran it (`receiptsAtHead`). */
export const passedAtHead = (checks: HostedChecks, head: string, files: readonly string[], held: ReadonlySet<string> = new Set()): CiReceipt[] =>
  receiptsAtHead(checks, head, files, held).filter((receipt) => receipt.outcome === 'passed')

/** A test file the change keeps: CI's pass speaks for a change only when one comes with it. */
const keptTest = (file: { path: string; status: string }) => isTestPath(file.path) && !['deleted', 'removed', 'unchanged'].includes(file.status)

/** A test of a part that did not run here: CI's result for it is the one there is. */
const notRunHere = (test: { at_head?: string }) => test.at_head === undefined || test.at_head === 'not-run' || test.at_head === 'skipped'
const ciOf = ({ outcome, job, url }: { outcome: 'passed' | 'failed'; job: string; url: string }) => ({ outcome, job, url })

/** A changed definition the proof step runs tests for: what CI's pass stands in for when no test could answer here. */
const provable = (node: ReviewNode) => node.kind === 'function' && node.change !== 'removed' && node.facts.effect.value !== 'text'

const floorWith = (node: ReviewNode, proof: Proof): Floor => floor({ ...node.extras, effect: node.facts.effect.value, proof, exposure: node.facts.exposure.value, undo: node.facts.undo.value })
const sameFinding = (a: Finding, b: Finding) => a.rule === b.rule && a.text === b.text && a.by === b.by

/** "a", "a and b", "a, b and 2 more". */
function named(names: readonly string[]): string {
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : [...names]
  return shown.length < 2 ? (shown[0] ?? '') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
}

export interface CiPassedInput {
  /** The review's parts: as the proof step left them, or as a saved graph.json holds them, levelled. */
  nodes: readonly ReviewNode[]
  /** A saved review's units.json units, to bring up to date with their parts. */
  units?: readonly Unit[]
  /** The hosted checks to read, and the commit the review is of. */
  checks: HostedChecks
  head: string
  /** The change's files, with their status as git or the code host says it (`deleted`, `removed` and `unchanged` keep no test). */
  files: readonly { path: string; status: string }[]
}

/** One line of a part's reasons that the upgrade changed: `to` is null where the line goes. */
export interface CiPassedLine {
  from: string
  to: string | null
}

export interface CiPassed {
  /** Every part, in order: each upgraded one a copy with its proof, and once levelled its floor, reasons and floor finding, brought up to date. */
  nodes: ReviewNode[]
  /** The units given, with the reasons and the proof fact of each upgraded part they tell brought up to date. */
  units?: Unit[]
  /** The ids of the parts whose proof went from `unknown` to `ci-passed`. */
  upgraded: string[]
  /** Per upgraded part that had a level, the lines of its reasons that changed, for whatever else tells them. */
  lines: Record<string, CiPassedLine[]>
}

/**
 * What hosted CI that passed at the reviewed commit changes in a review, when the change keeps a test file: each changed
 * definition whose proof is `unknown` becomes `ci-passed`. It runs once the proof step has run, and again on a saved
 * review whose checks came in later, with no model asked: a levelled part gets the floor the rules give it, its old
 * floor's reason and finding replaced, and the units that tell it follow. Pure: its input is left alone.
 */
export function applyCiPassed({ nodes, units, checks, head, files }: CiPassedInput): CiPassed {
  const tests = files.filter(keptTest).map((file) => file.path)
  const passed = tests.length > 0 && ciPassedAtHead(checks, head)
  const ci = ciChecks(checks).filter(succeeded).sort((a, b) => Number(isRequired(b)) - Number(isRequired(a)))
  // Which test files the jobs at this commit ran, and how each went, read from their logs (spec 087).
  const jobs = checks.headSha === head ? (checks.ci ?? []) : []
  const upgraded: string[] = []
  const lines: Record<string, CiPassedLine[]> = {}
  /** Each upgraded part's proof, before and after. */
  const proofs = new Map<string, { before: Fact<Proof>; after: Fact<Proof> }>()
  const next = nodes.map((node) => {
    // Each of its tests that did not run here, but ran in CI: marked with how it went and the job.
    const receipts = jobs.length && node.tests?.length ? receiptsOf(jobs, node.tests.filter(notRunHere).map((test) => test.path)) : []
    const byFile = new Map(receipts.map((receipt) => [receipt.path, receipt]))
    const marked = byFile.size ? node.tests!.map((test) => (notRunHere(test) && byFile.has(test.path) ? { ...test, ci: ciOf(byFile.get(test.path)!) } : test)) : node.tests
    const passedHere = receipts.filter((receipt) => receipt.outcome === 'passed')
    const failedHere = receipts.some((receipt) => receipt.outcome === 'failed')
    const byFiles = passedHere.length > 0 && !failedHere
    if (!provable(node) || node.facts.proof.value !== 'unknown' || !(byFiles || passed)) {
      if (marked === node.tests) return node
      return { ...node, tests: marked }
    }
    const copy = structuredClone(node)
    if (marked) copy.tests = structuredClone(marked)
    copy.facts.proof = {
      value: 'ci-passed',
      evidence: byFiles
        ? `Its tests passed in CI at this commit: ${named(passedHere.map((receipt) => `${receipt.path} (${receipt.job})`))}; hobkin did not run them. Here: ${node.facts.proof.evidence}`
        : `Tests passed in CI at this commit (${named([...new Set(ci.map((check) => check.name))])}), with ${named(tests)} in the change; hobkin did not run them. Here: ${node.facts.proof.evidence}`,
    }
    upgraded.push(node.id)
    proofs.set(node.id, { before: node.facts.proof, after: copy.facts.proof })
    if (copy.level) lines[node.id] = refloor(copy, floorWith(node, 'unknown'), floorWith(copy, 'ci-passed'))
    return copy
  })
  return { nodes: next, ...(units ? { units: units.map((unit) => followParts(unit, proofs, lines)) } : {}), upgraded, lines }
}

/** A levelled part on its new floor: its rule, its floor's reason and finding replaced, raised to the floor if below it. */
function refloor(node: ReviewNode, before: Floor, after: Floor): CiPassedLine[] {
  const level = node.level!
  const changed: CiPassedLine[] = []
  if (before.why !== after.why) {
    level.why = level.why.map((line) => (line === before.why ? after.why : line))
    changed.push({ from: before.why, to: after.why })
  }
  if (before.finding && !(after.finding && sameFinding(before.finding, after.finding))) {
    node.findings = node.findings.filter((finding) => !sameFinding(finding, before.finding!))
    changed.push({ from: before.finding.text, to: after.finding?.text ?? null })
  }
  if (after.finding && !node.findings.some((finding) => sameFinding(finding, after.finding!))) node.findings.push(after.finding)
  level.floor = after.level
  level.rule = after.rule
  if (RANK[after.level] > RANK[level.current]) level.current = after.level
  return changed
}

/** A unit after its parts were upgraded: each changed reason line replaced once per part, and the proof fact of the part it is told by. */
function followParts(unit: Unit, proofs: ReadonlyMap<string, { before: Fact<Proof>; after: Fact<Proof> }>, lines: Readonly<Record<string, CiPassedLine[]>>): Unit {
  const members = unit.nodes.filter((id) => proofs.has(id))
  if (!members.length) return unit
  let why = [...unit.why_level]
  for (const id of members) {
    for (const { from, to } of lines[id] ?? []) {
      const at = why.indexOf(from)
      if (at >= 0) why = [...why.slice(0, at), ...(to === null ? [] : [to]), ...why.slice(at + 1)]
    }
  }
  // A unit's facts are those of the part it is told by: where that is an upgraded part, its proof follows.
  const by = members.map((id) => proofs.get(id)!).find(({ before }) => unit.facts.proof.value === before.value && unit.facts.proof.evidence === before.evidence)
  return { ...unit, why_level: why, ...(by ? { facts: { ...unit.facts, proof: by.after } } : {}) }
}
