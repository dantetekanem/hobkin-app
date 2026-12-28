import { Type, type Static } from 'typebox'

export const DEBATE_POSTURES = ['collaborative', 'strong-opinions', 'adversarial'] as const
export type DebatePosture = (typeof DEBATE_POSTURES)[number]
export type DebatePresetId = DebatePosture | 'custom'

export const COUNTER_PROPOSAL_POLICIES = ['off', 'on-rejection', 'open'] as const
export type CounterProposalPolicy = (typeof COUNTER_PROPOSAL_POLICIES)[number]

export const RUBBER_STAMP_CHECKS = ['off', 'when-unanimous', 'always'] as const
export type RubberStampCheck = (typeof RUBBER_STAMP_CHECKS)[number]

export const FACILITATOR_ACTIVISMS = ['light', 'active', 'strict'] as const
export type FacilitatorActivism = (typeof FACILITATOR_ACTIVISMS)[number]

export const VOTING_THRESHOLDS = ['majority', 'supermajority', 'unanimous'] as const
export type VotingThreshold = (typeof VOTING_THRESHOLDS)[number]

export const DEBATE_STANCES = ['support', 'challenge', 'object', 'concede'] as const
export type DebateStance = (typeof DEBATE_STANCES)[number]

export const MIN_DISCUSSION_ROUNDS = 0
export const MAX_DISCUSSION_ROUNDS = 4
export const MIN_REVISIONS = 1
export const MAX_REVISIONS = 3
export const MAX_STEERING_NOTE_CHARS = 1000

export interface DebateConfig {
  /** Shapes how firmly agents push back, hold their ground, and concede on stronger evidence. */
  posture: DebatePosture
  /** Maximum Facilitator-moderated peer-to-peer / rebuttal floor rounds per topic (0–4). */
  discussionRounds: number
  /** Maximum wording revisions per proposal chain on a topic (1–3). */
  maxRevisions: number
  /** Whether a challenger can propose a competing motion: off, after rejection, or during debate. */
  counterProposals: CounterProposalPolicy
  /** Whether the Facilitator forces a pressure-test turn if pass 1 gets zero pushback. */
  rubberStampCheck: RubberStampCheck
  /** How actively the Facilitator inspects prose tension and pairs clashing agents. */
  facilitatorActivism: FacilitatorActivism
  /** Votes required to approve a proposal: >50%, >=2/3, or 100% of all seats. */
  votingThreshold: VotingThreshold
  /** Optional standing steering note carried into every conference turn. */
  steeringNote: string
}

export type DebateConfigPatch = Partial<DebateConfig>

export const DEBATE_PRESETS: Readonly<Record<DebatePosture, Readonly<DebateConfig>>> = {
  collaborative: {
    posture: 'collaborative',
    discussionRounds: 1,
    maxRevisions: 1,
    counterProposals: 'off',
    rubberStampCheck: 'off',
    facilitatorActivism: 'light',
    votingThreshold: 'supermajority',
    steeringNote: '',
  },
  'strong-opinions': {
    posture: 'strong-opinions',
    discussionRounds: 2,
    maxRevisions: 2,
    counterProposals: 'on-rejection',
    rubberStampCheck: 'when-unanimous',
    facilitatorActivism: 'active',
    votingThreshold: 'supermajority',
    steeringNote: '',
  },
  adversarial: {
    posture: 'adversarial',
    discussionRounds: 3,
    maxRevisions: 2,
    counterProposals: 'open',
    rubberStampCheck: 'always',
    facilitatorActivism: 'strict',
    votingThreshold: 'majority',
    steeringNote: '',
  },
}

export const DEFAULT_DEBATE_CONFIG: Readonly<DebateConfig> = DEBATE_PRESETS['strong-opinions']

const literalUnion = <T extends readonly string[]>(values: T) =>
  Type.Union(values.map(value => Type.Literal(value)) as [ReturnType<typeof Type.Literal<T[number]>>, ...ReturnType<typeof Type.Literal<T[number]>>[]])

