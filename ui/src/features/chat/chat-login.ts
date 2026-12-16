import { canChatSignIn, latestChatAuthFailure } from '#shared/protocol/signin.ts'
import type { HostState } from '@/lib/host/state.ts'

/** Reserve the command before consulting the host's slash list or the draft's attachments. */
export function chatLoginIn(text: string): { args: string } | { problem: string } | null {
  const trimmed = text.trim()
  if (!/^\/login(?=\s|$)/i.test(trimmed)) return null
  const match = /^\/login(?:[\t ]+([a-z0-9][a-z0-9_.-]*))?$/i.exec(trimmed)
  return match ? { args: match[1] ?? '' } : { problem: 'Use /login or /login followed by one provider ID.' }
}

/** Model availability does not decide whether the host can sign in. */
export function chatLoginAvailable(state: Pick<HostState, 'link' | 'home' | 'model' | 'snapshotReady'>): boolean {
  // A signed-out live host can take sign-in commands before its conversation owner opens.
  return state.link === 'open' && state.home !== null && state.model === 'live' && state.snapshotReady
}

export function chatLoginBlock(state: HostState, pending: boolean): string | null {
  if (!chatLoginAvailable(state)) return 'Connect to a live hobkin host first.'
  if (pending || state.signIn.status === 'signing-in') return 'A sign-in is already in progress.'
  if (state.snapshot.busy === true) return 'Wait for the current reply to finish.'
  return null
}

function chatLoginResult({ signIn }: Pick<HostState, 'signIn'>) {
  return signIn.status === 'signed-in' || signIn.status === 'signed-out' ? signIn.chatLogin : undefined
}

/** The host is authoritative about which failure is current and whether it has been repaired. */
export function recoverableChatFailure(state: Pick<HostState, 'signIn' | 'messages' | 'models'>) {
  const failure = latestChatAuthFailure(state.messages)
  if (!failure || !state.models?.providers.some(provider => provider.id === failure.modelFailure.provider && canChatSignIn(provider))) return undefined
  const result = chatLoginResult(state)
  return result?.outcome === 'completed' && result.failure === failure.id ? undefined : failure
}

export function chatLoginStrip(state: HostState, pending: boolean) {
  const seat = { home: state.home, epoch: state.epoch }
  if (!chatLoginAvailable(state)) return { ...seat, failure: undefined, blocked: true, status: undefined }

  const { signIn } = state
  const latest = latestChatAuthFailure(state.messages)
  const result = chatLoginResult(state)
  const recovery = recoverableChatFailure(state)
  const block = chatLoginBlock(state, pending)
  const providerName = (id: string) => state.models?.providers.find((provider) => provider.id === id)?.name ?? id
  let status: string | undefined
  if (signIn.status === 'signing-in' && signIn.chat) {
    status = signIn.finishing ? 'Refreshing model access…' : signIn.authUrl && !signIn.prompt ? 'Complete sign-in in your browser.' : 'Sign-in in progress.'
  } else if (pending) {
    status = 'Starting sign-in…'
  } else if ((signIn.status === 'signed-in' || signIn.status === 'signed-out') && result && (!result.failure || result.failure === latest?.id)) {
    switch (result.outcome) {
      case 'completed': status = `Signed in to ${providerName(result.provider)}.${result.failure ? ' You can try your message again.' : ''}`; break
      case 'cancelled': status = 'Sign-in cancelled.'; break
      case 'failed': status = signIn.problem?.message ?? 'Sign-in failed. Try again.'; break
      case 'refresh-failed': status = signIn.problem?.message ?? 'Signed in, but model access could not be refreshed. Try signing in again.'; break
    }
  }
  if (!status && recovery) status = block ?? `Sign in to ${providerName(recovery.modelFailure.provider)} to restore model access.`
  return { ...seat, failure: recovery?.id, blocked: block !== null, status }
}
