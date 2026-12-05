import {
  ANTIGRAVITY_AGENT_KINDS,
  ANTIGRAVITY_INSTALL_URL,
  type AntigravityAgentKind,
  type AntigravityQuotaGroup,
  type AntigravitySettings,
  type AntigravityState,
} from '#shared/protocol/antigravity.ts'
import { CLAUDE_AGENT_KINDS, CLAUDE_CODE_INSTALL_URL, type ClaudeAgentKind, type ClaudeCodeSettings, type ClaudeCodeState } from '#shared/protocol/claude-code.ts'
import type { ProviderAccess } from '#shared/protocol/models.ts'
import { antigravityTiersOf } from '#shared/tiers/antigravity.ts'
import { claudeTiersOf } from '#shared/tiers/claude-code.ts'
import { TIER_IDS, TIER_INFO } from '#shared/tiers/tiers.ts'

/** One line of the Subscriptions tile. */
export interface SubscriptionRow {
  id: string
  name: string
  /** How Pi or this Mac reaches it. */
  how: string
  /** A second line, such as whether agents use it. */
  note?: string
  /** Offer the install link. */
  install?: true
  /** URL opened when the user clicks the install button. */
  installUrl?: string
  /** Label for the install button. */
  installLabel?: string
}

const CONNECTED_BY = {
  key: 'API key',
  environment: 'Key from the environment',
  cloud: 'Cloud credentials',
  launcher: 'Through the launcher',
} as const

/** How Pi reaches a connected provider. Falls back on the routes it offers when Pi cannot tell. */
function howConnected(provider: ProviderAccess): string {
  const by = provider.connectedBy ?? (provider.signIn ? 'sign-in' : provider.apiKey ? 'key' : provider.cloud ? 'cloud' : null)
  if (by === 'sign-in') return provider.signIn?.subscription ? 'Subscription' : 'Signed in'
  return by ? CONNECTED_BY[by] : 'Connected'
}

const capitalized = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)

const NOT_SIGNED_IN = 'Not signed in: run claude once in a terminal to sign in'
const ANTIGRAVITY_NOT_SIGNED_IN = 'Not signed in: run agy acp --login in a terminal to sign in'

/** The kinds of agent the tile's switches send to Claude Code at every tier. */
const kindsOn = (settings: ClaudeCodeSettings) => (settings.enabled ? CLAUDE_AGENT_KINDS.filter((kind) => settings.kinds[kind]) : [])

/** The tiers that run on Claude Code by themselves, as the host reported them. */
const tiersOn = (settings: ClaudeCodeSettings) => {
  const tiers = claudeTiersOf(settings) ?? {}
  return TIER_IDS.filter((tier) => tiers[tier])
}

/** The kinds of agent the Antigravity tile sends to Antigravity at every tier. */
const antigravityKindsOn = (settings: AntigravitySettings) =>
  settings.enabled ? ANTIGRAVITY_AGENT_KINDS.filter((kind) => settings.kinds[kind]) : []

/** The tiers that run on Antigravity by themselves. */
const antigravityTiersOn = (settings: AntigravitySettings) => {
  const tiers = antigravityTiersOf(settings) ?? {}
  return TIER_IDS.filter((tier) => tiers[tier])
}

function lowestQuotaPercent(quota: readonly AntigravityQuotaGroup[] | undefined): number | null {
  if (!quota?.length) return null
  let min: number | null = null
  for (const group of quota) {
    for (const bucket of group.buckets) {
      const pct = Math.max(0, Math.min(100, Math.round(bucket.remainingFraction * 100)))
      if (min === null || pct < min) min = pct
    }
  }
  return min
}