export const debatePostureSchema = literalUnion(DEBATE_POSTURES)
export const counterProposalSchema = literalUnion(COUNTER_PROPOSAL_POLICIES)
export const rubberStampSchema = literalUnion(RUBBER_STAMP_CHECKS)
export const facilitatorActivismSchema = literalUnion(FACILITATOR_ACTIVISMS)
export const votingThresholdSchema = literalUnion(VOTING_THRESHOLDS)
export const debateStanceSchema = literalUnion(DEBATE_STANCES)

export const debateConfigPatchSchema = Type.Object({
  posture: Type.Optional(debatePostureSchema),
  discussionRounds: Type.Optional(Type.Integer({ minimum: MIN_DISCUSSION_ROUNDS, maximum: MAX_DISCUSSION_ROUNDS })),
  maxRevisions: Type.Optional(Type.Integer({ minimum: MIN_REVISIONS, maximum: MAX_REVISIONS })),
  counterProposals: Type.Optional(counterProposalSchema),
  rubberStampCheck: Type.Optional(rubberStampSchema),
  facilitatorActivism: Type.Optional(facilitatorActivismSchema),
  votingThreshold: Type.Optional(votingThresholdSchema),
  steeringNote: Type.Optional(Type.String({ maxLength: MAX_STEERING_NOTE_CHARS })),
}, { additionalProperties: false })

export const updateSettingsArgsSchema = Type.Object({
  preset: Type.Optional(debatePostureSchema),
  debate: Type.Optional(debateConfigPatchSchema),
  reset: Type.Optional(Type.Literal(true)),
}, { additionalProperties: false })

export type UpdateSettingsArgs = Static<typeof updateSettingsArgsSchema>

const isOneOf = <T extends readonly string[]>(list: T, value: unknown): value is T[number] =>
  typeof value === 'string' && list.includes(value)

export function presetConfig(preset: DebatePosture, steeringNote = ''): DebateConfig {
  return { ...DEBATE_PRESETS[preset], steeringNote: steeringNote.trim().slice(0, MAX_STEERING_NOTE_CHARS) }
}

/** Matches structural fields against the three named presets; a standing steering note keeps the preset identity. */
export function detectPreset(config: DebateConfig): DebatePresetId {
  for (const posture of DEBATE_POSTURES) {
    const preset = DEBATE_PRESETS[posture]
    if (
      config.posture === preset.posture &&
      config.discussionRounds === preset.discussionRounds &&
      config.maxRevisions === preset.maxRevisions &&
      config.counterProposals === preset.counterProposals &&
      config.rubberStampCheck === preset.rubberStampCheck &&
      config.facilitatorActivism === preset.facilitatorActivism &&
      config.votingThreshold === preset.votingThreshold
    ) {
      return posture
    }
  }
  return 'custom'
}

/** Lenient normalizer for persisted JSON or older rooms that predate debate configuration. */
export function normalizeDebateConfig(raw: unknown, fallback: Readonly<DebateConfig> = DEFAULT_DEBATE_CONFIG): DebateConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...fallback }
  const data = raw as Record<string, unknown>
  const posture = isOneOf(DEBATE_POSTURES, data.posture) ? data.posture : fallback.posture
  const discussionRounds = typeof data.discussionRounds === 'number' && Number.isInteger(data.discussionRounds)
    && data.discussionRounds >= MIN_DISCUSSION_ROUNDS && data.discussionRounds <= MAX_DISCUSSION_ROUNDS
    ? data.discussionRounds : fallback.discussionRounds
  const maxRevisions = typeof data.maxRevisions === 'number' && Number.isInteger(data.maxRevisions)
    && data.maxRevisions >= MIN_REVISIONS && data.maxRevisions <= MAX_REVISIONS
    ? data.maxRevisions : fallback.maxRevisions
  const counterProposals = isOneOf(COUNTER_PROPOSAL_POLICIES, data.counterProposals) ? data.counterProposals : fallback.counterProposals
  const rubberStampCheck = isOneOf(RUBBER_STAMP_CHECKS, data.rubberStampCheck) ? data.rubberStampCheck : fallback.rubberStampCheck
  const facilitatorActivism = isOneOf(FACILITATOR_ACTIVISMS, data.facilitatorActivism) ? data.facilitatorActivism : fallback.facilitatorActivism
  const votingThreshold = isOneOf(VOTING_THRESHOLDS, data.votingThreshold) ? data.votingThreshold : fallback.votingThreshold
  const steeringNote = typeof data.steeringNote === 'string'
    ? data.steeringNote.trim().slice(0, MAX_STEERING_NOTE_CHARS)
    : fallback.steeringNote
  return { posture, discussionRounds, maxRevisions, counterProposals, rubberStampCheck, facilitatorActivism, votingThreshold, steeringNote }
}

