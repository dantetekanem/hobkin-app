import { isUnderSettings } from '@/app/overlays.ts'
import { hasHost, IN_MAC_WINDOW } from '../../lib/host/frame.ts'
import { canUseModel, type HostState } from '../../lib/host/state.ts'
import { executionTargets } from '../work/actions.ts'

/** Stop uses the connected owner's authority, not a model's availability. */
export function canStopConversation(state: Pick<HostState, 'link' | 'home' | 'owner' | 'snapshot' | 'epoch'>): boolean {
  return executionTargets(state).some(target => target.kind === 'main' && target.canStop)
}

/** Sign-in (including its completion note) must leave Settings and running-agent controls reachable. */
export function needsSignInCanvas(state: Pick<HostState, 'link' | 'signIn' | 'models'>, screen: string, noting = false): boolean {
  if (state.link !== 'open' || screen === 'settings' || isUnderSettings(screen) || ['agent', 'mind', 'work', 'world'].includes(screen)) return false
  if (noting || state.signIn.status === 'signing-in') return true
  const known = state.models !== null || state.signIn.status !== 'unknown'
  return known && !canUseModel(state)
}

/** Whether a message can be sent now, and the reason shown in the input when it cannot. */
export type Availability = { ready: true } | { ready: false; reason: string }

export function availabilityOf(state: Pick<HostState, 'link' | 'home' | 'owner' | 'signIn' | 'models'>, macWindow = IN_MAC_WINDOW): Availability {
  if (!hasHost(state, macWindow)) {
    return { ready: false, reason: state.link === 'connecting' ? 'Looking for Hobkin.' : 'This is sample data. Start the host to talk to Hobkin.' }
  }
  if (state.home === null) return { ready: false, reason: 'Connecting to Hobkin…' }
  if (state.link !== 'open') return { ready: false, reason: 'Reconnecting to Hobkin. You can send again once it is back.' }

  const { owner } = state
  // A sign-in under way for a second provider takes nothing away: the first one still answers.
  const known = state.models !== null || state.signIn.status !== 'unknown'
  if (known && !canUseModel(state)) {
    return { ready: false, reason: state.models?.piMissing ? 'Pi is missing. Open Settings → Models to reconnect.' : 'Connect a model to talk to Hobkin.' }
  }
  if (owner?.state === 'failed') return { ready: false, reason: `Hobkin could not start: ${owner.message}` }
  if (owner?.state !== 'live') return { ready: false, reason: 'Hobkin is starting.' }
  return { ready: true }
}
