import type { ReviewCi } from '#shared/review/ci.ts'
/**
 * The evidence above the verdict (053-work-control-room, "The review of a large change"): one line each, in this order,
 * for the tests, the AI review's answer, the models and proofs, and how many of the nodes that need the reviewer are
 * seen, and for a pull request how it would merge and how its CI stands, as its code host last said. Each says what it
 * counts, and where it goes when there is something to open. What did not run never reads as a pass: no tests, no
 * models or no answer yet are said in plain words, in a quiet tone. Pure.
 */
import type { AssessmentStatus, ChangeAssessment } from '#shared/review/assessment.ts'
import type { ReviewNode } from '#shared/review/types.ts'
import type { Tone } from '../../proofs/run/run-view.ts'
import type { ModelRow } from '../story/node-models.ts'
import type { MergeState, PullCi, PullMerge } from './merge.ts'
import { headerBadge, NO_VERDICT, type HeaderBadge, type UnitMatter } from './sidebar.ts'

export interface EvidenceFacts {
  /** Every node of the review, the folded ones too. */
  nodes: readonly Pick<ReviewNode, 'id' | 'kind' | 'status' | 'supports' | 'attention'>[]
  /** The change review, once it is ready. */
  assessment: Pick<ChangeAssessment, 'summary'> | null
  /** How the change review stands, as the host says. */
  status: AssessmentStatus | null | undefined
  /** The parts the panel lists as needing a look, with the step or node each goes to. */
  parts: readonly Pick<UnitMatter, 'level' | 'step' | 'node'>[]
  /** The change's models, as the panel lists them. */
  models: readonly Pick<ModelRow, 'run' | 'tone'>[]
  seen: ReadonlySet<string>
  /** For a pull request, its merge as its code host last said it; none for a change with no pull request read. */
  merge?: PullMerge | null
  ci?: ReviewCi | null
  candidate?: string
}

/** What a line opens: a node of the graph, a step, the proof beside the review, or the next node that needs the reviewer and is not seen. */
export type EvidenceOpens = { to: 'node'; id: string } | { to: 'step'; index: number } | { to: 'proof' } | { to: 'unseen' }

