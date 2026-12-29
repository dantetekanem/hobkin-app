import { MotionConfig } from 'motion/react'
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { hostStore, runCommand, subscribeAgentRequestFailures } from '@/lib/host/client.ts'
import { useHost } from '@/lib/host/hooks.ts'
import { bindOfflineWindow } from './native-window.ts'
import { watchInternet, type InternetStatus as NetworkStatus } from './internet-status.ts'
import { useChat } from '@/features/chat/chat-store.ts'
import { startAgentCompletion } from './agent-completion.ts'
import { ChatColumn } from '@/features/chat/ChatColumn.tsx'
import { watchPresentationAttributes } from './window-presentation.ts'
import { useSettings } from '@/features/settings/store.ts'
import { useSetup } from '@/features/onboarding/store.ts'
import { useTour } from '@/features/tour/store.ts'
import { AgentsDock } from './AgentsDock.tsx'
import { Canvas } from './Canvas.tsx'
import { ChatBoundary } from './ChatBoundary.tsx'
import { ChatDim } from './ChatDim.tsx'
import { sidebarLayout } from './chat-back.ts'
import { ChatHeader } from './ChatHeader.tsx'
import { ChatVeil } from './ChatVeil.tsx'
import { useWantedOnce } from './first-use.ts'
import { KeyHints } from './KeyHints.tsx'
import { useFrameKeys } from './keys.ts'
import { watchKeyboard } from './keyboard-watch.ts'
import { DIVIDER_WIDTH, useView } from './view-store.ts'
import { reviewAgentWidth } from './drag-edge.ts'
import { watchGrids } from './grid-store.ts'
import { QuestionSheet } from '@/features/questions/QuestionSheet.tsx'
// The Mac's notifications start with the frame, and only when the shell has them (`037-notifications`).
import '@/features/notifications/live.ts'
// A window nobody looks at holds still (052, S9).
import './away.ts'
import { TiersLightbox } from '@/features/tiers/TiersLightbox.tsx'
import { NewHobkin } from '@/features/hobkins/NewHobkin.tsx'
import { NerdStatsPanel } from '@/features/settings/NerdStats.tsx'
import { MAIN_CANVAS } from '#shared/protocol/canvas.ts'
import { useBoard, useBoardWidth, useSplit } from '@/features/canvas-panel/use-board.ts'
import { watchSplitOwner } from '@/features/canvas-panel/controls.ts'
import { BackgroundDictation } from '@/features/voice/DictationButton.tsx'
import { RemoteVoiceBanner } from '@/features/voice/RemoteVoiceBanner.tsx'
import { VoiceOverlay, VoicePaneContext } from '@/features/voice/VoiceOverlay.tsx'
import { useAgentBesideReview } from '@/features/review/agent/agent-store.ts'
import { useNeedsSignIn } from '@/features/signin/SignInGate.tsx'
import { restoreVoiceAfterReload, useVoice } from '@/features/voice/store.ts'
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
  const screen = useView(view => view.screen)
  const trail = useView(view => view.trail)
  const canvasEngaged = useView(view => view.canvasEngaged)
  const needsModel = useNeedsSignIn()
  const splitNow = useSplit()
  const split = needsModel ? null : splitNow
  const main = useBoard(screen === 'canvas' ? MAIN_CANVAS : null)
  const besideReview = useAgentBesideReview() && !needsModel
  const review = useView((view) => view.openReview)
  const pageOwner = split ? `split:${split.owner}` : besideReview ? `review:${review}` : null
  const pageWidth = conversationWidth + DIVIDER_WIDTH
  const browserWidths = useView(view => view.browserWidths)
  const [seat, setSeat] = useState<{ owner: string | null; node: HTMLDivElement } | null>(null)
  // Motion retains exiting pages. Only the active owner can offer a seat, and a late cleanup cannot clear its successor.
  const attach = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    const next = { owner: pageOwner, node }
    setSeat(next)
    return () => setSeat(current => current === next ? null : current)
  }, [pageOwner])
  const voicePane = useMemo(() => ({ owner: pageOwner, ref: attach }), [pageOwner, attach])
  const voiceOpen = useVoice((state) => state.open)
  const windowWidth = useBoardWidth()
  const { grow, strip, back, underPage, availableWidth, chatWidth, mainBrowser } = sidebarLayout({
    screen, trail, canvasEngaged, conversationWidth, browserWidths, windowWidth, voiceOpen, needsModel, besideReview, canvas: split?.canvas ?? main,
  })
  const fallbackWidth = !pageOwner ? chatWidth : besideReview ? reviewAgentWidth(pageWidth) : pageWidth
  const noPet = useSettings(state => state.pet === 'none')
  const movement = useSettings((state) => state.movement)
  const chatSide = useRef<HTMLDivElement | null>(null)
  const attachChatSide = useCallback((node: HTMLDivElement | null) => {
    chatSide.current = node
    if (!pageOwner) return attach(node)
  }, [pageOwner, attach])
  useFrameKeys()
  useEffect(watchKeyboard, [])
  // Agents sharing the screen lose one that has left the list once the user has left them (091).
  useEffect(watchGrids, [])
  // Retain the active split canvas owner across grid combines and focus moves (GridCanvasSplit.tla).
  useEffect(watchSplitOwner, [])
  useEffect(() => startAgentCompletion({
    host: hostStore,
    notice: (content) => useChat.setState(({ local }) => ({ local: [...local, {
      id: `local:completion:${crypto.randomUUID()}`, role: 'notice', content, at: Date.now(),
    }] })),
  }), [])
  useEffect(watchPresentationAttributes, [])
  useEffect(() => { restoreVoiceAfterReload() }, [])
  // WebKit can programmatically scroll the document root when focusing an offscreen animated overlay.
  // Keep the app shell pinned at (0, 0) so the header and traffic lights can never shift offscreen.
  useEffect(() => {
    const pinTop = () => {
      if (window.scrollX !== 0 || window.scrollY !== 0) window.scrollTo(0, 0)
      if (document.documentElement.scrollTop !== 0) document.documentElement.scrollTop = 0
      if (document.body.scrollTop !== 0) document.body.scrollTop = 0
      const root = document.getElementById('root')
      if (root && root.scrollTop !== 0) root.scrollTop = 0
    }
    pinTop()
    window.addEventListener('scroll', pinTop, { passive: true })
    return () => window.removeEventListener('scroll', pinTop)
  }, [])

  return (
    <MotionConfig reducedMotion={movement === 'still' ? 'always' : movement === 'lively' ? 'never' : 'user'}>
    {/* No background of its own: the page paints the one faded background, so the window's opacity is exactly the setting. */}
    <div className="relative flex h-full text-foreground">
      <div
        ref={attachChatSide}
        data-chat-side
        data-under-page={underPage}
        data-no-pet={noPet || undefined}
        className={`relative flex h-full shrink-0 flex-col${voiceOpen && !pageOwner ? ' z-40' : ''}`}
        // Clip the chat itself: translucent pages must not reveal the transcript behind them.
        style={{ width: chatWidth, clipPath: strip === null ? undefined : `inset(0 calc(100% - ${strip}px) 0 0)` }}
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
          <ChatDim side={chatSide} growth={grow} dim={back === 'dim'} agentBrowser={underPage === 'browser'} />
        </ChatBoundary>
      </div>
      <VoicePaneContext.Provider value={voicePane}>
        <Canvas split={split} besideReview={besideReview} needsModel={needsModel} grow={grow} availableWidth={availableWidth} chatWidth={chatWidth} mainBrowser={mainBrowser} />
      </VoicePaneContext.Provider>
      {/* One logical sheet: move its DOM to the active pane, retaining its draft and controls across navigation. */}
      <VoiceOverlay topInset mount={seat?.owner === pageOwner ? seat.node : undefined} fallbackWidth={fallbackWidth} />
      <BackgroundDictation mainCovered={pageOwner !== null || strip !== null} />
      <RemoteVoiceBanner />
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
