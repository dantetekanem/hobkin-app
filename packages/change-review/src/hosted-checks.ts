/**
 * Hosted CI at the reviewed commit, read without trust: whether its checks count as tests that ran and passed there,
 * whether they are still to come, and what a pass changes in a review. A pass is never local proof: it says that tests
 * ran, not what they reach. Only strict per-file job receipts from `receiptsAtHead` grant `ci-passed`, and reapplying
 * checks that no longer pass revokes `ci-passed` back to its prior proof.
 */
import { type CiReceipt, normalizeCiPath } from './ci-receipts.ts'
import { floor } from './floor.ts'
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

function hasBadConclusionFrom(checks: HostedChecks, ci: readonly Check[]): boolean {
  if (ci.some((check) => check.conclusion !== null && ENDED_BADLY.has(check.conclusion))) return true
  return (checks.ci ?? []).some((job) => (job.conclusion !== null && ENDED_BADLY.has(job.conclusion)) || job.files.some((file) => file.outcome === 'failed'))
}

/** Whether hosted checks at `head` hold any CI check or job that ended badly or reported a failed test file. */
export function hasBadConclusion(checks: HostedChecks | undefined, head: string): boolean {
  if (!checks || checks.status !== 'available' || checks.headSha !== head) return false
  return hasBadConclusionFrom(checks, ciChecks(checks))
}

function maxJobStamp(checks: HostedChecks): [number, number] | null {
  let best: [number, number] | null = null
  for (const job of checks.ci ?? []) {
    const match = /\/runs\/(\d+)\/job\/(\d+)/.exec(job.url)
    if (!match) continue
    const pair: [number, number] = [Number(match[1]), Number(match[2])]
    if (!best || pair[0] > best[0] || (pair[0] === best[0] && pair[1] > best[1])) best = pair
  }
  return best
}

const stampGreater = (a: [number, number], b: [number, number]) => a[0] > b[0] || (a[0] === b[0] && a[1] > b[1])

/**
 * Guards against an out-of-order stale success overwriting a newer failure at `head`: once `prev` has a bad
 * conclusion at `head`, a non-failing incoming snapshot is rejected unless it shows a strictly newer completed run.
 */
export function isStaleSuccessOverFailure(prev: HostedChecks | undefined, fresh: HostedChecks, head: string): boolean {
  if (!prev || prev.status !== 'available' || prev.headSha !== head) return false
  const prevCi = ciChecks(prev)
  if (!hasBadConclusionFrom(prev, prevCi)) return false
  if (fresh.status !== 'available' || fresh.headSha !== head) return true
  const freshCi = ciChecks(fresh)
  if (hasBadConclusionFrom(fresh, freshCi)) return false
  if (freshCi.length === 0 || freshCi.some((check) => check.status !== 'completed')) return true
  if (freshCi.length < prevCi.length) return true
  const prevStamp = maxJobStamp(prev)
  const freshStamp = maxJobStamp(fresh)
  if (prevStamp && freshStamp) return !stampGreater(freshStamp, prevStamp)
  if (prevStamp && !freshStamp) return true
  const prevCompleted = prevCi.filter((check) => check.status === 'completed').length
  const freshCompleted = freshCi.filter((check) => check.status === 'completed').length
  if (freshCi.length > prevCi.length && freshCompleted > prevCompleted) return false
  return true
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
  if (!files.length || !completeAt(checks, head)) return []
  const fileSet = new Set(files)
  const allWell = ciChecks(checks).every((check) => check.status === 'completed' && !(check.conclusion !== null && ENDED_BADLY.has(check.conclusion)))
  const failedSomewhere = new Set<string>()
  const firstPass = new Map<string, CiReceipt>()
  const firstFail = new Map<string, CiReceipt>()
  for (const job of checks.ci ?? []) {
    // A job ran on the commit's own content when its checkout ended on it, or on a pull request's merge of it with a base it holds.
    const isOfHead = job.checkedOut === head || (job.merge === true && job.mergeHead === head && job.mergeBase !== undefined && held.has(job.mergeBase))
    const canPass = allWell && isOfHead && job.conclusion === 'success'
    const canFail = isOfHead && job.conclusion !== null && JOB_FAILED.has(job.conclusion)
    const outcomes = new Map<string, 'passed' | 'failed'>()
    for (const named of job.files) {
      const file = normalizeCiPath(named.path)
      if (fileSet.has(file) && outcomes.get(file) !== 'failed') outcomes.set(file, named.outcome)
    }
    for (const [path, outcome] of outcomes) {
      if (outcome === 'failed') {
        failedSomewhere.add(path)
        if (canFail && !firstFail.has(path)) firstFail.set(path, { path, outcome: 'failed', job: job.name, url: job.url })
      } else if (canPass && !firstPass.has(path)) {
        firstPass.set(path, { path, outcome: 'passed', job: job.name, url: job.url })
      }
    }
  }
  return files.flatMap((file) => firstFail.get(file) ?? (!failedSomewhere.has(file) ? firstPass.get(file) : undefined) ?? [])
}