/** Strict merger for validated API input. Rejects out-of-range or unknown values instead of silently coercing them. */
export function mergeDebateConfig(base: Readonly<DebateConfig>, patch?: DebateConfigPatch): DebateConfig {
  if (!patch) return { ...base }
  const next: DebateConfig = { ...base }
  if (patch.posture !== undefined) {
    if (!isOneOf(DEBATE_POSTURES, patch.posture)) throw Error('Invalid debate posture.')
    next.posture = patch.posture
  }
  if (patch.discussionRounds !== undefined) {
    if (!Number.isInteger(patch.discussionRounds) || patch.discussionRounds < MIN_DISCUSSION_ROUNDS || patch.discussionRounds > MAX_DISCUSSION_ROUNDS) {
      throw Error(`Discussion rounds must be between ${MIN_DISCUSSION_ROUNDS} and ${MAX_DISCUSSION_ROUNDS}.`)
    }
    next.discussionRounds = patch.discussionRounds
  }
  if (patch.maxRevisions !== undefined) {
    if (!Number.isInteger(patch.maxRevisions) || patch.maxRevisions < MIN_REVISIONS || patch.maxRevisions > MAX_REVISIONS) {
      throw Error(`Author revisions must be between ${MIN_REVISIONS} and ${MAX_REVISIONS}.`)
    }
    next.maxRevisions = patch.maxRevisions
  }
  if (patch.counterProposals !== undefined) {
    if (!isOneOf(COUNTER_PROPOSAL_POLICIES, patch.counterProposals)) throw Error('Invalid counter-proposal policy.')
    next.counterProposals = patch.counterProposals
  }
  if (patch.rubberStampCheck !== undefined) {
    if (!isOneOf(RUBBER_STAMP_CHECKS, patch.rubberStampCheck)) throw Error('Invalid anti-rubber-stamp setting.')
    next.rubberStampCheck = patch.rubberStampCheck
  }
  if (patch.facilitatorActivism !== undefined) {
    if (!isOneOf(FACILITATOR_ACTIVISMS, patch.facilitatorActivism)) throw Error('Invalid Facilitator activism setting.')
    next.facilitatorActivism = patch.facilitatorActivism
  }
  if (patch.votingThreshold !== undefined) {
    if (!isOneOf(VOTING_THRESHOLDS, patch.votingThreshold)) throw Error('Invalid voting threshold.')
    next.votingThreshold = patch.votingThreshold
  }
  if (patch.steeringNote !== undefined) {
    if (typeof patch.steeringNote !== 'string' || patch.steeringNote.length > MAX_STEERING_NOTE_CHARS) {
      throw Error(`Steering note must be at most ${MAX_STEERING_NOTE_CHARS} characters.`)
    }
    next.steeringNote = patch.steeringNote.trim()
  }
  return next
}

