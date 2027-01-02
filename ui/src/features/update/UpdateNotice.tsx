import { useEffect } from 'react'
import { toast } from 'sonner'
import type { VersionStatus } from '#shared/protocol/version.ts'
import { useView } from '@/app/view-store.ts'
import { Toaster } from '@/components/ui/sonner.tsx'
import { hostStore, isLive, runCommand } from '@/lib/host/index.ts'
import { inMacWindow } from '@/lib/native.ts'
import { putOff, remindLater } from './later.ts'
import {
  clearUpdateWindowNotice, setSourceUpdaterAgentAccess,
  setUpdateReadyPresenter, setUpdateWindowNotice,
} from './window.ts'
import { createSourceUpdaterAccess } from './source-updater-agent.ts'
import { watchNewVersion } from './new-version.ts'
import { presentReleaseOffer } from './offer.ts'
import { restartForUpdate, useReleaseUpdate, watchReleaseUpdates } from './release.ts'

/**
 * This notice has a toaster of its own. The app mounts none, so the toasts other features raise are not shown, and a
 * shared toaster here would start showing them as a side effect of the updater.
 */
const TOASTER = 'update'
/** The notice of a new version on GitHub, for a copy run from git (077-new-version). */
const NEW_VERSION = 'new-version'
const ASK_EVERY_MS = 60 * 60 * 1000

type UpdateHostSeat = { home: string; epoch: number; owner: string }
function liveUpdateHostSeat(host = hostStore.getState()): UpdateHostSeat | null {
  if (!isLive(host) || !host.snapshotReady || host.snapshot.connection !== 'connected' || !host.home || !host.owner) return null
  try { return { home: host.home, epoch: host.epoch, owner: JSON.stringify(host.owner) } }
  catch { return null }
}
function stillOwnsUpdateHost(seat: UpdateHostSeat): boolean {
  const current = liveUpdateHostSeat()
  return !!current && current.home === seat.home && current.epoch === seat.epoch && current.owner === seat.owner
}

function update() {
  const seat = liveUpdateHostSeat()
  runCommand('version.update').then(
    ({ hobkin }) => {
      if (!seat || !stillOwnsUpdateHost(seat)) return
      // The native start result still owns the user-initiated navigation; never adopt an arbitrary row.
      void updaterAgentAccess().open(hobkin)
    },
    (error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error)
      toast.error('The update did not start.', { id: NEW_VERSION, toasterId: TOASTER, duration: Infinity, description: reason })
    },
  )
}

function visibleToast(testId: string): Promise<boolean> {
  const frame = () => new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve())
    else queueMicrotask(resolve)
  })
  return frame().then(() => typeof document !== 'undefined' &&
    [...document.querySelectorAll<HTMLElement>('[data-sonner-toast][data-visible="true"]')].some((node) =>
      node.dataset.testid === testId && node.isConnected && node.getClientRects().length > 0 && !node.closest('[inert],[hidden],[aria-hidden="true"]')))
}

function showNewVersion({ newest, inTheWay }: VersionStatus) {
  if (!newest || putOff(newest)) return
  const present = async () => {
    toast(`New version available: Hobkin ${newest}`, {
      id: NEW_VERSION,
      testId: `new-version:${newest}`,
      toasterId: TOASTER,
      duration: Infinity,
      description: inTheWay ? `${inTheWay} The agent that updates it asks you first.` : undefined,
      // The notice closes, and the agent's own screen shows the update.
      action: { label: 'Update', onClick: update },
      // The notice closes, and this exact version stays away for a day (`later.ts`).
      cancel: { label: 'Later', onClick: later },
      onDismiss: () => clearUpdateWindowNotice('source', newest),
    })
    return visibleToast(`new-version:${newest}`)
  }
  const later = () => {
    const until = remindLater(newest)
    if (until !== null) {
      toast.dismiss(NEW_VERSION)
      clearUpdateWindowNotice('source', newest)
    }
    return until ?? false
  }
  setUpdateWindowNotice({ source: 'source', version: newest, open: present, later })
  void present()
}

