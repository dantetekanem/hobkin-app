import type { ModelsState, ProviderAccess } from '#shared/protocol/models.ts'
import type { SignInState } from '#shared/protocol/signin.ts'

/** The three ways in, in the order "Connect a model" shows them. */
export const CONNECT_ROUTES = ['signIn', 'apiKey', 'cloud'] as const
export type ConnectRoute = (typeof CONNECT_ROUTES)[number]

export interface ConnectSection {
  key: ConnectRoute
  title: string
  providers: ProviderAccess[]
}

const TITLES: Record<ConnectRoute, string> = {
  signIn: 'Sign in with a subscription',
  apiKey: 'Use an API key',
  cloud: 'Use cloud credentials',
}

const byName = (left: ProviderAccess, right: ProviderAccess) => left.name.localeCompare(right.name)
const connectedFirst = (left: ProviderAccess, right: ProviderAccess) => Number(right.connected) - Number(left.connected) || byName(left, right)
const subscriptionsFirst = (left: ProviderAccess, right: ProviderAccess) =>
  Number(right.signIn?.subscription === true) - Number(left.signIn?.subscription === true) || byName(left, right)

/** What a page holding the provider list has seen of Pi's reach: the providers connected, and whether a model answers. */
export interface Reach {
  connected: ReadonlySet<string>
  ready: boolean
}

/**
 * What changed since the last look: the providers that turned connected, and whether a model became usable. The first
 * look is where things stand, so nothing in it is news.
 */
export function reachSince(seen: Reach | null, models: ModelsState, ready: boolean): { connected: ProviderAccess[]; ready: boolean; seen: Reach } {
  const now = models.providers.filter((provider) => provider.connected)
  return {
    connected: seen ? now.filter(({ id }) => !seen.connected.has(id)) : [],
    ready: seen !== null && !seen.ready && ready,
    seen: { connected: new Set(now.map(({ id }) => id)), ready },
  }
}

/**
 * The providers grouped by how they connect: sign-ins first, the subscriptions among them leading, then API keys
 * with the ones already connected on top, then cloud credentials. A provider with two routes is in both lists. A page
 * that holds only some of the ways in names them.
 */
export function connectSections({ providers }: ModelsState, routes: readonly ConnectRoute[] = CONNECT_ROUTES): ConnectSection[] {
  const sections: ConnectSection[] = [
    { key: 'signIn', title: TITLES.signIn, providers: providers.filter((provider) => provider.signIn).toSorted(subscriptionsFirst) },
    { key: 'apiKey', title: TITLES.apiKey, providers: providers.filter((provider) => provider.apiKey).toSorted(connectedFirst) },
    { key: 'cloud', title: TITLES.cloud, providers: providers.filter((provider) => provider.cloud).toSorted(byName) },
  ]
  return sections.filter((section) => routes.includes(section.key) && section.providers.length > 0)
}

/** The models slice as the host last sent it, or null before it sent one. */
type Seen = { models: ModelsState | null; signIn?: SignInState }

/** An empty, settled catalog needs attention. Only discovery can distinguish no Pi from a command that failed. */
export function piRecovery({ models, signIn }: Seen): 'missing' | 'check' | null {
  if (signIn?.status !== 'signed-out' || !models || models.providers.length || models.models.length) return null
  return models.piMissing ? 'missing' : 'check'
}

const fromChat = (signIn?: SignInState) => signIn?.status === 'signing-in' && signIn.chat === true

/** Only a usable route is news. A credential may arrive a snapshot before its models. */
export function newAccount(before: Seen, now: Seen): ProviderAccess | null {
  if (!before.models || !now.models || now.signIn?.status === 'signing-in') return null
  const settled = now.signIn?.status === 'signed-in' || now.signIn?.status === 'signed-out' ? now.signIn : null
  const attempt = before.signIn?.status === 'signing-in' ? before.signIn : null
  const login = settled?.chatLogin
  // A repair owns the input. A fresh /login or a successful re-authorization can offer advice again.
  if (attempt?.chat && (login?.provider !== attempt.provider || login.outcome !== 'completed' || login.failure)) return null
  // A failed catalog read after login keeps the old models on screen until Check again succeeds.
  const retry = before.signIn?.status === 'signed-out' && before.signIn.problem?.code === 'catalog' ? before.signIn.problem.provider : undefined
  const committed = attempt?.finishing ? attempt.provider : retry
  if (committed && settled?.status === 'signed-in' && !settled.problem) {
    if (!now.models.models.some(m => (m.accountId ?? m.provider) === committed)) return null
    return now.models.providers.find(p => p.connected && p.id === committed) ?? null
  }
  if (before.models === now.models) return null
  const oldModels = new Set(before.models.models.map(m => m.accountId ?? m.provider))
  const listed = new Set(now.models.models.map(m => m.accountId ?? m.provider))
  const previous = new Map(before.models.providers.filter(p => p.connected && oldModels.has(p.id)).map(p => [p.id, p]))
  return now.models.providers.find(p => {
    if (!p.connected || !listed.has(p.id) || settled?.problem?.provider === p.id) return false
    if (attempt && attempt.provider !== p.id) return false
    const old = previous.get(p.id)
    return !old || Boolean(old.connectedBy && p.connectedBy && old.connectedBy !== p.connectedBy)
  }) ?? null
}

/**
 * The provider that just gave Hobkin its first model Pi can use, so Connect a model was up for want of one: the first
 * newly connected provider, in Pi's order, that Pi lists a model for. Null for any other change, and for the first
 * slice the host sends, which is where things stand.
 */
export function connectedLater(before: Seen, now: Seen, account = newAccount(before, now)): string | null {
  // Chat sign-in restores access, even when it happens to make the first usable model reappear.
  if (fromChat(before.signIn) || fromChat(now.signIn)) return null
  if (!before.models || !now.models) return null
  if (before.models.models.length > 0 || now.models.models.length === 0) return null

  return account?.id ?? null
}
