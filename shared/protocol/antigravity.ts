/**
 * Antigravity CLI (`agy`) on this Mac, and how hobkin's other agents use it (`092-antigravity-cli`).
 * The main chat always runs on Pi. Work runs, delegated jobs, routines and durable hobkins may run
 * through `agy acp` (Agent Client Protocol v1 over stdio JSON-RPC) instead.
 */

/** Where to get Antigravity CLI when this Mac has none. */
export const ANTIGRAVITY_INSTALL_URL = 'https://antigravity.google/docs/install'

/** Thinking levels Antigravity CLI accepts (weakest first). */
export const ANTIGRAVITY_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type AntigravityLevel = (typeof ANTIGRAVITY_LEVELS)[number]

/** A model exposed by the user's Antigravity account, with the thinking levels that model supports. */
export interface AntigravityModelOption {
  id: string
  name: string
  /** Whole-agent picker levels; empty when the model manages effort internally. Older catalogs may suggest levels. */
  efforts: readonly AntigravityLevel[]
  /** Exact variants observed for a confirmed base model. Native Teams slots cannot use suggested levels. */
  explicitEfforts?: readonly AntigravityLevel[]
}

/** One rolling quota window returned by `agy usage --json`. */
export interface AntigravityQuotaBucket {
  id: string
  name: string
  window: string
  remainingFraction: number
  resetTime: string | null
}

/** One model group returned by `agy usage --json`. */
export interface AntigravityQuotaGroup {
  name: string
  description: string
  buckets: AntigravityQuotaBucket[]
}

/** What the host found when it last looked for the `agy` CLI. */
export interface AntigravityStatus {
  installed: boolean
  /** Such as "1.5.25", from `agy --version`. */
  version: string | null
  /** Signed in, inferred from ACP session/new or `agy usage --json`. Null when unknown. */
  signedIn: boolean | null
  /** Account tier/plan from ACP `_meta.antigravity.tier.name`, such as "Google AI Ultra". */
  plan: string | null
  /** Live account models discovered via `agy acp` `session/new` (base slugs, e.g. `gemini-4-neon`). */
  models: AntigravityModelOption[]
  /** Rolling quota windows from `agy usage --json`. */
  quota: AntigravityQuotaGroup[]
}

export const ANTIGRAVITY_AGENT_KINDS = ['work', 'sessions', 'routines'] as const
export type AntigravityAgentKind = (typeof ANTIGRAVITY_AGENT_KINDS)[number]

/** `tier` follows the thinking level the agent's tier gives it. The rest are Antigravity's effort levels. */
export const ANTIGRAVITY_EFFORTS = ['tier', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type AntigravityEffort = (typeof ANTIGRAVITY_EFFORTS)[number]

/**
 * What an agent may do without asking.
 * - `auto`: Antigravity's auto mode (workspace edits & safe sandboxed commands proceed; risky actions ask).
 * - `ask`: ACP `default` mode (prompts before edits and commands).
 * - `edits`: ACP `accept-edits` mode (workspace edits proceed; commands ask).
 * - `all`: `--dangerously-skip-permissions` (nothing asks, matching Pi agents).
 */
export const ANTIGRAVITY_PERMISSIONS = ['auto', 'ask', 'edits', 'all'] as const
export type AntigravityPermission = (typeof ANTIGRAVITY_PERMISSIONS)[number]

/** The ACP mode ID each permission choice selects (for `all`, the harness also passes `--dangerously-skip-permissions`). */
export const ANTIGRAVITY_ACP_MODE: Record<AntigravityPermission, string> = {
  auto: 'auto',
  ask: 'default',
  edits: 'accept-edits',
  all: 'auto',
}

/** Pattern for Antigravity model identifiers (`default` or a lowercase model slug). */
export const ANTIGRAVITY_MODEL_PATTERN = /^(?:default|[a-z0-9][a-z0-9._-]{0,127})$/

export interface AntigravitySettings {
  /** hobkin's other agents run on Antigravity CLI instead of Pi. */
  enabled: boolean
  /** Which of them: Work runs, delegated jobs (`hobkin session`), and routines. */
  kinds: Record<AntigravityAgentKind, boolean>
  /** `default` leaves the model at the account default; otherwise a model slug such as `gemini-4-neon`. */
  model: string
  effort: AntigravityEffort
  permissions: AntigravityPermission
  /** Pass `--sandbox` to `agy acp` for OS-level terminal containment. */
  sandbox: boolean
}

export const ANTIGRAVITY_DEFAULTS: AntigravitySettings = {
  enabled: false,
  kinds: { work: true, sessions: true, routines: true },
  model: 'default',
  effort: 'tier',
  permissions: 'auto',
  sandbox: false,
}

/** What `antigravity.read` and `antigravity.apply` answer with. */
export interface AntigravityState {
  status: AntigravityStatus
  settings: AntigravitySettings
}

/** A change to Antigravity settings. Whatever is left out stays as it is. */
export interface AntigravityChange {
  enabled?: boolean
  kinds?: Partial<Record<AntigravityAgentKind, boolean>>
  model?: string
  effort?: AntigravityEffort
  permissions?: AntigravityPermission
  sandbox?: boolean
}

const oneOf = <T extends string>(choices: readonly T[], value: unknown, fallback: T): T =>
  choices.includes(value as T) ? (value as T) : fallback
const flag = (value: unknown, fallback: boolean): boolean => (typeof value === 'boolean' ? value : fallback)
const validModel = (value: unknown): string =>
  typeof value === 'string' && ANTIGRAVITY_MODEL_PATTERN.test(value) ? value : ANTIGRAVITY_DEFAULTS.model

/** Settings read from a file or a message, with anything missing or unknown back at its default. */
export function antigravitySettings(value: unknown): AntigravitySettings {
  const given = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
  const kinds = given.kinds && typeof given.kinds === 'object' ? (given.kinds as Record<string, unknown>) : {}
  return {
    enabled: given.enabled === true,
    kinds: Object.fromEntries(
      ANTIGRAVITY_AGENT_KINDS.map((kind) => [kind, flag(kinds[kind], ANTIGRAVITY_DEFAULTS.kinds[kind])]),
    ) as Record<AntigravityAgentKind, boolean>,
    model: validModel(given.model),
    effort: oneOf(ANTIGRAVITY_EFFORTS, given.effort, ANTIGRAVITY_DEFAULTS.effort),
    permissions: oneOf(ANTIGRAVITY_PERMISSIONS, given.permissions, ANTIGRAVITY_DEFAULTS.permissions),
    sandbox: flag(given.sandbox, ANTIGRAVITY_DEFAULTS.sandbox),
  }
}

/** The settings after a change. */
export function changeAntigravity(settings: AntigravitySettings, change: AntigravityChange): AntigravitySettings {
  return antigravitySettings({ ...settings, ...change, kinds: { ...settings.kinds, ...change.kinds } })
}
