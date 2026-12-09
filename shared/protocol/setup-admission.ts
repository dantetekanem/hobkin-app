import { isSetupControlsAction } from 'hobkin/src/cli/setup-controls-contract.mjs'
import { isSetupMacAction } from 'hobkin/src/cli/setup-mac-contract.mjs'
import { isSetupSigninAction } from 'hobkin/src/cli/setup-signin-contract.mjs'
import type { OwnerState } from './messages.ts'
import type { SignInState } from './signin.ts'

/** Before a chat owner exists only mounted setup inspection and exact human sign-in focus are admitted. */
export function isPreOwnerSetupAction(action: unknown): boolean {
  return isSetupControlsAction(action) && (action.op === 'status' || action.op === 'open')
    || isSetupMacAction(action) && action.op === 'inspect'
    || isSetupSigninAction(action) && action.op === 'connect'
}

/** A setup generation is separate from a live chat execution. Unknown or failed startup never qualifies. */
export function preOwnerSetupEpoch(owner: OwnerState | null | undefined, signIn: SignInState | null | undefined, home: string | null): string | null {
  const target = owner?.startup?.target
  if (!home || owner?.state !== 'opening' || signIn?.status !== 'signed-out' || !target || target.home !== home
      || typeof target.epoch !== 'string' || !target.epoch || typeof target.token !== 'string' || !target.token || target.sessionId !== null
      || owner.startup?.receipt !== null) return null
  return JSON.stringify([home, target.epoch, target.token])
}
