/**
 * What a step's card says about its unit, in plain words (the user, 2026-11-12: a card that only says "4 lines added" is
 * useless): how the change is proven, who it reaches, how it is undone, and what to watch once it ships. And the
 * BRIEF's own lines (2026-12-03): the call for the whole change, the catch, and the tests in a few words. Pure.
 */
import type { Unit } from '#shared/review/assessment.ts'
import type { Tone } from '../../proofs/run/run-view.ts'

type Facts = Unit['facts']

const PROOF: Record<Facts['proof']['value'], string> = {
  'lifecycle-observed': 'Proven end to end, and seen running',
  lifecycle: 'Proven end to end',
  isolated: 'Proven by tests of this code alone',
  mocked: 'Proven against stand-ins',
  // CI passed at this commit, with a test file in the change: what its tests reach is not shown, so this is no proof here.
  'ci-passed': 'Tests passed in CI, not run here',
  none: 'No test proves it',
  unknown: 'Not known what proves it',
  'not-applicable': 'No runtime proof assigned',
}
const EXPOSURE: Record<Facts['exposure']['value'], string> = {
  'nobody-yet': 'Nobody runs it yet',
  subset: 'Runs for some requests',
  everyone: 'Runs for everyone',
  'at-load': 'Runs as the app loads',
  'not-established': 'Not known who runs it',
}
const UNDO: Record<Facts['undo']['value'], string> = {
  flag: 'A flag turns it off',
  'flag-with-residue': 'A flag turns it off, and leaves some of it behind',
  rollback: 'Undone by a rollback',
  none: 'Nothing undoes it',
}
const SIGNAL: Record<'metric' | 'log' | 'trace' | 'error-report', string> = { metric: 'a metric', log: 'a log line', trace: 'a trace', 'error-report': 'an error report' }

/** A fact as a sentence: what it means, then the evidence for it. */
function said(words: string, evidence: string): string {
  const reason = evidence.trim().replace(/\.+$/, '')
  return reason ? `${words}: ${reason}.` : `${words}.`
}

export const proofWords = (facts: Facts): string => said(PROOF[facts.proof.value], facts.proof.evidence)
/** How it is proven, short, with no evidence: "Proven by tests of this code alone". */
export const proofShort = (facts: Facts): string => PROOF[facts.proof.value]
/** Who it reaches and how it is undone, short: "Runs for everyone. Undone by a rollback." */
export const reachWords = (facts: Facts): string => `${EXPOSURE[facts.exposure.value]}. ${UNDO[facts.undo.value]}.`

/** What to watch once it ships, for a unit that needs a look: each signal, each gap nothing watches, and the way back. */
export function watchWords(unit: Pick<Unit, 'level' | 'watch'>): string[] {
  if (unit.level === 'safe' || unit.watch === 'not assessed') return []
  const { signals, gaps, undo } = unit.watch
  return [
    ...signals.map((signal) => `Watch ${signal.name}, ${SIGNAL[signal.kind]} at ${signal.at}.`),
    ...gaps.map((gap) => `Not watched: ${gap.trim().replace(/\.+$/, '')}.`),
    ...(undo ? [`If it goes wrong: ${undo.trim().replace(/\.+$/, '')}.`] : []),
  ]
}

// ───────────────────────────── The step's TL;DR ─────────────────────────────

/**
 * Sentences the change review's engine writes for itself, never for a reader (the user, 2026-11-12: a card full of
 * "Effect: behaviour (from patterns)" and "Stop 1." is trash): what it matched by pattern, and the stop it is on with
 * where it was reached from.
 */
