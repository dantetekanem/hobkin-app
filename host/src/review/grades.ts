/**
 * The bridge from a finished Change Review to Hobkin (spec 063): the five ratings, with their kind, go to the runtime's
 * `recordGrades` so YOLO mode reads the numbers the user sees. They go only from a review this host built, made at the
 * commit the change is at, and only complete. Nothing an agent's run writes can pass for them: the runtime's `item`
 * command takes none, and no command or tool of this app names the door, which only the host walks through.
 */
import { withdrawGrades } from 'hobkin/src/cli/work/review-grades.mjs'
import { NEED_LINE_LIMIT, NEED_NAMES, type NeedItem, type NeedKind, type NeedName, type NeedScore, type ProofDecision, type ReviewNeeds } from '#shared/review/needs.ts'
import { reviewIdOf, type ReviewTarget } from '#shared/review/ids.ts'
import { cleanProse } from '#shared/review/prose.ts'

/**
 * What `recordGrades` takes (`assertReview` in Hobkin's `classified.mjs`): a kind, the full commit, each score with its line and facts, what would
 * raise it and whether a rule set it, optional missing gap and deterministic proof decision. No rate.
 */
export interface Grades {
  base: string
  kind: NeedKind
  head: string
  scores: Record<NeedName, NeedScore>
  missing?: string
  decision?: ProofDecision
  proofCoverage?: ReviewNeeds['proofCoverage']
}

/** Hobkin's door for them, when it has one. Looked up on the module, since an older Hobkin has none. */
export interface GradesRuntime {
  recordGrades?: (root: string, slug: string, item: string, grades: Grades) => unknown
}

/** How a send ended: recorded, refused in the runtime's words, no door in this Hobkin, or not a record the host sends at all. */
export type GradeOutcome = { state: 'recorded' } | { state: 'refused'; why: string } | { state: 'unavailable' } | { state: 'skipped'; why: string }

/** The most things that would raise a score that Hobkin keeps of it. */
const MOST_ITEMS = 5
const raiseOf = ({ at, do: action, why, gain, effort }: NeedItem): NeedItem => ({ at, do: action, why, gain, effort })

