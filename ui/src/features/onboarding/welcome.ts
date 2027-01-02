import { create } from 'zustand'
import type { ProviderAccess } from '#shared/protocol/models.ts'
import { pickFirstModels } from '#shared/tiers/first-models.ts'
import type { ProfileRouting } from '#shared/tiers/profiles.ts'
import type { HostState } from '@/lib/host/state.ts'
import { useHost } from '@/lib/host/index.ts'

type Conversation = Pick<HostState, 'home' | 'epoch' | 'messages'> & Partial<Pick<HostState, 'models'>>
type Account = Pick<ProviderAccess, 'id' | 'connectedBy'>
type Visit = { first: boolean; home: string; epoch: number; lastUser?: string; account?: Account }
const lastUser = (host: Conversation) => host.messages.findLast(message => message.role === 'user')?.id

/** A new account can offer advice in an existing conversation. It does not restart the welcome on Home. */
export function connectionVisit(host: Conversation, { id, connectedBy }: Account): Visit | null {
  if (!host.home) return null
  return { first: false, home: host.home, epoch: host.epoch, lastUser: lastUser(host), account: { id, connectedBy } }
}

/** The setup itself may already have asked for routines. Only the next user message ends the welcome. */
export function firstVisit(origin: 'first-run' | 'again', host: Conversation, setupRequest: string | null = null): Visit | null {
  if (origin !== 'first-run' || !host.home) return null
  let user: string | undefined
  for (const message of host.messages) {
    if (message.role !== 'user') continue
    if (user !== undefined || message.content !== setupRequest) return null
    user = message.id
  }
  const id = host.models && pickFirstModels(host.models)?.provider.id
  const account = id && host.models?.providers.find(provider => provider.id === id)
  return { first: true, home: host.home, epoch: host.epoch, lastUser: user, ...(account ? { account: { id: account.id, connectedBy: account.connectedBy } } : {}) }
}

export function welcomeStillFits(visit: Visit | null, host: Conversation): boolean {
  if (!visit || visit.home !== host.home || visit.epoch !== host.epoch || visit.lastUser !== lastUser(host)) return false
  const { account } = visit
  return !account || Boolean(host.models?.providers.some(p => p.id === account.id && p.connected && p.connectedBy === account.connectedBy)
    && host.models.models.some(m => (m.accountId ?? m.provider) === account.id))
}

export function showWelcome(first: boolean, unavailable: boolean, cards: number, needs: number) {
  return first && !unavailable && cards === 0 && needs === 0
}

/** A normal editable question. Never interpolate a launch command or a provider's free-form label. */
const question = (forWhom: string) => `Compare Light, Balanced and Heavy for ${forWhom}. Which setup fits me best, and why?`
export const SETUP_PROMPT = question('me')
export function setupQuestion({ account }: Visit, routing?: ProfileRouting) {
  const comparison = accountQuestion(account)
  if (routing === 'available') return `${comparison} Should I keep four tiers or set up Specialists? Suggest a lead, models and effort levels. Don’t change anything yet.`
  if (routing === 'active') return `${comparison} Keep my existing specialists.`
  return comparison
}

function accountQuestion(account: Account | undefined) {
  if (!account || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(account.id)) return SETUP_PROMPT
  const { id, connectedBy } = account
  if (id === 'openai-codex' && connectedBy === 'sign-in') return question('my ChatGPT subscription')
  const name = id === 'openai' ? 'OpenAI' : id === 'openrouter' ? 'OpenRouter' : id
  const api = connectedBy === 'key' || connectedBy === 'environment'
  return question(`my ${name} ${api ? 'API models' : 'account'}`)
}

// Ephemeral by design: a reload or another home never inherits a suggestion.
export const useFirstVisit = create<Visit | null>(() => null)
export function useSetupOffer() {
  const visit = useFirstVisit()
  return useHost(host => welcomeStillFits(visit, host) ? visit : null)
}
export function useWelcome() {
  return useSetupOffer()?.first === true
}