/** The test files of `files` CI ran and passed on `head`'s own content, each with the job that ran it (`receiptsAtHead`). */
export const passedAtHead = (checks: HostedChecks, head: string, files: readonly string[], held: ReadonlySet<string> = new Set()): CiReceipt[] =>
  receiptsAtHead(checks, head, files, held).filter((receipt) => receipt.outcome === 'passed')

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

/** Recovers the original local evidence from an earlier `ci-passed` string when `extras.priorProof` was not saved. */
function restoredFromHere(proof: Fact<Proof>): string {
  const marker = ' Here: '
  const at = proof.evidence.indexOf(marker)
  return at >= 0 ? proof.evidence.slice(at + marker.length) : 'tests did not run here; prior hosted CI pass no longer holds'
}

export interface CiPassedInput {
  /** The review's parts: as the proof step left them, or as a saved graph.json holds them, levelled. */
  nodes: readonly ReviewNode[]
  /** A saved review's units.json units, to bring up to date with their parts. */
  units?: readonly Unit[]
  /** The hosted checks to read, and the commit the review is of. */
  checks: HostedChecks
  head: string
  /** The change's files, kept for callers; aggregate checks never grant CI credit without strict per-file receipts. */
  files?: readonly { path: string; status: string }[]
  /** Base commits merged by PR-merge CI jobs that `head` already holds. */
  held?: ReadonlySet<string>
}

/** One line of a part's reasons that an upgrade or revocation changed: `from` is null when a line is added, `to` is null when removed. */
export interface CiPassedLine {
  from: string | null
  to: string | null
}

export interface CiPassed {
  /** Every part, in order: each upgraded or revoked one a copy with its proof, and once levelled its floor, reasons and floor finding, brought up to date. */
  nodes: ReviewNode[]
  /** The units given, with the reasons and the proof fact of each upgraded or revoked part they tell brought up to date. */
  units?: Unit[]
  /** The ids of the parts whose proof went from `unknown` to `ci-passed`. */
  upgraded: string[]
  /** The ids of the parts whose proof was revoked from `ci-passed` back to its prior proof. */
  revoked: string[]
  /** Per upgraded or revoked part that had a level, the lines of its reasons that changed, for whatever else tells them. */
  lines: Record<string, CiPassedLine[]>
}

/**
 * Applies strict hosted CI receipts at `head` to a review's parts. A provable `unknown` part becomes `ci-passed` ONLY
 * when `receiptsAtHead` returns at least one strict `passed` receipt for a linked `notRunHere` test file of that part
 * and zero `failed` receipts for any of its tests. Reapplying checks that no longer provide valid strict passing
 * receipts revokes `ci-passed` back to `extras.priorProof` (or `unknown`), clears stale pass annotations, records any
 * failed receipt, and updates floors and units. Pure: its input is left alone.
 */
