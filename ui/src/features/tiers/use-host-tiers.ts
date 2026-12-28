import { useEffect } from 'react'
import { useSetup } from '@/features/onboarding/store.ts'
import { useFirstModelsNote } from '@/features/signin/first-models.ts'
import { readTiers } from '@/lib/host/client.ts'
import { isLive, useHasHost, useHost } from '@/lib/host/index.ts'
import type { HostState } from '@/lib/host/state.ts'
import { useTiers } from './store.ts'

export const tierSource = (host: Pick<HostState, 'home' | 'epoch'>) => `${host.home}\n${host.epoch}`

/** One window-wide read for the editor, settings and welcome. A fast handoff must not race the first save. */
export function useHostTiers() {
  const hasHost = useHasHost()
  const link = useHost(state => state.link)
  const live = useHost(isLive)
  const source = useHost(tierSource)
  const settingUp = useSetup(state => state.open || state.choosingModels)
  const connecting = useFirstModelsNote(note => note.state === 'asking')

  useEffect(() => {
    if (!hasHost || link !== 'open' || settingUp || connecting) return
    let current = true
    if (useTiers.getState().source) useTiers.setState({ source: null })
    readTiers().then(
      host => { if (current) useTiers.getState().receiveHostTiers(host, source) },
      // A host from before tiers.read leaves the editor as it was. Never label those values as saved.
      () => {},
    )
    return () => { current = false }
  }, [hasHost, link, live, source, settingUp, connecting])
}
