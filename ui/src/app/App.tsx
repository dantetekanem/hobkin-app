import { MotionConfig } from 'motion/react'
import { Suspense, useEffect, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { SetupStatus } from '@/features/onboarding/SetupStatus.tsx'
import { TooltipProvider } from '@/components/ui/tooltip.tsx'
import { LinkLayer } from '@/features/viewer/LinkLayer.tsx'
import { RoutineAlertBanner } from '@/features/routine-alerts/RoutineAlertBanner.tsx'
import { SelectionMenu } from '@/features/selection/SelectionMenu.tsx'
import { useRunningParts } from '@/integration/use-running-parts.ts'
import { startHostConnection } from '@/lib/host/index.ts'
import { watchDevRevision } from '@/lib/dev-window-updates.ts'
import { reloadWhenSafe, windowUpdates } from '@/lib/window-updates.ts'
import { useChat } from '@/features/chat/chat-store.ts'
import { hasUnsettledAgentNotes, observeAgentNotes } from '@/features/hobkins/sent-notes.ts'
import { hasAgentDrafts, observeAgentDrafts } from '@/features/work/use-agent-draft.ts'
import { Frame } from './Frame.tsx'
import { OpeningWindow } from './OpeningWindow.tsx'
import { PhotoCredit } from './PhotoCredit.tsx'
// Carries out the window moves and composer drafts Hobkin drives for the user (013-hobkin-access).
import './nudge.ts'
import { lazyScreen } from './lazy-screen.ts'
import { installFunctionKeyGuard } from './function-key-guard.ts'

// No text box takes an arrow or another function key as a character (the crossed square WebKit can type).
installFunctionKeyGuard(document)

// A page for development: its code loads only when its address is opened.
const AvatarGallery = lazyScreen(() => import('./dev/AvatarGallery.tsx').then((module) => ({ default: module.AvatarGallery })))

function useHash(): string {
  return useSyncExternalStore(
    (listener) => {
      addEventListener('hashchange', listener)
      return () => removeEventListener('hashchange', listener)
    },
    () => location.hash,
  )
}

function IntegrationBackgrounds() {
  const parts = useRunningParts()
  return (
    <>
      {parts.map(({ manifest, background: Background }) =>
        Background ? <Background key={manifest.id} /> : null)}
    </>
  )
}

export function App() {
  const hash = useHash()
  // The connection to the host lives as long as the window, and comes back by itself when the host restarts.
  useEffect(() => startHostConnection(), [])
  useEffect(() => {
    const syncDrafts = () => {
      const { draft, outbox } = useChat.getState()
      windowUpdates.setDrafts(hasAgentDrafts() || hasUnsettledAgentNotes() || !!(draft.text || draft.attachments.length || draft.kept.length || outbox.entries.length))
    }
    syncDrafts()
    const offMain = useChat.subscribe(syncDrafts)
    const offAgents = observeAgentDrafts(syncDrafts)
    const offNotes = observeAgentNotes(syncDrafts)
    const offDev = import.meta.env.DEV ? watchDevRevision() : undefined
    if (window.hobkinRecovery) window.hobkinRecovery.reload = reloadWhenSafe
    window.hobkinRecovery?.ready()
    return () => { offMain(); offAgents(); offNotes(); offDev?.() }
  }, [])

  return (
    // "user" keeps opacity changes and drops movement when the system asks for reduced motion.
    <MotionConfig reducedMotion="user">
      <TooltipProvider>
        <LinkLayer />
        <PhotoCredit />
        {/* Comment on or copy text selected anywhere in the window (094-selection-comments). */}
        <SelectionMenu />
        {hash === '#/dev/avatar' ? (
          <Suspense fallback={null}>
            <AvatarGallery />
          </Suspense>
        ) : (
          <>
            <OpeningWindow><Frame /></OpeningWindow>
            {/* Setup makes the app root inert. Keep its status accessible during and after the handoff. */}
            {createPortal(<SetupStatus />, document.body)}
            <IntegrationBackgrounds />
            <RoutineAlertBanner />
          </>
        )}
      </TooltipProvider>
    </MotionConfig>
  )
}