/** The ratings as the runtime takes them, or null when they are not the change review's own, complete, and at this commit. */
export function gradesOf(needs: ReviewNeeds | null | undefined, head: string | null): Grades | null {
  if (!needs?.base || !/^[0-9a-f]{40}$/.test(needs.base) || needs.base === head || needs.by !== 'change-review' || !needs.kind || !head || needs.head !== head) return null
  if (needs.decision) {
    if (needs.decision.candidate.head !== head) return null
    if (needs.decision.candidate.base && needs.decision.candidate.base !== needs.base) return null
  }
  const scores = {} as Record<NeedName, NeedScore>
  for (const name of NEED_NAMES) {
    const given = needs.scores[name]
    // Hobkin takes a score only with its line of evidence, so one without is not whole yet.
    if (!given || !given.evidence.trim()) return null
    const facts = Array.isArray(given.facts)
      ? given.facts
          .flatMap((fact) => {
            const cleaned = cleanProse(fact, NEED_LINE_LIMIT)
            return cleaned ? [cleaned] : []
          })
          .slice(0, 64)
      : []
    const items = (given.items ?? []).slice(0, MOST_ITEMS).map(raiseOf)
    scores[name] = {
      score: given.score,
      evidence: given.evidence,
      ...(facts.length ? { facts } : {}),
      ...(items.length ? { items } : {}),
      ...(given.byRule === true ? { byRule: true } : {}),
    }
  }
  const missing = needs.missing ? cleanProse(needs.missing, NEED_LINE_LIMIT) : ''
  const proofCoverage = needs.kind === 'state-machine' && needs.proofCoverage && !missing && !needs.atOtherCommit && needs.decision?.eligibility !== 'held' ? needs.proofCoverage : undefined
  return {
    base: needs.base,
    kind: needs.kind,
    head: needs.head,
    scores,
    ...(missing ? { missing } : {}),
    ...(needs.decision ? { decision: needs.decision } : {}),
    ...(proofCoverage ? { proofCoverage } : {}),
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Hobkin's own door, found when it is wanted: a Hobkin that gains it while the host runs is used from then on. */
export async function hobkinGradesRuntime(): Promise<GradesRuntime> {
  try {
    const module = (await import('hobkin/src/cli/work/review-grades.mjs')) as GradesRuntime
    return { recordGrades: module.recordGrades }
  } catch {
    return {}
  }
}

export type ChangeTarget = Extract<ReviewTarget, { kind: 'change' }>

export interface GradesBridgeOptions {
  root: () => string
  runtime?: () => Promise<GradesRuntime>
  /** Resolves a non-change target (such as a GitHub pull request) to its matching finished Work change, when one exists. */
  resolveTarget?: (target: ReviewTarget) => ChangeTarget | null
  /** Called once after new or updated grades are written to Hobkin's runtime (never on deduplicated repeats). */
  onRecorded?: (target: ChangeTarget, head: string) => void
  log?: (line: string) => void
}

export class GradesBridge {
  private readonly options: GradesBridgeOptions
  /** Refreshes repeat the same grades; a rebuilt review at the same commit can have new evidence. */
  private readonly done = new Map<string, { evidence: string; outcome: GradeOutcome }>()

  constructor(options: GradesBridgeOptions) {
    this.options = options
  }

  private readonly generations = new Map<string, number>()

  private resolve(target: ReviewTarget): ChangeTarget | null {
    return target.kind === 'change' ? target : (this.options.resolveTarget?.(target) ?? null)
  }

  withdraw(target: ReviewTarget, head: string, base: string) {
    const resolved = this.resolve(target)
    if (!resolved) return
    const key = `${reviewIdOf(resolved)}@${head}`
    this.generations.set(key, (this.generations.get(key) ?? 0) + 1)
    this.done.delete(key)
    withdrawGrades(this.options.root(), resolved.slug, resolved.item, head, base)
  }

  /** What became of this change's grades at this commit, when the host sent or refused to send them. */
  outcomeOf(target: ReviewTarget, head: string): GradeOutcome | undefined {
    const resolved = this.resolve(target)
    if (!resolved) return undefined
    return this.done.get(`${reviewIdOf(resolved)}@${head}`)?.outcome
  }

  /** Send a finished review's grades once; reconsider them when the evidence changes. */
  async send(target: ReviewTarget, needs: ReviewNeeds | null | undefined, current: string | null): Promise<GradeOutcome> {
    const resolved = this.resolve(target)
    if (!resolved) return { state: 'skipped', why: 'Only a Hobkin change has grades to record.' }
    const grades = gradesOf(needs, current)
    if (!grades) return { state: 'skipped', why: 'Its ratings are not the change review\'s complete ratings at the commit the change is at.' }
    const key = `${reviewIdOf(resolved)}@${grades.head}`
    const evidence = JSON.stringify(grades)
    const known = this.done.get(key)
    if (known?.evidence === evidence && known.outcome.state !== 'unavailable') return known.outcome

    const generation = this.generations.get(key)
    const { recordGrades } = await (this.options.runtime ?? hobkinGradesRuntime)()
    if (generation !== this.generations.get(key)) return { state: 'skipped', why: 'A new review is replacing these grades.' }
    if (!recordGrades) {
      // Not kept: once Hobkin has the door, the same review goes.
      const none: GradeOutcome = { state: 'unavailable' }
      this.done.set(key, { evidence, outcome: none })
      return none
    }
    try {
      await recordGrades(this.options.root(), resolved.slug, resolved.item, grades)
      if (generation !== this.generations.get(key)) return { state: 'skipped', why: 'A new review is replacing these grades.' }
      const recorded: GradeOutcome = { state: 'recorded' }
      this.done.set(key, { evidence, outcome: recorded })
      this.options.onRecorded?.(resolved, grades.head)
      return recorded
    } catch (error) {
      if (generation !== this.generations.get(key)) return { state: 'skipped', why: 'A new review is replacing these grades.' }
      const refused: GradeOutcome = { state: 'refused', why: messageOf(error) }
      if (error instanceof Error && 'code' in error && error.code === 'STALE_SURVEY_HEAD') this.done.delete(key)
      else this.done.set(key, { evidence, outcome: refused })
      this.options.log?.(`Grades of ${reviewIdOf(resolved)} at ${grades.head.slice(0, 7)} were not recorded: ${refused.why}`)
      return refused
    }
  }
}