export interface EvidenceLine {
  key: 'tests' | 'answer' | 'models' | 'seen' | 'merge' | 'ci'
  label: string
  text: string
  tone: Tone
  /** Null when there is nothing to open: the line is plain text. */
  opens: EvidenceOpens | null
}

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`
const joined = (parts: readonly (string | null)[]) => parts.filter((part) => part != null).join(' · ')

function testsLine(nodes: EvidenceFacts['nodes']): EvidenceLine {
  // A helper the tests use is a test node, and no test of its own.
  const tests = nodes.filter((node) => node.kind === 'test' && !node.supports?.length)
  if (tests.length === 0) return { key: 'tests', label: 'Tests', text: 'None in this change', tone: 'quiet', opens: null }
  const passed = tests.filter((node) => node.status === 'passed' || node.status === 'proves-change')
  const failed = tests.filter((node) => node.status === 'failed')
  const unran = tests.filter((node) => !passed.includes(node) && !failed.includes(node))
  const text = joined([
    passed.length ? counted(passed.length, 'passes', 'pass') : null,
    failed.length ? counted(failed.length, 'fails', 'fail') : null,
    unran.length ? `${unran.length} did not run` : null,
  ])
  const tone = testsTone(passed.length, failed.length, unran.length)
  // A test that failed is the one to read first, then one that did not run.
  const first = failed[0] ?? unran[0] ?? passed[0]!
  return { key: 'tests', label: 'Tests', text, tone, opens: { to: 'node', id: first.id } }
}

function testsTone(passed: number, failed: number, unran: number): Tone {
  if (failed) return 'bad'
  if (!unran) return 'ok'
  return passed ? 'warn' : 'quiet'
}

function answerLine({ assessment, status, parts }: EvidenceFacts): EvidenceLine {
  const line = (text: string, tone: Tone, opens: EvidenceOpens | null = null): EvidenceLine => ({ key: 'answer', label: 'Review', text, tone, opens })
  const badge = headerBadge(assessment, status)
  if (badge.kind === 'reviewing') return line(badge.now === 'Waiting for its turn' ? badge.now : badge.label, 'live')
  if (badge.kind === 'failed') return line('Stopped before its answer', 'warn')
  if (badge.kind === 'none') return line(badge.label === NO_VERDICT ? NO_VERDICT : 'No answer yet', 'quiet')

  const summary = assessment?.summary ?? (status?.state === 'ready' ? status.summary : undefined)
  const needs = summary?.needsYou ?? 0
  const risky = badge.deploy === 'risky'
  // The header says "Risky to deploy" in full right above: here the line keeps to a narrow panel's width.
  const needing = needs ? `${counted(needs, 'part needs', 'parts need')} you` : 'nothing needs you'
  return line(`${risky ? 'Risky' : 'Safe'} · ${needing}`, risky ? 'bad' : 'ok', needs ? firstPartOpens(parts) : null)
}

/** Where the first part that needs a look goes: its step, else its node. Null when none goes anywhere. */
function firstPartOpens(parts: EvidenceFacts['parts']): EvidenceOpens | null {
  const first = parts.find((part) => part.level === 'high' && (part.step != null || part.node != null))
  if (!first) return null
  return first.step != null ? { to: 'step', index: first.step } : { to: 'node', id: first.node! }
}

function modelsLine(models: EvidenceFacts['models']): EvidenceLine {
  const line = (text: string, tone: Tone, opens: EvidenceOpens | null): EvidenceLine => ({ key: 'models', label: 'Models and proofs', text, tone, opens })
  if (models.length === 0) return line('None in this change', 'quiet', null)
  const of = (...tones: Tone[]) => models.filter((model) => tones.includes(model.tone)).length
  const hold = of('ok', 'warn')
  const fail = of('bad')
  const checking = of('live')
  const unchecked = of('quiet')
  const text =
    hold === models.length
      ? `${hold} of ${counted(hold, 'holds', 'hold')}`
      : joined([
          hold ? counted(hold, 'holds', 'hold') : null,
          fail ? counted(fail, 'fails', 'fail') : null,
          checking ? `${checking} still checking` : null,
          unchecked ? `${unchecked} not checked` : null,
        ])
  const tone = modelsTone({ hold, fail, checking, unchecked, warned: of('warn') })
  return line(text, tone, models.some((model) => model.run) ? { to: 'proof' } : null)
}

/** A failure first, then a check still running; a model that holds with a warning, or one not checked, is a warning. */
function modelsTone(counts: { hold: number; fail: number; checking: number; unchecked: number; warned: number }): Tone {
  if (counts.fail) return 'bad'
  if (counts.checking) return 'live'
  if (counts.hold === 0) return 'quiet'
  if (counts.unchecked || counts.warned) return 'warn'
  return 'ok'
}

/** How many of the nodes that need the reviewer are not seen yet. */
export function unseenNeeds(nodes: EvidenceFacts['nodes'], seen: ReadonlySet<string>): number {
  return nodes.filter((node) => node.attention?.tier === 'needs-you' && !seen.has(node.id)).length
}

function seenLine({ nodes, seen }: EvidenceFacts): EvidenceLine {
  const line = (text: string, tone: Tone, opens: EvidenceOpens | null = null): EvidenceLine => ({ key: 'seen', label: 'Needs you', text, tone, opens })
  // A review from an older host says nothing of what needs the reviewer.
  if (!nodes.some((node) => node.attention)) return line('Not said in this review', 'quiet')
  const needs = nodes.filter((node) => node.attention?.tier === 'needs-you').length
  if (needs === 0) return line('Nothing', 'quiet')
  const unseen = unseenNeeds(nodes, seen)
  return line(`${needs - unseen} of ${needs} seen`, unseen ? 'warn' : 'ok', unseen ? { to: 'unseen' } : null)
}

/** How a pull request would merge, by its code host's word, each in short words and the tone of what it means for a yes. */
const MERGE_WORDS: Readonly<Record<MergeState, readonly [(base: string) => string, Tone]>> = {
  clean: [() => 'Merges cleanly', 'ok'],
  conflicts: [(base) => `Conflicts with ${base}`, 'bad'],
  behind: [(base) => `Behind ${base}`, 'warn'],
  blocked: [() => 'Held by branch protection', 'warn'],
  draft: [() => 'A draft', 'quiet'],
  unknown: [() => 'Not worked out yet', 'quiet'],
}

function ciLine(ci: PullCi | null): EvidenceLine {
  const line = (text: string, tone: Tone): EvidenceLine => ({ key: 'ci', label: 'CI', text, tone, opens: null })
  if (!ci) return line('Not read', 'quiet')
  if (ci.state === 'none') return line('None reported', 'quiet')
  if (ci.state === 'failed') return line(`Failed: ${ci.failed.join(', ')}`, 'bad')
  if (ci.state === 'running') return line(`Running · ${ci.total - ci.running} of ${ci.total} done`, 'live')
  return line(`${ci.total} passed`, 'ok')
}

/**
 * A pull request's merge and its CI, as its code host last said them, so what holds a merge back shows before any press.
 * A read that failed is said once, quietly, as advice: it holds nothing back.
 */
function mergeLines({ state, base, ci, unread }: PullMerge): EvidenceLine[] {
  if (state == null) return [{ key: 'merge', label: 'Merge', text: `Not read${unread ? `: ${unread}` : ''}`, tone: 'quiet', opens: null }]
  const [words, tone] = MERGE_WORDS[state]
  return [{ key: 'merge', label: 'Merge', text: words(base ?? 'its base'), tone, opens: null }, ciLine(ci)]
}

function statusLine(ci: ReviewCi, candidate?: string): EvidenceLine {
  const line = (text: string, tone: Tone): EvidenceLine => ({ key: 'ci', label: 'CI', text, tone, opens: null })
  if (ci.state === 'stale' || (candidate && ci.head !== candidate)) return line('For another commit', 'quiet')
  if (ci.state === 'unavailable') return line('Unavailable', 'quiet')
  if (ci.state === 'pending') return line(ci.total ? `Pending · ${ci.total - ci.running} of ${ci.total} done` : 'Pending · none reported', 'live')
  if (ci.state === 'failed') return line(`Failed: ${ci.failed.join(', ')}`, 'bad')
  return line('Reported checks passed', 'ok')
}

export function evidenceLines(facts: EvidenceFacts): EvidenceLine[] {
  const merge = facts.merge ? mergeLines(facts.merge) : []
  const lines = [testsLine(facts.nodes), answerLine(facts), modelsLine(facts.models), seenLine(facts), ...merge.filter((line) => line.key !== 'ci')]
  if (facts.ci) return [...lines, statusLine(facts.ci, facts.candidate)]
  // A merge snapshot is only relevant to the candidate on screen.
  if (facts.merge && facts.candidate && facts.merge.head !== facts.candidate) {
    return [...lines, { key: 'ci', label: 'CI', text: 'For another commit', tone: 'quiet', opens: null }]
  }
  return [...lines, ...merge.filter((line) => line.key === 'ci')]
}

/** What the first press of a yes says while nodes that need the reviewer are not seen. Null when every one is. */
export function unseenWords(unseen: number): string | null {
  if (unseen <= 0) return null
  return unseen === 1 ? '1 node that needs you is not seen yet. U goes to it.' : `${unseen} nodes that need you are not seen yet. U goes to the next.`
}

/**
 * What the first press of a yes says while hobkin's own review gives it nothing to go on: it stopped, or finished with
 * no deployment verdict, as when its tests could not run. It advises and never holds the yes back. Null when the review
 * answered, is under way, or was never asked for.
 */
export function unansweredWords(badge: HeaderBadge): string | null {
  if (badge.kind === 'failed') return "hobkin's review stopped before its answer, so this goes ahead on your word alone."
  if (badge.kind === 'none' && badge.label === NO_VERDICT) return "hobkin's review gave no deployment verdict, so this goes ahead on your word alone."
  return null
}
