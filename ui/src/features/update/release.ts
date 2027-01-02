import { create } from 'zustand'
import { windowUpdates } from '@/lib/window-updates.ts'
import { updater } from '@/lib/native.ts'
import { readUpdate, watchUpdate, type Offer, type UpdateSnapshot } from './watch.ts'

export const updateQuestion = 'New version released, update?'

type ReleaseUpdate = UpdateSnapshot | { state: 'disabled' } | { state: 'checking' | 'declining'; revision: number }

// Settings and the persistent notice share the same offer and one pending decision.
export const useReleaseUpdate = create<ReleaseUpdate>(() => ({ state: 'disabled' }))

function receive(update: UpdateSnapshot) {
  const current = useReleaseUpdate.getState()
  if (current.state === 'ready' || (current.state !== 'disabled' && update.revision <= current.revision)) return false
  if (current.state === 'installing' && update.state !== 'failed' &&
    !((update.state === 'ready' || update.state === 'installing') && update.version === current.version)) return false
  useReleaseUpdate.setState(update, true)
  return true
}

export function watchReleaseUpdates() {
  return watchUpdate({ ...updater, show: receive })
}

async function request(pending: Exclude<ReleaseUpdate, { state: 'disabled' }>, send: () => Promise<unknown>) {
  useReleaseUpdate.setState(pending, true)
  try {
    const result = readUpdate(await send())
    if (useReleaseUpdate.getState() !== pending) return
    if (!result || (pending.state === 'declining' && result.state !== 'idle') ||
      (pending.state === 'installing' && result.state !== 'installing') || !receive(result)) throw Error()
  } catch (error) {
    // An event or a newer request already took ownership of the UI.
    if (useReleaseUpdate.getState() !== pending) return
    const message = typeof error === 'string' ? error : 'Hobkin couldn’t complete the update request. Check again later.'
    useReleaseUpdate.setState({ state: 'failed', revision: pending.revision, message }, true)
  }
}

export async function checkForUpdates() {
  const current = useReleaseUpdate.getState()
  if (current.state !== 'idle' && current.state !== 'current' && current.state !== 'failed') return
  await request({ state: 'checking', revision: current.revision }, updater.check)
}

export async function chooseUpdate(offer: Offer, choice: 'update' | 'decline') {
  const current = useReleaseUpdate.getState()
  if (current.state !== 'offer' || current.version !== offer.version || current.revision !== offer.revision) return
  const { version, revision } = offer
  await request(choice === 'update' ? { state: 'installing', version, revision } : { state: 'declining', revision },
    () => updater.choose(version, revision, choice))
}

export function restartForUpdate(version: string) {
  windowUpdates.request('restart', () => updater.restart(version))
}