/** Whether `yes` ballots out of `total` seats pass under the chosen voting rule. */
export function passesVote(yes: number, total: number, threshold: VotingThreshold = 'supermajority'): boolean {
  if (total <= 0) return false
  switch (threshold) {
    case 'majority': return yes * 2 > total
    case 'supermajority': return yes * 3 >= total * 2
    case 'unanimous': return yes === total
  }
}

export function votingRuleText(threshold: VotingThreshold): string {
  switch (threshold) {
    case 'majority': return 'a simple majority (more than half of all seats)'
    case 'supermajority': return 'two thirds of all seats'
    case 'unanimous': return 'every seat (unanimous approval)'
  }
}

export function votingRuleBadge(threshold: VotingThreshold): string {
  switch (threshold) {
    case 'majority': return 'Majority vote'
    case 'supermajority': return '2/3 vote'
    case 'unanimous': return 'Unanimous vote'
  }
}

export const DEBATE_PRESET_OPTIONS: readonly { value: DebatePosture; label: string; summary: string }[] = [
  {
    value: 'collaborative',
    label: 'Collaborative',
    summary: 'Lighter pushback and faster convergence when the direction is mostly clear.',
  },
  {
    value: 'strong-opinions',
    label: 'Strong opinions',
    summary: 'Strong opinions, loosely held — push back across lanes, defend before folding, concede on stronger evidence, disagree and commit.',
  },
  {
    value: 'adversarial',
    label: 'Adversarial',
    summary: 'Red-team every topic with mandatory challenge passes, competing alternatives on the floor, and a strict Facilitator.',
  },
]

export const POSTURE_OPTIONS: readonly { value: DebatePosture; label: string }[] = [
  { value: 'collaborative', label: 'Collaborative' },
  { value: 'strong-opinions', label: 'Strong opinions' },
  { value: 'adversarial', label: 'Adversarial' },
]

export const COUNTER_PROPOSAL_OPTIONS: readonly { value: CounterProposalPolicy; label: string; summary: string }[] = [
  { value: 'off', label: 'Off', summary: 'Only the topic owner proposes; rejection ends the topic.' },
  { value: 'on-rejection', label: 'On rejection', summary: 'If a motion is voted down, the strongest dissenter proposes an alternative.' },
  { value: 'open', label: 'Open', summary: 'Challengers can pitch a concrete alternative during debate and move it if the motion fails.' },
]

export const RUBBER_STAMP_OPTIONS: readonly { value: RubberStampCheck; label: string; summary: string }[] = [
  { value: 'off', label: 'Off', summary: 'Vote immediately when no one challenges.' },
  { value: 'when-unanimous', label: 'When unanimous', summary: 'Facilitator checks polite caveats and can pressure-test an unchallenged pass 1.' },
  { value: 'always', label: 'Always', summary: 'Force one devil’s-advocate pressure test whenever pass 1 draws no objection.' },
]

export const ACTIVISM_OPTIONS: readonly { value: FacilitatorActivism; label: string; summary: string }[] = [
  { value: 'light', label: 'Light', summary: 'Steps in only on explicit challenges or objections.' },
  { value: 'active', label: 'Active', summary: 'Spots prose tension and pairs clashing colleagues on the floor.' },
  { value: 'strict', label: 'Strict', summary: 'Also challenges diluted compromises and unexamined consensus.' },
]

export const VOTING_THRESHOLD_OPTIONS: readonly { value: VotingThreshold; label: string; summary: string }[] = [
  { value: 'majority', label: 'Majority', summary: 'More than half of all seats (>50%).' },
  { value: 'supermajority', label: '2/3 supermajority', summary: 'At least two thirds of all seats.' },
  { value: 'unanimous', label: 'Unanimous', summary: 'Every seat must vote yes.' },
]

export const STANCE_LABELS: Readonly<Record<DebateStance, string>> = {
  support: 'Support',
  challenge: 'Challenge',
  object: 'Objection',
  concede: 'Conceded',
}

export function postureLabel(posture: DebatePosture): string {
  return POSTURE_OPTIONS.find(option => option.value === posture)?.label ?? posture
}