const ENGINE_SENTENCE = /^(?:Effect|Proof|Exposure|Undo): |^Stop \d+\.?$|^Reached from /i
/** A rule's number before its words: "Floor rule 3: no test..." reads "No test...". */
const RULE_PREFIX = /^Floor rule \d+:\s*/i
/** A sentence ends at a stop, outside brackets, before a space. */
const SENTENCE_END = /(?<=[.!?])\s+(?=[A-Z0-9"'`(])/

/** The sentences of some words a reader is meant to read: the engine's own left out, a rule's number taken off. */
export function plainSentences(text: string): string[] {
  return text
    .trim()
    .split(SENTENCE_END)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !ENGINE_SENTENCE.test(sentence))
    .map((sentence) => {
      // Only words that lost their rule's number start again with a capital: a sentence can start with a name in code.
      const plain = sentence.replace(RULE_PREFIX, '')
      return plain === sentence ? sentence : plain.charAt(0).toUpperCase() + plain.slice(1)
    })
}

/**
 * What a step says in place of a rating: that the change has none yet, or that it was rated and nothing that runs
 * changed (only comments or blank lines, say). Null once the review has units to tell.
 */
export function ratingGap(units: readonly unknown[] | null | undefined): string | null {
  if (units == null) return 'No change review yet.'
  return units.length === 0 ? 'Nothing that runs changed.' : null
}

/** The most a step's TL;DR says, and the most sentences it takes. */
export const TLDR = { characters: 220, sentences: 2 } as const
const LINE_COUNT = /^(?:(?:New|Removed) in this change\. )?(?:[\d,]+ lines? (?:added|removed)(?: and [\d,]+ lines? removed)?|No lines changed)\.$/

/**
 * A step told in one short paragraph (the user, 2026-11-12: "a TLDR of 1 paragraph, TOP"): the step's own words first,
 * which the host writes from the model's when it has them, else the first sentence of what its unit says changed. At
 * most two sentences and about 220 characters, the BRIEF's why (2026-12-03). Never a count of lines, never the
 * engine's own sentences.
 */
export function tldrOf(step: { text: string }, unit: { what: string } | null | undefined): string {
  const own = LINE_COUNT.test(step.text.trim()) ? [] : plainSentences(step.text)
  const sentences = own.length > 0 ? own : plainSentences(unit?.what ?? '').slice(0, 1)
  let said = ''
  for (const sentence of sentences.slice(0, TLDR.sentences)) {
    const next = said ? `${said} ${sentence}` : sentence
    if (next.length > TLDR.characters) break
    said = next
  }
  if (said || sentences.length === 0) return said
  // One sentence longer than all of it: cut at a word, and say it goes on.
  const cut = sentences[0]!.slice(0, TLDR.characters - 1)
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), TLDR.characters / 2)).trimEnd()}…`
}

/** A note the blind check left on a unit, as a question it could not settle: told apart from the reviewer's own questions. */
export function isBlindNote(question: { text: string; why?: string }): boolean {
  return /^The blind check\b/.test(question.text) || /^The blind check\b/.test(question.why ?? '')
}

// ───────────────────────────── The BRIEF's lines (086-review-rework) ─────────────────────────────

const counted = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

/** Older reports store the wording of the entire risk rule. Show only the branch
 * supported by the facts. A passing mutation check is not itself a warning. */
type Risk = Pick<Unit, 'level' | 'why_level' | 'facts' | 'members'>
const STARTUP = 'It takes effect at load, or adds to the schema.'
const DIRECT_ONLY = 'Tests that call it directly fail without the change. No test goes through a request to it.'

export function riskReasons(unit: Risk): string[] {
  const { effect, proof } = unit.facts
  const reasons = unit.why_level.map((reason) => {
    const plain = plainSentences(reason).join(' ')
    if (plain === STARTUP && effect.value === 'load') return 'This change takes effect when the app loads.'
    if (plain === DIRECT_ONLY && proof.value === 'isolated') {
      // The proof may be for only one method of a grouped change. Do not apply
      // that gap to every method (or use the neighboring example's name).
      const method = proof.evidence.match(/ fails when [\w:]+#(\w+[?!]?) is put back to base\b/)?.[1]
      return method && unit.members?.some(member => member.name === method)
        ? `No request test reached \`${method}\`. Only a direct test caught the difference.`
        : 'Direct tests caught the difference, but request coverage is unverified.'
    }
    return plain
  })
  return [...new Set(reasons.filter(Boolean))]
}

