import { MotionConfig } from 'motion/react'
import { Suspense, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { hostStore, runCommand, subscribeAgentRequestFailures } from '@/lib/host/client.ts'
import { useHost } from '@/lib/host/hooks.ts'
import { bindOfflineWindow } from './native-window.ts'
import { watchInternet, type InternetStatus as NetworkStatus } from './internet-status.ts'
import { useChat } from '@/features/chat/chat-store.ts'
import { startAgentCompletion } from './agent-completion.ts'
import { ChatColumn } from '@/features/chat/ChatColumn.tsx'
import { useSettings } from '@/features/settings/store.ts'
import { useSetup } from '@/features/onboarding/store.ts'
import { useTour } from '@/features/tour/store.ts'
import { AgentsDock } from './AgentsDock.tsx'
import { Canvas } from './Canvas.tsx'
import { ChatBoundary } from './ChatBoundary.tsx'
import { ChatDim } from './ChatDim.tsx'
import { ChatHeader } from './ChatHeader.tsx'
import { ChatVeil } from './ChatVeil.tsx'
import { useWantedOnce } from './first-use.ts'
import { KeyHints } from './KeyHints.tsx'
import { useFrameKeys } from './keys.ts'
import { watchKeyboard } from './keyboard-watch.ts'
import { useView } from './view-store.ts'
import { watchGrids } from './grid-store.ts'
import { QuestionSheet } from '@/features/questions/QuestionSheet.tsx'
// The Mac's notifications start with the frame, and only when the shell has them (`037-notifications`).
import '@/features/notifications/live.ts'
// A window nobody looks at holds still (052, S9).
import './away.ts'
import { TiersLightbox } from '@/features/tiers/TiersLightbox.tsx'
import { NewHobkin } from '@/features/hobkins/NewHobkin.tsx'
import { NerdStatsPanel } from '@/features/settings/NerdStats.tsx'
import { useSplit } from '@/features/canvas-panel/use-board.ts'
import { VoiceOverlay } from '@/features/voice/VoiceOverlay.tsx'
import { useVoice } from '@/features/voice/store.ts'
import { lazyScreen } from './lazy-screen.ts'
import { UpdateNotice } from '@/features/update/UpdateNotice.tsx'

// The first-run setup and the tour after it: code and style nobody needs once the setup is done.
const FirstRunSetup = lazyScreen(() => import('@/features/onboarding/FirstRunSetup.tsx').then((module) => ({ default: module.FirstRunSetup })))

/**
 * The app's frame. There are two things on screen: the chat, which is the screen itself, and the canvas,
 * a panel floating over its right side. Projects and earlier conversations are not a pane. They veil the chat.
 */
export function Frame() {
  const conversationWidth = useView((view) => view.conversationWidth)
  const split = useSplit()
  const voiceOpen = useVoice((state) => state.open)
  const noPet = useSettings(state => state.pet === 'none')
  const movement = useSettings((state) => state.movement)
  const typeFace = useSettings((state) => state.typeFace)
  const fontSize = useSettings((state) => state.fontSize)
  const chatSide = useRef<HTMLDivElement | null>(null)
  useFrameKeys()
  useEffect(watchKeyboard, [])
  // Agents sharing the screen lose one that has left the list once the user has left them (091).
  useEffect(watchGrids, [])
  useEffect(() => startAgentCompletion({
    host: hostStore,
    notice: (content) => useChat.setState(({ local }) => ({ local: [...local, {
      id: `local:completion:${crypto.randomUUID()}`, role: 'notice', content, at: Date.now(),
    }] })),
  }), [])
  useEffect(() => {
    document.documentElement.dataset.motion = movement
  }, [movement])
  useEffect(() => {
    document.documentElement.dataset.type = typeFace
    document.documentElement.dataset.fontSize = fontSize
  }, [typeFace, fontSize])

  return (
    <MotionConfig reducedMotion={movement === 'still' ? 'always' : movement === 'lively' ? 'never' : 'user'}>
    {/* No background of its own: the page paints the one faded background, so the window's opacity is exactly the setting. */}
    <div className="flex h-full text-foreground">
      <div
        ref={chatSide}
        data-chat-side
        data-no-pet={noPet || undefined}
        className={`relative flex h-full shrink-0 flex-col${voiceOpen && !split ? ' z-40' : ''}`}
        style={{ width: conversationWidth }}
      >
        <ChatBoundary>
          <ChatHeader />
          <section aria-label="Conversation" className="relative flex min-h-0 flex-1 flex-col">
            <div className="min-h-0 flex-1">
              <ChatColumn />
            </div>
            <AgentsDock />
            <KeyHints />
            <ChatVeil />
          </section>
          <ChatDim side={chatSide} />
          {!split ? <VoiceOverlay topInset /> : null}
        </ChatBoundary>
      </div>
      <Canvas />
      <TiersLightbox />
      <NewHobkin />
      <NerdStatsPanel />
      <SetupLayer />
      <QuestionSheet />
      <UpdateNotice />
      <InternetStatus />
    </div>
    </MotionConfig>
  )
}

function InternetStatus() {
  const liveHost = useHost(state => state.link === 'open' && state.model === 'live')
  return liveHost ? <LiveInternetStatus /> : null
}

function LiveInternetStatus() {
  const [status, show] = useState<NetworkStatus>('clear')
  const monitor = useRef<ReturnType<typeof watchInternet> | null>(null)
  useEffect(() => {
    let phase: NetworkStatus = 'clear'
    const current = watchInternet(subscribeAgentRequestFailures, () => runCommand('system.internet'), status => { phase = status; show(status) })
    const unbind = bindOfflineWindow({status: () => phase, retry: current.retry})
    monitor.current = current
    return () => { unbind(); current.stop(); monitor.current = null }
  }, [])
  return status !== 'clear' ? (
    <p role="status" className="pointer-events-none fixed bottom-3 right-3 z-[60] rounded-full border border-[#555] bg-[#202020] px-3 py-1.5 text-xs text-[#ffda66]">
      {status === 'retrying' ? 'Internet is down, retrying silently…' : <>
        Internet check paused.{' '}
        <button type="button" className="pointer-events-auto underline" onClick={() => monitor.current?.retry()}>Retry</button>
      </>}
    </p>
  ) : null
}

/**
 * The first-run setup and the tour, mounted from the first time either opens. A window whose setup is done never
 * loads their code. On a first run the setup's cover is there from the first draw, so the app never shows before
 * the setup does.
 */
function SetupLayer() {
  const setupOpen = useSetup((state) => state.open)
  const firstRun = useSetup((state) => state.origin === 'first-run')
  const tourOpen = useTour((state) => state.open)
  const mounted = useWantedOnce(setupOpen || tourOpen)
  if (!mounted) return null

  return (
    <Suspense fallback={setupOpen && firstRun ? <SetupCover /> : null}>
      <FirstRunSetup />
    </Suspense>
  )
}

/** The setup's own cover, the window's background at the setup's layer, while the setup's code arrives. */
function SetupCover() {
  return createPortal(<div aria-hidden className="fixed inset-0 z-[45] bg-background" />, document.body)
}