export function applyCiPassed({ nodes, units, checks, head, held = new Set() }: CiPassedInput): CiPassed {
  const upgraded: string[] = []
  const revoked: string[] = []
  const lines: Record<string, CiPassedLine[]> = {}
  /** Each upgraded or revoked part's proof, before and after. */
  const proofs = new Map<string, { before: Fact<Proof>; after: Fact<Proof> }>()
  const unionPaths = new Set<string>()
  for (const node of nodes) {
    if (!node.tests) continue
    for (const test of node.tests) unionPaths.add(test.path)
  }
  const receiptByPath = new Map(
    (unionPaths.size ? receiptsAtHead(checks, head, [...unionPaths], held) : []).map((receipt) => [receipt.path, receipt] as const),
  )
  const next = nodes.map((node) => {
    const allPaths = [...new Set((node.tests ?? []).map((test) => test.path))]
    const unrunSet = new Set((node.tests ?? []).filter(notRunHere).map((test) => test.path))
    const allReceipts: CiReceipt[] = []
    const unrunReceipts: CiReceipt[] = []
    const byFile = new Map<string, CiReceipt>()
    for (const path of allPaths) {
      const receipt = receiptByPath.get(path)
      if (!receipt) continue
      allReceipts.push(receipt)
      if (unrunSet.has(path)) {
        unrunReceipts.push(receipt)
        byFile.set(path, receipt)
      }
    }

    let testsChanged = false
    const marked = node.tests?.map((test) => {
      if (!notRunHere(test)) return test
      const receipt = byFile.get(test.path)
      if (receipt) {
        const nextCi = ciOf(receipt)
        if (test.ci?.outcome === nextCi.outcome && test.ci?.job === nextCi.job && test.ci?.url === nextCi.url) return test
        testsChanged = true
        return { ...test, ci: nextCi }
      }
      if (!test.ci) return test
      testsChanged = true
      const { ci: _cleared, ...rest } = test
      return rest
    })

    const passedHere = unrunReceipts.filter((receipt) => receipt.outcome === 'passed')
    const failedHere = allReceipts.some((receipt) => receipt.outcome === 'failed')
    const strictPass = passedHere.length > 0 && !failedHere

    if (node.facts.proof.value === 'ci-passed' && (!provable(node) || !strictPass)) {
      const copy = structuredClone(node)
      if (marked && testsChanged) copy.tests = structuredClone(marked)
      const restored: Fact<Proof> = node.extras.priorProof
        ? structuredClone(node.extras.priorProof)
        : { value: 'unknown', evidence: restoredFromHere(node.facts.proof) }
      delete copy.extras.priorProof
      copy.facts.proof = restored
      revoked.push(node.id)
      proofs.set(node.id, { before: node.facts.proof, after: copy.facts.proof })
      if (copy.level) lines[node.id] = refloor(copy, floorWith(node, 'ci-passed'), floorWith(copy, copy.facts.proof.value))
      return copy
    }

    if (provable(node) && node.facts.proof.value === 'unknown' && strictPass) {
      const copy = structuredClone(node)
      if (marked && testsChanged) copy.tests = structuredClone(marked)
      copy.extras.priorProof = structuredClone(node.facts.proof)
      copy.facts.proof = {
        value: 'ci-passed',
        evidence: `Its tests passed in CI at this commit: ${named(passedHere.map((receipt) => `${receipt.path} (${receipt.job})`))}; hobkin did not run them. Here: ${node.facts.proof.evidence}`,
      }
      upgraded.push(node.id)
      proofs.set(node.id, { before: node.facts.proof, after: copy.facts.proof })
      if (copy.level) lines[node.id] = refloor(copy, floorWith(node, 'unknown'), floorWith(copy, 'ci-passed'))
      return copy
    }

    if (!testsChanged || !marked) return node
    return { ...node, tests: marked }
  })
  return { nodes: next, ...(units ? { units: units.map((unit) => followParts(unit, proofs, lines)) } : {}), upgraded, revoked, lines }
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
  if (after.finding && !node.findings.some((finding) => sameFinding(finding, after.finding!))) {
    node.findings.push(after.finding)
    if (!before.finding) changed.push({ from: null, to: after.finding.text })
  }
  level.floor = after.level
  level.rule = after.rule
  if (RANK[after.level] > RANK[level.current]) level.current = after.level
  return changed
}

/** A unit after its parts were upgraded or revoked: each changed reason line updated once per part, and the proof fact follows. */
function followParts(unit: Unit, proofs: ReadonlyMap<string, { before: Fact<Proof>; after: Fact<Proof> }>, lines: Readonly<Record<string, CiPassedLine[]>>): Unit {
  const members = unit.nodes.filter((id) => proofs.has(id))
  if (!members.length) return unit
  let why = [...unit.why_level]
  for (const id of members) {
    for (const { from, to } of lines[id] ?? []) {
      if (from === null) {
        if (to !== null && !why.includes(to)) why.push(to)
        continue
      }
      const at = why.indexOf(from)
      if (at >= 0) why = [...why.slice(0, at), ...(to === null ? [] : [to]), ...why.slice(at + 1)]
    }
  }
  // A unit's facts are those of the part it is told by: where that is an upgraded or revoked part, its proof follows.
  const by = members.map((id) => proofs.get(id)!).find(({ before }) => unit.facts.proof.value === before.value && unit.facts.proof.evidence === before.evidence)
  return { ...unit, why_level: why, ...(by ? { facts: { ...unit.facts, proof: by.after } } : {}) }
}