export function startupOnly(unit: Risk): boolean {
  return unit.level === 'mid' && unit.facts.effect.value === 'load' && unit.why_level.length === 1 &&
    plainSentences(unit.why_level[0]!).join(' ') === STARTUP
}

export function catchOf(unit: Risk): string | null {
  return unit.level === 'safe' ? null : plainSentences(riskReasons(unit)[0] ?? '')[0] ?? null
}

/** A risk count is not a merge recommendation. */
export function changeCall(units: readonly Pick<Unit, 'level'>[]): string {
  const high = units.filter((unit) => unit.level === 'high').length
  return high === 0 ? 'No high-risk parts flagged' : `${counted(high, 'part needs', 'parts need')} you`
}

/**
 * The review's notices that limit how far it can be trusted, each said as a catch in plain words, the one that limits it
 * most first. Every other notice is hobkin's own limit and stays in the panel's notes (the user, 2026-12-03).
 */
const TRUST_LIMITS: readonly (readonly [RegExp, (found: RegExpMatchArray) => string])[] = [
  [/Callers and callees are not shown:/, () => 'Callers are not shown: the scan did not run.'],
  [/([\d,]+) files? (?:is|are) summarized without/, (found) => `Parts may be missing: ${found[1]} ${found[1] === '1' ? 'file is' : 'files are'} only summarized.`],
  [/The call-graph scan stopped early/, () => 'Callers may be missing: the scan stopped early.'],
  [/are not shown: the scans used the time they had/, () => 'Callers further out may be missing: the scan ran out of time.'],
  [/the scan could not list every caller|the scan listed only/i, () => 'Callers may be missing: the scan could not list them all.'],
]

/** The one notice of a review that changes how far it can be trusted, as one catch line. Null when none does. */
export function trustCatch(notices: readonly string[]): string | null {
  for (const [pattern, words] of TRUST_LIMITS) {
    const found = notices.map((notice) => notice.match(pattern)).find((match) => match != null)
    if (found) return words(found)
  }
  return null
}

/** Only executable cases count. Missing receipts do not tell us whether a test ran. */
export function testsWords(nodes: readonly { status?: string; ranIn?: unknown; runnerError?: boolean }[]): string | null {
  const tests = nodes.filter((test) => test.status != null)
  if (tests.length === 0) return null
  const passed = tests.filter((test) => test.status === 'passed' || test.status === 'proves-change').length
  const failed = tests.filter((test) => test.status === 'failed').length
  const errors = tests.filter((test) => test.status === 'not-run' && test.runnerError).length
  const unknown = tests.length - passed - failed - errors
  // A test that did not run here but ran in CI says so (spec 087): how it went is CI's word, not a run here.
  const inCi = tests.filter((test) => test.ranIn != null).length
  const where = inCi ? `${inCi} in CI` : null
  if (tests.length === 1) return `1 test ${passed ? 'passes' : failed ? 'fails' : errors ? 'in a suite with errors' : 'without a result'}${inCi ? ' in CI' : ''}`
  if (passed === tests.length) return [`${tests.length} tests pass`, where].filter(Boolean).join(', ')
  return [`${tests.length} tests`, failed ? counted(failed, 'fails', 'fail') : null, errors ? `${errors} in suites with errors` : null, unknown ? `${unknown} without a result` : null, where].filter(Boolean).join(', ')
}

/** What TLC said of the models in focus, by the worst of them: "1 model fails", "2 models hold". Null with none. */
export function modelsWords(models: readonly { tone: Tone }[]): string | null {
  if (models.length === 0) return null
  const of = (...tones: Tone[]) => models.filter((model) => tones.includes(model.tone)).length
  if (of('bad')) return counted(of('bad'), 'model fails', 'models fail')
  if (of('live')) return `${counted(of('live'), 'model', 'models')} checking`
  if (of('warn')) return counted(of('warn'), 'model incomplete', 'models incomplete')
  if (of('quiet')) return `${counted(of('quiet'), 'model', 'models')} not checked`
  return counted(models.length, 'model holds', 'models hold')
}
