/**
 * What a card of the review's story says, and in what order, decided before anything is drawn (086-review-rework; the
 * user, 2026-12-03: "the review box show a lot of non-needed information, we need to think with the BRIEF rules on how
 * to make that storyline move consistently"). Every card has the same parts in the same order, and a part with nothing
 * to say takes no room: the eyebrow (the step and the part's level), the bottom line, where it is run from (changed code
 * only), why, the catch, how sure, what to do, and Read more for the rest. The opening tells the whole change the same
 * way, and the closing what is left, so the reader's eye finds the same thing in the same place on every step. Pure.
 */
import type { BlindCheck, Level, Unit } from '#shared/review/assessment.ts'
import type { Note } from '#shared/review/notes.ts'
import { NO_SPEC_NOTICE, type ReviewNode, type StoryStep } from '#shared/review/types.ts'
import { questionsToDiscuss } from '#shared/review/verdict.ts'
import type { Tone } from '../../proofs/run/run-view.ts'
import { isLineCount } from '../graph/arrange.ts'
import { KIND, statusOf } from '../graph/kinds.tsx'
import { secondReader, unitMark } from '../reading/model.ts'
import { NO_TEST } from './node-tests.ts'
import type { CardContent } from './StepCard.tsx'
import { catchOf, changeCall, isBlindNote, modelsWords, plainSentences, proofShort, proofWords, reachWords, riskReasons, startupOnly, testsWords, tldrOf, trustCatch, watchWords } from './words.ts'

/** The parts of every card, in the one order they always come in. */
export const PARTS = ['eyebrow', 'claim', 'from', 'why', 'catch', 'sure', 'todo', 'more'] as const

/** The step's place, "Step 3 of 12", or a node's kind and state, with the part's level. */
export interface EyebrowPart {
  part: 'eyebrow'
  text: string
  level: Level | null
  critical: boolean
  /** For a mid part, what its level says is missing (`unitMark`). */
  mark: string | null
  /** The level the blind check's second reader would give it instead, where it disagreed. */
  second: Level | null
}
/** The bottom line: a claim in plain words, or for the opening the call. */
export interface ClaimPart {
  part: 'claim'
  text: string
}
/** Where changed code is run from, on one line under the bottom line. */
export interface FromPart {
  part: 'from'
}
/** Why: one short paragraph, at most two sentences. */
export interface WhyPart {
  part: 'why'
  text: string
}
/** The catch: what could make it wrong, in one line, the whole of it in its tooltip. */
export interface CatchPart {
  part: 'catch'
  text: string
  whole: string
  tone: 'bad' | 'warn' | 'info'
}
/** How sure: the proof and the tests on one line, the evidence in its tooltip. `list`: a press shows the tests. */
export interface SurePart {
  part: 'sure'
  text: string
  whole: string
  tone: 'ok' | 'bad' | 'quiet'
  list: boolean
}
/** What to do: the questions the review leaves the reader, or what is left before Submit. */
export interface TodoPart {
  part: 'todo'
  items: TodoItem[]
}
/** Read more: the rest, each part short. */
export interface MorePart {
  part: 'more'
  more: ReadMore
}
export type BriefPart = EyebrowPart | ClaimPart | FromPart | WhyPart | CatchPart | SurePart | TodoPart | MorePart

export interface TodoItem {
  text: string
  /** A question the review leaves the reader: Discuss hands it to the review's agent. */
  discuss?: true
  /** The key that does it, as Submit's S. */
  keys?: string
}

/** What "Read more" keeps: where it sits, why its level, who it reaches, what to watch and what it holds. */
export interface ReadMore {
  where: string | null
  /** Why it has its level: the heading and each reason, in plain words. */
  level: { title: string; reasons: string[] } | null
  /** What the blind check could not settle on it. */
  blind: string[]
  /** Who it reaches and how it is undone. */
  reaches: string | null
  watch: string[]
  /** What a part of several holds, one line each. */
  holds: { name: string; what: string }[]
  /** For what the change review has not told: what the graph knows of the nodes in focus. */
  facts: { key: string; text: string; tone?: 'bad' | 'quiet' }[]
}

