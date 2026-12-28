import { create } from 'zustand'
import type { HostState } from '@/lib/host/state.ts'
import { useHost } from '@/lib/host/index.ts'

type Conversation = Pick<HostState, 'home' | 'epoch' | 'messages'>
type Visit = { home: string; epoch: number; lastUser?: string }
const lastUser = (host: Conversation) => host.messages.findLast(message => message.role === 'user')?.id

/** The setup itself may already have asked for routines. Only the next user message ends the welcome. */
export function firstVisit(origin: 'first-run' | 'again', host: Conversation, setupRequest: string | null = null): Visit | null {
  if (origin !== 'first-run' || !host.home) return null
  let user: string | undefined
  for (const message of host.messages) {
    if (message.role !== 'user') continue
    if (user !== undefined || message.content !== setupRequest) return null
    user = message.id
  }
  return { home: host.home, epoch: host.epoch, lastUser: user }
}

export function welcomeStillFits(visit: Visit | null, host: Conversation) {
  return visit !== null && visit.home === host.home && visit.epoch === host.epoch && visit.lastUser === lastUser(host)
}

export function showWelcome(first: boolean, unavailable: boolean, cards: number, needs: number) {
  return first && !unavailable && cards === 0 && needs === 0
}

export const SETUP_PROMPT = 'Help me finish my first setup, select my best models, and default settings on Hobkin, including theme.'

export function setupSuggestion(visit: Visit | null, host: Conversation, draft: { text: string; attachments: readonly unknown[] }) {
  if (!welcomeStillFits(visit, host) || draft.text || draft.attachments.length) return null
  return { type: 'typed', text: SETUP_PROMPT } as const
}

// Ephemeral by design: a reload or another home never inherits a first encounter.
export const useFirstVisit = create<Visit | null>(() => null)
export function useWelcome() {
  const visit = useFirstVisit()
  return useHost(host => welcomeStillFits(visit, host))
}