function claudeRow(state: ClaudeCodeState): SubscriptionRow {
  const { status, settings } = state
  const row = { id: 'claude-code', name: 'Claude Code' }
  if (!status.installed) return { ...row, how: 'Not installed', install: true, installUrl: CLAUDE_CODE_INSTALL_URL, installLabel: 'Get Claude Code' }
  const version = status.version ? `Claude Code ${status.version}` : 'Claude Code'
  if (status.signedIn === false) return { ...row, how: version, note: NOT_SIGNED_IN }
  // A key in the environment wins over a claude.ai sign-in, and then agents bill the API.
  const via = status.authMethod === 'api_key' ? 'API key' : status.plan ? capitalized(status.plan) : null
  return {
    ...row,
    how: via ? `${version}, ${via}` : version,
    note: kindsOn(settings).length > 0 || tiersOn(settings).length > 0 ? 'Used by agents' : 'Available',
  }
}

function antigravityRow(state: AntigravityState): SubscriptionRow {
  const { status, settings } = state
  const row = { id: 'antigravity', name: 'Antigravity' }
  if (!status.installed) return { ...row, how: 'Not installed', install: true, installUrl: ANTIGRAVITY_INSTALL_URL, installLabel: 'Get Antigravity' }
  const version = status.version ? `Antigravity ${status.version}` : 'Antigravity'
  if (status.signedIn === false) return { ...row, how: version, note: ANTIGRAVITY_NOT_SIGNED_IN }
  const used = antigravityKindsOn(settings).length > 0 || antigravityTiersOn(settings).length > 0
  const pct = lowestQuotaPercent(status.quota)
  const base = used ? 'Used by agents' : 'Available'
  return {
    ...row,
    how: status.plan ? `${version}, ${status.plan}` : version,
    note: pct !== null ? `${base} · ${pct}% quota` : base,
  }
}

/** The providers Pi can reach, then Claude Code and Antigravity once the host has said what it found. */
export function subscriptionRows(
  providers: readonly ProviderAccess[],
  claude: ClaudeCodeState | null,
  antigravity: AntigravityState | null = null,
): SubscriptionRow[] {
  const rows: SubscriptionRow[] = providers
    .filter((provider) => provider.connected)
    .map((provider) => ({ id: provider.id, name: provider.name, how: howConnected(provider) }))
  if (claude) rows.push(claudeRow(claude))
  if (antigravity) rows.push(antigravityRow(antigravity))
  return rows
}

/** What the tile's heading says: how many ways in, counting only what works. */
export function subscriptionsValue(rows: readonly SubscriptionRow[]): string {
  const count = rows.filter((row) => !row.install && row.note !== NOT_SIGNED_IN && row.note !== ANTIGRAVITY_NOT_SIGNED_IN).length
  return count === 0 ? 'Nothing connected' : `${count} connected`
}

const KIND_WORDS: Record<ClaudeAgentKind & AntigravityAgentKind, string> = { work: 'Work', sessions: 'delegated jobs', routines: 'routines' }

const listed = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0]!)

/** What the Claude Code tile's heading says: which agents run on Claude Code, or with no kind switched on, which tiers. */
export function claudeCodeValue(settings: ClaudeCodeSettings): string {
  const kinds = kindsOn(settings).map((kind) => KIND_WORDS[kind])
  if (kinds.length > 0) return `${capitalized(listed(kinds))} on Claude Code`
  const tiers = tiersOn(settings).map((tier) => TIER_INFO[tier].label)
  return tiers.length > 0 ? `${listed(tiers)} on Claude Code` : 'Agents run on Pi'
}

/** What the Antigravity tile's heading says: which agents run on Antigravity, or with no kind switched on, which tiers. */
export function antigravityValue(settings: AntigravitySettings): string {
  const kinds = antigravityKindsOn(settings).map((kind) => KIND_WORDS[kind])
  if (kinds.length > 0) return `${capitalized(listed(kinds))} on Antigravity`
  const tiers = antigravityTiersOn(settings).map((tier) => TIER_INFO[tier].label)
  return tiers.length > 0 ? `${listed(tiers)} on Antigravity` : 'Agents run on Pi'
}
