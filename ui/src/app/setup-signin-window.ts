import { hostStore } from '@/lib/host/client.ts'
import { useSetup } from '@/features/onboarding/store.ts'
import type { SetupSigninAction } from 'hobkin/src/cli/setup-signin-contract.mjs'
import type { UiDriveObservation } from './ui-drive.ts'
import { observeSetupSignin } from './setup-signin-focus.ts'

export function openSetupSignin(action:SetupSigninAction,before:UiDriveObservation,page:Document,present:(node:HTMLElement)=>boolean,mayAct:()=>boolean) {
  return observeSetupSignin(action,before,page,present,mayAct,hostStore.getState,useSetup.getState)
}