/** The most of a list "Read more" shows: each part is short. */
const MOST = 3
const RANK: Record<Level, number> = { high: 0, mid: 1, safe: 2 }

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`
const stopless = (words: string) => words.trim().replace(/\.+$/, '')

type Parts = { [Name in BriefPart['part']]?: Extract<BriefPart, { part: Name }> | null }
/** The parts that have something to say, in the one order. */
const ordered = (parts: Parts): BriefPart[] => PARTS.flatMap((name) => parts[name] ?? [])

/** The eyebrow of a card with no part's level to show, as the opening's and the closing's. */
const placed = (text: string): EyebrowPart => ({
  part: 'eyebrow',
  text,
  level: null,
  critical: false,
  mark: null,
  second: null,
})

/** How a card's tests and models stand: a failure first to the eye, a pass only when every test passed. */
function toneOf(tests: readonly Pick<ReviewNode, 'status'>[], models: readonly { tone: Tone }[] = []): SurePart['tone'] {
  const failing = tests.some((test) => test.status === 'failed') || models.some((model) => model.tone === 'bad')
  if (failing) return 'bad'
  const allPass = tests.length > 0 && tests.every((test) => test.status === 'passed' || test.status === 'proves-change')
  return allPass && models.every((model) => model.tone === 'ok') ? 'ok' : 'quiet'
}

export interface StepBriefInput {
  content: CardContent
  /** The unit the step tells, or the node's, from the change review. */
  unit: Unit | undefined
  /** The change review's blind check, whose second reader can give the unit another level. Null when it did not run. */
  blind: BlindCheck | null
  /** What to say in place of a rating (`ratingGap`), or null when the change review has units. */
  gap: string | null
  /** The tests of what is in focus (`testsFor`). */
  tests: readonly Pick<ReviewNode, 'status'>[]
  /** What TLC said of the models in focus. */
  models: readonly { tone: Tone }[]
  /** The focus is changed code with a way in to tell (`trailOf`). */
  from: boolean
  /** What the graph knows of the nodes in focus, for Read more of what the change review has not told. */
  graph: { covers: Readonly<Record<string, string>>; nodeOf: ReadonlyMap<string, ReviewNode> }
  /** The code panel is open and tells the unit beside its code: the card keeps its eyebrow, bottom line, way in and how sure. */
  compact?: boolean
}

/** What a card tells: a step of the story, or a node looked at off it. */
function subjectOf(content: CardContent) {
  if (content.kind === 'step') {
    const { step, index, total } = content
    return {
      place: content.backTo != null ? 'Additional topic' : `Step ${index + 1} of ${total}`,
      title: step.title,
      text: step.text,
      level: step.level,
      focus: step.focus,
    }
  }
  const { node } = content
  return {
    place: `${KIND[node.kind].label} · ${statusOf(node).text}`,
    title: node.title,
    // A node's summary that only counts its lines says nothing a reader needs.
    text: isLineCount(node.summary) ? '' : node.summary,
    level: node.level,
    focus: [node.id],
  }
}

/**
 * The card of a step, or of a node looked at off the story: its place and level, its claim, where changed code is run
 * from, why in two sentences, the catch for a part that needs a look, how sure from the proof and the tests, the
 * questions it leaves with a Discuss each, and Read more.
 */
export function briefOf({ content, unit, blind, gap, tests, models, from, graph, compact = false }: StepBriefInput): BriefPart[] {
  const subject = subjectOf(content)
  const eyebrow: EyebrowPart = {
    ...placed(subject.place),
    level: unit?.level ?? subject.level ?? null,
    critical: unit?.critical ?? false,
    mark: unit ? unitMark(unit) : null,
    second: unit ? secondReader(blind, unit) : null,
  }
  const sure = sureOf(unit, gap, tests, models)
  if (compact) {
    return ordered({ eyebrow, claim: claimOf(subject.title), from: from ? { part: 'from' } : null, sure })
  }

  const why = tldrOf({ text: subject.text }, unit)
  const questions = unit ? unit.questions.filter((question) => !isBlindNote(question)) : []
  const more = unit ? unitMore(unit) : nodeMore(subject.focus, graph)
  return ordered({
    eyebrow,
    claim: claimOf(subject.title),
    from: from ? { part: 'from' } : null,
    why: why ? { part: 'why', text: why } : null,
    catch: unit ? stepCatch(unit) : null,
    sure,
    todo: questions.length > 0 ? { part: 'todo', items: questions.map((question) => ({ text: question.text, discuss: true })) } : null,
    more: more ? { part: 'more', more } : null,
  })
}

const claimOf = (text: string): ClaimPart | null => (text ? { part: 'claim', text } : null)

/** A part's catch on its own card: the first sentence of why it needs a look, every reason in its tooltip. None when safe. */
function stepCatch(unit: Unit): CatchPart | null {
  const text = catchOf(unit)
  if (!text) return null
  return { part: 'catch', text, whole: riskReasons(unit).join(' '), tone: unit.level === 'high' ? 'bad' : startupOnly(unit) ? 'info' : 'warn' }
}

/**
 * How sure, on one line (the user's example: "Proven by tests of this code alone · 3 tests, 1 fails"): how the unit is
 * proven, else that it is not rated, then how its tests went, else that none covers it, then what TLC said of a model.
 * The proof's own evidence is in its tooltip.
 */
function sureOf(unit: Unit | undefined, gap: string | null, tests: StepBriefInput['tests'], models: StepBriefInput['models']): SurePart {
  const proof = unit ? proofShort(unit.facts) : gap ? stopless(gap) : null
  const tested = testsWords(tests) ?? (unit ? null : stopless(NO_TEST))
  const evidence = [tested, modelsWords(models)].filter((words): words is string => words != null)
  const tone = toneOf(tests, models)
  const unverified = tone === 'ok' && (unit?.facts.proof.value === 'none' || unit?.facts.proof.value === 'unknown')
  const text = unverified
    ? [...evidence, 'This behavior is still unverified'].join(' · ')
    : [proof, ...evidence].filter((words): words is string => words != null).join(' · ')
  const whole = unit ? [proofWords(unit.facts), ...evidence.map((words) => `${words}.`)].join(' ') : `${text}.`
  return {
    part: 'sure',
    text,
    whole,
    tone: unverified ? 'quiet' : tone,
    list: tests.length > 0 || models.length > 0,
  }
}

/** What "Read more" keeps for a step the change review told. Its questions and its proof are on the card already. */
function unitMore(unit: Unit): ReadMore {
  const reasons = riskReasons(unit).slice(0, MOST)
  const levelTitle = unit.level === 'safe' ? 'Why it is safe' : `Why it is ${unit.level === 'high' ? 'high' : 'mid'} risk`
  const members = unit.members ?? []
  return {
    where: plainSentences(unit.where).join(' ') || null,
    level: reasons.length > 0 ? { title: levelTitle, reasons } : null,
    blind: unit.questions.filter(isBlindNote).map((note) => `Blind check: ${note.text}`),
    reaches: reachWords(unit.facts),
    watch: watchWords(unit).slice(0, MOST),
    holds: members.length > 1 ? members.slice(0, MOST + 2).map(({ name, what }) => ({ name, what })) : [],
    facts: [],
  }
}

/** What "Read more" keeps for a step or a node the change review has not told: what the graph knows of its nodes. */
function nodeMore(focus: readonly string[], graph: StepBriefInput['graph']): ReadMore | null {
  const nodes = focus.flatMap((id) => graph.nodeOf.get(id) ?? [])
  const covered = nodes.flatMap((node) => {
    const subject = node.kind === 'test' ? graph.covers[node.id] : undefined
    const title = subject ? graph.nodeOf.get(subject)?.title : undefined
    return title ? [title] : []
  })
  const io = nodes.find((node) => node.io && (node.io.in || node.io.out))?.io

  const facts: ReadMore['facts'] = []
  if (covered.length > 0) facts.push({ key: 'covers', text: `Covers ${covered.join(', ')}.` })
  if (io) facts.push({ key: 'io', text: `In: ${io.in || 'nothing'}. Out: ${io.out || 'nothing said'}.` })
  for (const node of nodes) if (node.warning) facts.push({ key: `${node.id}:warning`, text: node.warning, tone: 'bad' })
  for (const node of nodes) if (node.unwired) facts.push({ key: `${node.id}:alone`, text: `Not linked: ${node.unwired}`, tone: 'quiet' })
  if (facts.length === 0) return null

  return { where: null, level: null, blind: [], reaches: null, watch: [], holds: [], facts }
}

export interface OpeningInput {
  step: Pick<StoryStep, 'title' | 'text'>
  index: number
  total: number
  /** The change review's units: undefined until it has rated the change. */
  units: readonly Unit[] | undefined
  /** The review's notices: hobkin's own limits, of which only one that limits trust is said. */
  notices: readonly string[]
  /** Every test of the review. */
  tests: readonly Pick<ReviewNode, 'status'>[]
}

/**
 * Fallback opening on a graph card: what the risk assessment flagged, what the change
 * does in one sentence, the one catch that matters most, and how its tests went. No title again, no count of files and
 * lines, which the panel's header has, and none of the scanner's notices, which are hobkin's limits: a notice that
 * limits how far the review can be trusted is said as the catch, unless a part can break.
 */
export function openingBrief({ step, index, total, units, notices, tests }: OpeningInput): BriefPart[] {
  // The review's own words for a change with no spec are no "what it does".
  const does = plainSentences(step.text).find((sentence) => !sentence.startsWith(stopless(NO_SPEC_NOTICE)))
  const tested = testsWords(tests) ?? 'No tests in this change'
  return ordered({
    eyebrow: placed(`Step ${index + 1} of ${total}`),
    claim: { part: 'claim', text: units ? changeCall(units) : 'No change review yet' },
    why: does ? { part: 'why', text: tldrOf({ text: does }, null) } : null,
    catch: changeCatch(units ?? [], notices),
    sure: { part: 'sure', text: tested, whole: `${tested}.`, tone: toneOf(tests), list: false },
  })
}

/** The part that worries most: one that can break before one worth a look, a critical one first, then along the story. */
function mostWorrying(units: readonly Unit[]): Unit | undefined {
  const byWorry = (a: Unit, b: Unit) => RANK[a.level] - RANK[b.level] || Number(b.critical) - Number(a.critical) || a.story_order - b.story_order
  return units.filter((unit) => unit.level !== 'safe').sort(byWorry)[0]
}

/**
 * The one catch that matters most for the whole change: a part that can break, named by its claim; else a notice that
 * limits how far the review can be trusted, in plain words; else the part most worth a look. None for a safe change.
 */
function changeCatch(units: readonly Unit[], notices: readonly string[]): CatchPart | null {
  const worst = mostWorrying(units)
  const trust = trustCatch(notices)
  const named = (unit: Unit): CatchPart => ({
    part: 'catch',
    text: unit.title,
    whole: [`${stopless(unit.title)}.`, ...riskReasons(unit)].join(' '),
    tone: unit.level === 'high' ? 'bad' : 'warn',
  })
  if (worst?.level === 'high') return named(worst)
  if (trust) return { part: 'catch', text: trust, whole: trust, tone: 'warn' }
  return worst ? named(worst) : null
}

export interface ClosingInput {
  index: number
  total: number
  /** The reviewer's notes on this review, and hobkin's. */
  notes: readonly Note[]
  /** How many nodes that need the reviewer are not seen yet (`unseenNeeds`). */
  unseen: number
}

/** The closing: what is left before the review is submitted, each with the key that does it, and Submit. */
export function closingBrief({ index, total, notes, unseen }: ClosingInput): BriefPart[] {
  const questions = questionsToDiscuss(notes).length
  const comments = notes.filter((note) => note.intent === 'comment' && note.sent == null).length

  const left: TodoItem[] = []
  if (questions > 0) left.push({ text: `${counted(questions, 'question waits', 'questions wait')} to discuss`, keys: '⌘D' })
  if (comments > 0) left.push({ text: `${counted(comments, 'comment is', 'comments are')} not sent yet` })
  if (unseen > 0) left.push({ text: `${counted(unseen, 'part that needs you is', 'parts that need you are')} not seen yet`, keys: 'U' })
  return ordered({
    eyebrow: placed(`Step ${index + 1} of ${total}`),
    claim: { part: 'claim', text: left.length > 0 ? `${counted(left.length, 'thing is', 'things are')} left` : 'Ready to submit' },
    todo: { part: 'todo', items: [...left, { text: 'Review actions', keys: 'S' }] },
  })
}