/** Presents and verifies only the exact version the native updater already reports ready; it never restarts the app. */
async function showReadyNotice(version: string): Promise<boolean> {
  toast(`Hobkin ${version} is ready.`, {
    id: 'update-ready',
    testId: `update-ready:${version}`,
    toasterId: TOASTER,
    duration: Infinity,
    action: { label: 'Restart', onClick: () => restartForUpdate(version) },
    onDismiss: () => clearUpdateWindowNotice('packaged', version),
  })
  setUpdateWindowNotice({ source: 'packaged', version, open: () => visibleToast(`update-ready:${version}`) })
  return visibleToast(`update-ready:${version}`)
}

async function readSourceVersion(): Promise<VersionStatus> {
  const status = await runCommand('version.read')
  if (!status.available || !status.newest || putOff(status.newest)) {
    toast.dismiss(NEW_VERSION)
    clearUpdateWindowNotice('source')
  }
  return status
}

function updaterAgentAccess() {
  const painted = () => new Promise<void>((resolve) => {
    let done = false
    let timeout: ReturnType<typeof setTimeout> | null = null
    const finish = () => { if (done) return; done = true; if (timeout) clearTimeout(timeout); resolve() }
    timeout = setTimeout(finish, 150)
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(finish))
    else queueMicrotask(finish)
  })
  return createSourceUpdaterAccess({
    host: hostStore.getState,
    navigate: (agent) => useView.getState().openAgentCanvas(agent),
    painted,
    rendered: (agent, createdAt, epoch) => {
      const view = useView.getState()
      if (view.screen !== 'agent' || view.openAgent !== agent || typeof document === 'undefined') return false
      const drawn = (node: HTMLElement) => node.isConnected && node.getClientRects().length > 0 &&
        !node.closest('[inert],[hidden],[aria-hidden="true"]')
      return [...document.querySelectorAll<HTMLElement>('[data-ui-drive-shown-agent], [data-agent-pane]')].some((node) =>
        (node.dataset.uiDriveShownAgent === agent || node.dataset.agentPane === agent) && drawn(node) &&
        [...node.querySelectorAll<HTMLElement>('[data-hobkin-creation]')].some(part => drawn(part) &&
          part.dataset.hobkinCreation === createdAt && part.dataset.hobkinOwnerEpoch === epoch && part.dataset.hobkinAgent === agent))
    },
  })
}

/**
 * Every hour, and each time the window reaches its host again. The host answers from its last look on GitHub, which
 * holds for six hours.
 */
function askAgain(look: () => void): () => void {
  const timer = setInterval(look, ASK_EVERY_MS)
  const unsubscribe = hostStore.subscribe((now, before) => {
    if (now.link === 'open' && before.link !== 'open') look()
  })
  return () => {
    clearInterval(timer)
    unsubscribe()
  }
}

/**
 * Installed releases ask before downloading, then offer a separate restart. A copy run from git uses its agent.
 */
export function UpdateNotice() {
  const release = useReleaseUpdate()
  useEffect(() => {
    if (release.state === 'ready') void showReadyNotice(release.version)
    if (release.state === 'offer') return presentReleaseOffer(release, TOASTER)
  }, [release])
  useEffect(() => {
    setSourceUpdaterAgentAccess(updaterAgentAccess())
    if (!inMacWindow()) return () => setSourceUpdaterAgentAccess(null)
    setUpdateReadyPresenter(showReadyNotice)
    const stop = watchReleaseUpdates()
    return () => {
      stop()
      setUpdateReadyPresenter(null)
      setSourceUpdaterAgentAccess(null)
      setUpdateWindowNotice(null)
    }
  }, [])
  useEffect(() => {
    return watchNewVersion({ read: readSourceVersion, show: showNewVersion, every: askAgain })
  }, [])
  return <Toaster id={TOASTER} position="bottom-right" />
}
