import { create } from 'zustand'
import { updater } from '@/lib/native.ts'
import { windowUpdates } from '@/lib/window-updates.ts'
import { readyVersion, watchUpdate } from './watch.ts'

type ReleaseUpdate =
  | { state: 'disabled' | 'idle' | 'checking' | 'current' }
  | { state: 'failed'; message: string }
  | { state: 'ready'; version: string }

// The window owns one native subscription and one manual check, even across Settings visits.
export const useReleaseUpdate = create<ReleaseUpdate>(() => ({ state: 'disabled' }))

export function watchReleaseUpdates(show: (version: string) => void) {
  return watchUpdate({
    ...updater,
    available: () => {
      if (useReleaseUpdate.getState().state === 'disabled') useReleaseUpdate.setState({ state: 'idle' }, true)
    },
    show: (version) => {
      useReleaseUpdate.setState({ state: 'ready', version }, true)
      show(version)
    },
  })
}

export async function checkForUpdates() {
  const { state } = useReleaseUpdate.getState()
  if (state === 'disabled' || state === 'checking' || state === 'ready') return
  useReleaseUpdate.setState({ state: 'checking' }, true)
  try {
    const result = await updater.check()
    // A ready event wins over any late check result.
    if (useReleaseUpdate.getState().state !== 'checking') return
    if (result === null) {
      useReleaseUpdate.setState({ state: 'current' }, true)
    } else {
      const version = readyVersion(result)
      if (!version) throw Error()
      useReleaseUpdate.setState({ state: 'ready', version }, true)
    }
  } catch (error) {
    if (useReleaseUpdate.getState().state !== 'checking') return
    const message = typeof error === 'string' ? error : 'Hobkin couldn’t check for updates. Try again later.'
    useReleaseUpdate.setState({ state: 'failed', message }, true)
  }
}

export function restartForUpdate() {
  windowUpdates.request('restart', () => updater.restart())
}
