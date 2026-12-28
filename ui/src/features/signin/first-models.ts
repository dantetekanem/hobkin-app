import { create } from 'zustand'
import { useSetup } from '@/features/onboarding/store.ts'
import { useView } from '@/app/view-store.ts'
import { hostStore, runCommand } from '@/lib/host/index.ts'
import type { FirstModels } from '#shared/tiers/first-models.ts'
import { needsSignInCanvas } from '../chat/availability.ts'
import { connectionVisit, useFirstVisit, welcomeStillFits } from '../onboarding/welcome.ts'
import { connectedLater, newAccount } from './connect.ts'

/**
 * What Connect a model says once a provider connected there, outside the first-run setup, gave Hobkin its first model
 * (`017-model-tiers`, "The first models"): the host fills unset models from this account, preferring Astra
 * for High and Max on OpenAI. The screen stays up until the person has read what was set. `idle` once there is nothing to say.
 */
export type FirstModelsNote = { state: 'idle' } | { state: 'asking' } | { state: 'said'; set: Extract<FirstModels, { set: true }> }

export const useFirstModelsNote = create<FirstModelsNote>(() => ({ state: 'idle' }))

export const readFirstModelsNote = () => useFirstModelsNote.setState({ state: 'idle' }, true)

// Watched from the host's own updates, so the screen is held in the same draw that would have taken it away.
const stop = hostStore.subscribe((now, before) => {
  const sameHost = now.link === 'open' && now.home === before.home && now.epoch === before.epoch && now.snapshotReady && before.snapshotReady
  const visit = useFirstVisit.getState()
  if (visit && (!sameHost || ((now.messages !== before.messages || now.models !== before.models) && !welcomeStillFits(visit, now)))) {
    useFirstVisit.setState(null, true)
  }
  if (!sameHost) {
    if (useFirstModelsNote.getState().state !== 'idle') readFirstModelsNote()
    return
  }
  if (now.model !== 'live' || !now.models) return
  if (now.models === before.models && now.signIn === before.signIn) return
  const account = newAccount(before, now)
  if (!account) return
  useFirstVisit.setState(connectionVisit(now, account), true)
  // Advice also fits a second account and an existing home. Initialization still has the narrower first-use guard.
  if (useSetup.getState().open || !connectedLater(before, now, account)) return
  const provider = account.id
  // Only where Connect a model was up: never over a screen that holds an agent's controls.
  if (!needsSignInCanvas(before, useView.getState().screen)) return

  const asking = { state: 'asking' } as const
  useFirstModelsNote.setState(asking, true)
  const finish = (note: FirstModelsNote) => {
    if (useFirstModelsNote.getState() === asking) useFirstModelsNote.setState(note, true)
  }
  runCommand('tiers.first', { provider }).then(
    answer => finish(answer.set ? { state: 'said', set: answer } : { state: 'idle' }),
    () => finish({ state: 'idle' }),
  )
})
import.meta.hot?.dispose(stop)
