import type { ProviderAccess } from './models.ts'
import type { ChatMessage } from './snapshot.ts'

/**
 * Where the sign-in stands. Pi owns the flow and the credentials (`ModelRuntime.login`).
 * Nothing here ever holds a token or a key: only what the user needs to see and answer.
 */

/** Something Pi asks during a sign-in. The answer goes back with the `signin.answer` command. A secret is never asked for. */
export interface SignInPrompt {
  id: string
  /** `manual_code` takes the redirect URL pasted from the browser. */
  kind: 'manual_code' | 'text' | 'select'
  allowEmpty?: true
  message: string
  placeholder?: string
  options?: { id: string; label: string; description?: string }[]
}

export interface SignInProblem {
  /** `port-busy`: another program holds the port Pi listens on for the browser's callback. */
  code: 'port-busy' | 'failed' | 'catalog'
  message: string
  /** The provider whose sign-in it was. */
  provider?: string
  port?: number
}

export interface ChatLoginResult {
  provider: string
  /** The exact failed reply this sign-in was for, when chat had one. */
  failure?: string
  outcome: 'completed' | 'cancelled' | 'failed' | 'refresh-failed'
}

/** Recovery can renew a browser sign-in, not replace a configured key, cloud account, or launcher. */
export function canChatSignIn(provider: ProviderAccess): boolean {
  return Boolean(provider.signIn && (!provider.connectedBy || provider.connectedBy === 'sign-in'))
}

type ChatAuthFailure = ChatMessage & { modelFailure: NonNullable<ChatMessage['modelFailure']> }

/** Notices do not supersede an auth failure. A newer user message or model answer does. */
export function latestChatAuthFailure(messages: readonly ChatMessage[]): ChatAuthFailure | undefined {
  const last = messages.findLast(({ role }) => role === 'user' || role === 'assistant')
  return last?.role === 'assistant' && last.modelFailure?.kind === 'auth' ? { ...last, modelFailure: last.modelFailure } : undefined
}

export type SignInState =
  /** Pi has not said yet. */
  | { status: 'unknown' }
  /** Pi can use at least one model. `problem` is a sign-in that failed while another provider kept working. */
  | { status: 'signed-in'; problem?: SignInProblem; chatLogin?: ChatLoginResult }
  /** Pi can use no model. */
  | { status: 'signed-out'; problem?: SignInProblem; chatLogin?: ChatLoginResult }
  | {
      status: 'signing-in'
      provider: string
      /** Chat sign-in only repairs access. It must not set up first-model defaults. */
      chat?: true
      /** Browser approval is over and Pi is refreshing its view, not waiting for input. */
      finishing?: true
      /** The page to approve on. It opens in the system browser. */
      authUrl?: string
      instructions?: string
      prompt?: SignInPrompt
      /** What Pi said along the way, oldest first. */
      lines: string[]
    }
