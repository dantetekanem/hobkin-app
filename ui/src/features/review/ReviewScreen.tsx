import { exactReadHead } from './review-journey-drive.ts'
import { ReactFlowProvider } from '@xyflow/react'
import { AnimatePresence, MotionConfig, useMotionValueEvent } from 'motion/react'
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import type { ReviewNotes } from '#shared/review/status.ts'
import type { Review, ReviewSource } from '#shared/review/types.ts'
import type { Verdict } from '#shared/review/verdict.ts'
import { subscribeClock } from '@/lib/clock.ts'
import { hostStore, runCommand, useHost } from '@/lib/host/index.ts'
import { questionsToDiscuss } from '#shared/review/verdict.ts'
import { AgentSide } from './agent/AgentPane.tsx'
import { agentShownFor, useReviewAgent } from './agent/agent-store.ts'
import { createReviewLoader, waitsForReview, type ReviewLoader } from './loader.ts'
import { Preparing, PreparingGraph } from './Preparing.tsx'
import { RunCard } from './preparing/RunCard.tsx'
import { sampleLanding } from './preparing/sample-landing.ts'
import { sampleHost } from './preparing/sample-run.ts'
import { ReviewLoad } from './ReviewLoad.ts'
import { isSamplePull } from './sample/pull-id.ts'
import { useShownReview } from './shown-review.ts'
import { escapeReview, reviewTakesEscape } from './entry.ts'
import { handOffCanvasFocus, hearStrayKeys, takeKeyboardIfNowhere } from '@/app/focus.ts'
import { Hero, Rise } from '@/app/Reveal.tsx'
import { DIVIDER_WIDTH, useView } from '@/app/view-store.ts'
import { Hob } from '@/avatar/Hob.tsx'
import { Button } from '@/components/ui/button.tsx'
import { GitHubSetup } from '@/features/onboarding/GitHubSetup.tsx'
import { githubFailureLine } from '#shared/review/github-setup.ts'
import { Dock, Notice } from './Chrome.tsx'
import { CodePanel, panelKey } from './code/CodePanel.tsx'
import { useStory } from '@/features/work/story-store.ts'
import { useStoryGone } from '@/features/work/use-story-waiting.ts'
import { useSettings } from '@/features/settings/store.ts'
import { DevTools } from './dev/DevTools.tsx'
import { useDev } from './dev/dev.ts'
import { CodeView, codeViewKey } from './diff/CodeView.tsx'
import { EntranceContext } from './graph/entrance.tsx'
import { planEntrance, type EntrancePlan } from './graph/entrance-plan.ts'
import { Finder } from './graph/Finder.tsx'
import { Graph } from './graph/Graph.tsx'
import { WireCard } from './graph/WireCard.tsx'
import { inProofPanel, keyOwner, listsKeys, openReviewActions, opensAgent, pressKey } from './keys.ts'
import { Actions } from './panel/Actions.tsx'
import { showsBrief } from './panel/brief.ts'
import { differentRange } from './panel/investigate.ts'
import { LAYER_EVENT } from './panel/StackStrip.tsx'
import { StackCorner } from './StackCorner.tsx'
import { focusStackButton } from './stack-start.ts'
import { discussWaiting, type AskCommand } from './panel/ask.ts'
import { DescriptionPanel, type DescriptionCommand } from './panel/DescriptionPanel.tsx'
import { celebrate } from './panel/Celebration.tsx'
import { STEPS_STRIP, StepsPanel, stepsPanelWidth, type PanelChrome } from './panel/StepsPanel.tsx'
import { Shortcuts } from './Shortcuts.tsx'
import './review.css'
import { sampleSource, SAMPLE_REVIEWS } from './source.ts'
import { createReviewSuggestions, type ReviewSuggestionsStore } from './suggested-comments.ts'
import { flushReviewMemory, reviewMemory, StageProvider, useReduced, useReviewMemory, useSession } from './state/context.tsx'
import { memoryKey } from './state/memory.ts'
import { followCursor, shownPlaces } from './state/cursor.ts'
import { isDuplicateVoiceCursor, registerActiveReviewSession } from './state/live-session.ts'
import { leaveReview } from './state/leave.ts'
import { placeOf, resumedCamera } from './state/place.ts'
import { codeShare, LOOK_KEY } from './state/look.ts'
import { createSession } from './state/session.ts'
import { REVIEW_COVER, type Size } from './story/camera.ts'
import { Outline } from './outline/Outline.tsx'
import { proofFrom, ProofBeside, type ProofKeys } from './proof/ProofBeside.tsx'
import { MODE_KEYS } from './story/mode.ts'
import { StoryLayer } from './story/StoryLayer.tsx'
import { useCamera } from './story/useCamera.ts'
import { useGraphCut, useReviewSlide } from './useReviewSlide.ts'
import { afterVerdict, matchesAgentAction, verdictKind, type VerdictCommands, type VerdictOutcome } from './verdict.ts'

/** Below this zoom a card shows only its name, large. */
const FAR = 0.6
/** Below this one a zone's heading is larger again, so the zones of a large review still read as a map. */
const FARTHER = 0.36

/** The places Hobkin pointed to (`review.show`) that this window has shown, so each is shown once. */
const shown = shownPlaces(storageOrNull())
function storageOrNull(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

/** Runs host commands, and refuses once another host has taken the place of the one `home` names. */
function commandsOnHost(home: string | null | undefined, epoch?: number): typeof runCommand {
  return (name, ...args) => {
    const now = hostStore.getState()
    if (now.home !== home || (epoch !== undefined && now.epoch !== epoch)) return Promise.reject(new Error('The connected host changed. Reopen this review.'))
    return runCommand(name, ...args)
  }
}

/**
 * A hot update that runs this file again, as one to the session's code does, starts the stage again, so an open review
 * never holds a session made by code that is gone. Each run of the file has its own mark; a built app has none.
 */
const CODE = import.meta.hot ? Math.random().toString(36).slice(2, 8) : ''

/** The switch's keys, either case: Code, Free Roam and Story. */
const SWITCH_KEYS = new Set([LOOK_KEY, MODE_KEYS.roam, MODE_KEYS.story].flatMap((key) => [key, key.toLowerCase()]))

/**
 * Change Review's canvas screen. This file is the entry the frame mounts.
 * Specs: 005-review-model, 006-review-graph, 007-review-story, 008-review-code, 032-change-review.
 */
export function ReviewScreen() {
  const reviewId = useShownReview()
  const reduced = useReduced()
  const closeReview = useView((view) => view.closeReview)
  const home = useHost((state) => state.home)
  const live = Boolean(home) && !SAMPLE_REVIEWS.includes(reviewId ?? 'sample')
  // Leaving the review for the list, an Escape or another screen without a verdict ends the story (spec 064).
  const onReview = useView((view) => view.screen === 'review')
  useEffect(() => () => useStory.getState().left(reviewId ?? ''), [reviewId, onReview])
  const loader = useMemo(() => {
    const id = reviewId ?? 'sample'
    const scope = live ? `host:${home}` : 'sample'
    // With no host, a sample pull request is prepared by a made-up host, so its preparation and rebuilds can be seen,
    // and the sample finished change lands through one, so its refresh and its merge can be seen. Their notes stay the
    // window's own. A live review's commands are only ever the connected host's.
    const windowNotes = (review: Review): ReviewNotes => {
      const saved = reviewMemory.getState().of({ ...review, memoryScope: scope } as Review)
      return { entries: saved.notes, draft: saved.draft }
    }
    const landing = sampleLanding(id, live, sampleSource, windowNotes)
    const exactHead = live ? exactReadHead(home, id) : undefined
    const source = live
      ? { command: commandsOnHost(home, exactHead ? hostStore.getState().epoch : undefined) }
      : isSamplePull(id)
        ? { command: sampleHost(id, sampleSource, windowNotes) }
        : landing
          ? { command: landing }
          : { sample: sampleSource }
    // It loads for the look Settings › Reviews chose; the review on screen tells it the look it is in (spec 071).
    return createReviewLoader({ id, exactHead, scope, memory: reviewMemory, look: useSettings.getState().reviewView, ...source })
  }, [reviewId, home, live])

  useEffect(() => {
    // The outgoing screen may still draw during a seat change; it must not open a loader for that new seat.
    if (useView.getState().screen !== 'review') return
    let disposed = false
    let pending = false
    const tick = () => {
      if (disposed || pending) return
      if (live && hostStore.getState().link !== 'open') return
      pending = true
      void loader.tick().finally(() => { pending = false })
    }
    void loader.load()
    // While it is being prepared it is loaded again. Once open, the host is asked how it stands: whether the change
    // moved on, where Hobkin moved the view, and whether Hobkin left notes. A pull request waiting for "Start AI
    // review" is left alone.
    const stopClock = subscribeClock(1000, tick)
    return () => { disposed = true; stopClock(); loader.dispose() }
  }, [loader, live])

  // The verdict and the messages to Hobkin go to the same host the review came from, and nowhere once another host has
  // taken its place. The sample finished change's verdict goes to its made-up host, so it can be seen to land.
  const verdict = useMemo<VerdictCommands | null>(() => (live ? commandsOnHost(home) : sampleLanding(reviewId ?? 'sample', live, sampleSource)), [home, live, reviewId])
  const ask = useMemo<AskCommand | null>(() => (live ? commandsOnHost(home) : null), [home, live])
  // A pull request's description beside the panel asks the same host for its brief and its pictures (spec 086).
  const describe = useMemo<DescriptionCommand | null>(() => (live ? commandsOnHost(home) : null), [home, live])
  // Keep exclusions across the graph's snapshot remounts, but not across loaders/workspaces or comparisons.
  const suggestions = useMemo(createReviewSuggestions, [loader])
  useLayoutEffect(() => {
    const sync = ({ review, assessment, preparation }: ReturnType<ReviewLoader['getState']>) => {
      if (review) suggestions.sync(review, assessment, live && verdict ? preparation : null)
    }
    const unsubscribe = loader.subscribe(sync)
    sync(loader.getState())
    return unsubscribe
  }, [loader, live, verdict, suggestions])

  // The review's own agent, beside it on the left at the chat's place, while the user has it open (086-review-rework).
  const agentShown = useReviewAgent((state) => live && agentShownFor(reviewId, state.agents))
  const besideWidth = useView((view) => view.conversationWidth) + DIVIDER_WIDTH

  // One stage for each review, at its commit: another review, or the same one prepared again at a new commit, starts
  // again, with its entrance when it has not been opened before. A newer copy of the one on screen, as when its change
  // review lands or it is built again at the same commit, is taken in where it is (`adopt`). The code look waits only for
  // the graph and its files, which ask no model, so it says it is opening the review rather than how a review runs.
  return (
    <div className="flex h-full" data-ui-drive-selection={live ? reviewId : undefined} data-ui-drive-entity-kind={live ? "review" : undefined} data-ui-drive-entity-id={live ? reviewId : undefined}>
      <AgentSide
        review={reviewId}
        shown={agentShown}
        width={besideWidth}
        onBack={backToReview}
        onRetry={() => {
          if (reviewId && ask) void useReviewAgent.getState().discuss(reviewId, ask)
        }}
      />
      <div className="relative h-full min-w-0 flex-1" data-rv-motion={!reduced}>
        <ReviewLoad loader={loader} renderReview={(review) => (
          <ReactFlowProvider key={`${memoryKey(review)}${CODE}`}>
            <Stage review={review} source={loader.source} loader={loader} live={live} close={closeReview} verdict={verdict} ask={ask} describe={describe} suggestions={suggestions} />
          </ReactFlowProvider>
        )} renderGitHubFailure={live ? (problem, look) => {
          const retry = look === 'code' ? 'Open diff again' : 'Review again'
          return <ReviewWaiting status="error" reason={githubFailureLine(problem, retry)} closeReview={closeReview} recovery={
            <>
              <GitHubSetup />
              <Button size="sm" onClick={() => void loader.refresh()}>{retry}</Button>
            </>
          } />
        } : undefined} renderWaiting={(status, reason, look) => status === 'awaiting' || (status === 'preparing' && look === 'graph')
          ? <Preparing loader={loader} closeReview={closeReview} merge={live && reviewId && verdict ? { id: reviewId, command: verdict } : undefined} />
          : <ReviewWaiting status={status} reason={reason} closeReview={closeReview} />} renderRun={() => <RunCard loader={loader} />} renderBeside={(review, preparation, action) => <StackCorner review={review} preparation={preparation} live={live} action={action} />} />
      </div>
    </div>
  )
}

/** Gives the keyboard back to the review on screen, as the agent beside it does on Escape and ⌘D. */
function backToReview() {
  document.querySelector<HTMLElement>('[data-rv-root]')?.focus({ preventScroll: true })
}

/**
 * Puts the keyboard in the talk box of the review's agent, once it is drawn: the agent's page comes in after the host
 * answers, so it is looked for over the next frames, for at most two seconds.
 */
function focusAgentBox(review: string) {
  const until = performance.now() + 2000
  const look = () => {
    const view = useView.getState()
    if (view.screen !== 'review' || view.openReview !== review || !useReviewAgent.getState().of(review).open) return
    const box = document.querySelector<HTMLElement>('[data-review-agent] [data-agent-input]')
    if (box) return box.focus({ preventScroll: true })
    if (performance.now() < until) requestAnimationFrame(look)
  }
  look()
}

function ReviewWaiting({ status, reason, closeReview, recovery }: { status: string; reason: string | null; closeReview: () => void; recovery?: React.ReactNode }) {
  const failed = status === 'refused' || status === 'error'
  return (
    <div className="grid h-full place-items-center p-8 pt-20">
      <div className="flex max-w-md flex-col items-center gap-4 text-center">
        <Hero>
          <Hob mood={failed ? 'confused' : 'searching'} size={112} stage="var(--card)" />
        </Hero>
        <Rise>
          <p className="font-heading text-[20px] font-semibold tracking-[-0.02em]">{failed ? 'This review cannot be shown' : 'Opening the review'}</p>
        </Rise>
        {failed ? (
          <>
            <Rise>
              <p className="text-[15px] text-pretty text-muted-foreground">{reason}</p>
            </Rise>
            <Rise>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {recovery}
                <Button variant="outline" onClick={closeReview}>Close</Button>
              </div>
            </Rise>
          </>
        ) : null}
      </div>
    </div>
  )
}

/**
 * The review panel, with how the review stands as the host says it. Only the panel follows each status: one that
 * changes every second while a change review runs draws the panel again, not the graph and the rest of the stage.
 */
function Panel({ canvas, loader, live, close, verdict, ask, landed, brief, preparing }: {
  canvas: Size
  brief: boolean
  preparing: boolean
  loader: ReviewLoader
  live: boolean
  close: () => void
  verdict: VerdictCommands | null
  ask: AskCommand | null
  landed: PanelChrome['landed']
}) {
  const preparation = useStore(loader, (state) => state.preparation)
  const assessment = useStore(loader, (state) => state.assessment)
  // While the review's agent is open beside it, the panel tucks to its strip and gives the graph the room (spec 086).
  const reviewId = useSession((session) => session.review.id)
  const tucked = useReviewAgent((state) => live && state.agents[reviewId]?.open === true)
  const chrome = useMemo<PanelChrome>(
    () => ({ live, preparation, preparing, assessment, rebuild: () => void loader.refresh(), close, verdict, saveNotes: loader.saveNotes, ask, landed, tucked }),
    [live, preparation, preparing, assessment, loader, close, verdict, ask, landed, tucked],
  )
  return <StepsPanel canvas={canvas} chrome={chrome} brief={brief} />
}

/**
 * The verdict along the code view's bottom line (spec 071): the panel's own choices, in a row, for the code view has no
 * panel. What a choice will do shows over the line, as the panel's foot shows it under its choices.
 */
function CodeVerdict({ loader, live, verdict, ask, landed }: {
  loader: ReviewLoader
  live: boolean
  verdict: VerdictCommands | null
  ask: AskCommand | null
  landed: PanelChrome['landed']
}) {
  const review = useSession((session) => session.review)
  const notes = useSession((session) => session.notes)
  const status = useStore(loader, (state) => state.preparation)
  return <Actions layout="line" review={review} notes={notes} live={live} verdict={verdict} saveNotes={loader.saveNotes} status={status} rebuild={() => void loader.refresh()} ask={ask} {...(landed ? { landed } : {})} />
}

/** The open review. It draws again for what it shows, not each time the loader around it hears from the host. */
const Stage = memo(function Stage({ review, source, loader, live, close: closeReview, verdict, ask, describe, suggestions }: {
  review: Review
  source: ReviewSource
  loader: ReviewLoader
  live: boolean
  close: (endDiscussion?: boolean) => void
  verdict: VerdictCommands | null
  ask: AskCommand | null
  describe: DescriptionCommand | null
  suggestions: ReviewSuggestionsStore
}) {
  const root = useRef<HTMLDivElement>(null)
  // Where the reviewer was when they left this review, at this commit, for a proof, the code or another page (spec 053).
  // Closing the review forgets it, so a review closed and opened again starts from its first step.
  const [placeKey] = useState(() => memoryKey(review))
  const [kept] = useState(() => placeOf(placeKey))
  const closing = useRef(false)
  const close = useMemo(
    () => (endDiscussion = true) => {
      closing.current = true
      closeReview(endDiscussion)
    },
    [closeReview],
  )
  const [shortcuts, setShortcutsOpen] = useState(false)
  const shortcutOpen = useRef(false)
  const shortcutPrior = useRef<HTMLElement|null>(null)
  const shortcutRestore = useRef(false)
  const setShortcuts = useMemo(()=>(open:boolean)=>{
    if(shortcutOpen.current===open)return
    if(open){
      const active=root.current?.ownerDocument.activeElement
      shortcutPrior.current=active instanceof HTMLElement && active!==document.body ? active : root.current
      shortcutRestore.current=false
    }else shortcutRestore.current=true
    shortcutOpen.current=open
    setShortcutsOpen(open)
  },[])
  useLayoutEffect(()=>{
    if(!shortcuts&&shortcutRestore.current){
      const prior=shortcutPrior.current
      if(prior?.isConnected)prior.focus({preventScroll:true})
      else root.current?.focus({preventScroll:true})
    }
  },[shortcuts])
  const proofKeys = useRef<ProofKeys | null>(null)
  const assessment = useStore(loader, (state) => state.assessment)
  const historical = useStore(loader, (state) => differentRange(review, state.preparation))

  // Once the host took a verdict the review closes: a merged change with "Merged!", any other with a short confirmation,
  // even a change an agent brings up to date first. A verdict that lands after the reviewer has left this review closes
  // nothing that is open now.
  const here = useRef(true)
  useEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  // A story goes on to its next review once a verdict closed this one, with no click (spec 064).
  const gone = useStoryGone(live)
  const goneNow = useRef(gone)
  goneNow.current = gone
  const landed = useMemo(
    () => async (done: VerdictOutcome, message: string, mergeWaiting?: boolean) => {
      // A handoff returns the keyboard to the screen that opened the review, even during a review story.
      const handedOver = done === 'handed-over'
      if (!handedOver) useStory.getState().landed(review.id)
      // A verdict ends the review for now, and with it the review's agent: the host ends it, and its place beside the
      // review closes (the user, 2026-12-03: "if i merge, or approve, or request changes ... we should close the agent").
      if (!handedOver) useReviewAgent.getState().setOpen(review.id, false)
      const closed = await afterVerdict(done, message, {
        kind: verdictKind(review.id),
        ...(mergeWaiting ? { mergeWaiting } : {}),
        here: () => {
          const view = useView.getState()
          return here.current && view.screen === 'review' && (!live || view.openReview === review.id)
        },
        close: () => here.current && close(false),
        celebrate: (kind, words) => celebrate({ kind, message: words }),
        status: loader.look,
      })
      if (!closed || handedOver) return
      const next = useStory.getState().next((id) => goneNow.current(id))
      if (next) useView.getState().openReviewFor(next)
    },
    [close, loader, review.id, live],
  )
  // Agent-originated verdicts land through the same panel path. Do not replay a result on mount or close a newer commit.
  useEffect(() => hostStore.subscribe((state, before) => {
    const action = state.reviewAction
    const view = useView.getState()
    if (action === before.reviewAction || !matchesAgentAction(action, review, live) || !here.current || view.screen !== 'review' || view.openReview !== review.id) return
    void landed(action.verdict, action.message, action.mergeWaiting)
  }), [landed, review, live])
  const graph = useRef<HTMLDivElement>(null)
  const camera = useCamera()
  const reduced = useReduced()
  const treatment = useDev((dev) => dev.treatment)
  // A review opens in the look Settings › Reviews chose, or in the one it was left in for another page (spec 071), with
  // its graph reading the way Settings says (spec 006). An open review turns at once when that changes.
  const [session] = useState(() => createSession(review, reviewMemory, kept, { look: useSettings.getState().reviewView, flow: useSettings.getState().reviewGraphFlow }))
  const flow = useSettings((settings) => settings.reviewGraphFlow)
  useEffect(() => session.getState().setFlow(flow), [flow, session])
  const look = useStore(session, (state) => state.look)
  // The loader follows the look, before it is drawn: the graph look starts the change review the code look did not ask
  // for, and shows its progress in place of the bare graph until it is ready (spec 071).
  useLayoutEffect(() => void loader.setLook(look), [loader, look])
  const waiting = useStore(loader, waitsForReview)
  const opening = useStore(session, showsBrief)
  const brief = opening && !waiting
  useEffect(() => session.connect(), [session])
  // The reviewer's memory is written at most once a second, and at once when the review closes or the window goes. A
  // review left for another page keeps its place, to come back to.
  useEffect(() => {
    addEventListener('pagehide', flushReviewMemory)
    return () => {
      removeEventListener('pagehide', flushReviewMemory)
      leaveReview({
        session,
        memory: { flush: flushReviewMemory },
        key: placeKey,
        closed: closing.current,
        camera: camera.current(),
      })
    }
  }, [camera, placeKey, session])
  // A newer copy of this review, as when its change review lands, is taken in where the reviewer is.
  useLayoutEffect(() => session.getState().adopt(review), [review, session])
  // Hobkin moves the reviewer's view through the host, to a step or a node. A place it pointed to before the review was
  // opened is shown too: a review opened from Work, Home, a report or the chat lands where Hobkin said. Each place once.
  // Read alone, so a status that says more of something else draws nothing here.
  const cursor = useStore(loader, useShallow((state) => state.preparation?.cursor))
  const place = `${(review as Review & { memoryScope?: string }).memoryScope ?? ''}:${review.id}`
  useEffect(
    () => registerActiveReviewSession({ reviewId: review.id, session, place, shown, camera, workspaceEpoch:hostStore.getState().epoch,workspaceRoot:()=>root.current,setShortcuts,shortcutPrior:()=>shortcutPrior.current,shortcutFocusRestored:()=>Boolean(shortcutRestore.current&&shortcutPrior.current?.isConnected&&shortcutPrior.current.ownerDocument.activeElement===shortcutPrior.current),workspaceReady:()=>{
      const now=loader.getState(),head=session.getState().review.change.head
      return live&&root.current?.isConnected===true&&now.status==='ready'&&!waitsForReview(now)&&now.preparation?.state==='ready'&&!now.preparation.stale&&!now.preparation.landing&&now.preparation.head===head&&Boolean(now.assessment||exactReadHead(hostStore.getState().home,review.id)===head)
    } }),
    [place, review.id, session, camera, loader, live, setShortcuts],
  )
  useEffect(() => {
    if (cursor && isDuplicateVoiceCursor(place, cursor)) {
      shown.mark(place, cursor.at)
      return
    }
    void followCursor(session, shown, place, cursor)
  }, [cursor, place, session])

  const [canvas, setCanvas] = useState<Size>({ width: 0, height: 0 })
  const [windowHeight, setWindowHeight] = useState(() => innerHeight)
  const code = useStore(session, (state) => state.code ? state.nodeOf.get(state.code) : null)
  const stepsOpen = useStore(session, (state) => state.panelOpen)
  const share = useReviewMemory((memory) => memory.panelShare)
  const panelHeight = code ? Math.round(codeShare(share, code) * windowHeight) : 0

  // The frame grows and shrinks the canvas on a spring, so the size is watched, never assumed.
  useLayoutEffect(() => {
    const element = root.current
    if (!element) return
    const measure = () => {
      // offsetWidth, not the bounding box: the screen arrives scaled, and the layout size is the true one.
      const size = { width: element.offsetWidth, height: element.offsetHeight }
      camera.setCanvas(size, REVIEW_COVER)
      setCanvas((before) => (before.width === size.width && before.height === size.height ? before : size))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    const onResize = () => setWindowHeight(innerHeight)
    addEventListener('resize', onResize)
    return () => {
      observer.disconnect()
      removeEventListener('resize', onResize)
    }
  }, [camera])

  // The entrance plays the first time a review is opened. After that its nodes are simply there.
  const [entrance, setEntrance] = useState<EntrancePlan | null>(() => {
    if (brief || reduced || reviewMemory.getState().of(review).opened) return null
    const view = session.getState().view
    return planEntrance(view.nodes, view.edges, view.flow)
  })
  useEffect(() => {
    // session.connect records the visit whether or not an entrance plays.
    if (!entrance) return
    const done = setTimeout(() => setEntrance(null), (entrance.total + 0.8) * 1000)
    return () => clearTimeout(done)
  }, [entrance])

  // From far away the cards show only their names. Set on the root, so no card draws again for it. Decided by where the
  // camera lands, once as each move starts, or by the reviewer's own hand, so it never flips while the graph moves (the
  // user, 2026-12-03: "the graphs are still doing weird jumps").
  useMotionValueEvent(camera.landing, 'change', (zoom) => {
    const element = root.current
    if (!element) return
    const far = String(zoom < FAR)
    const farther = String(zoom < FARTHER)
    if (element.dataset.far !== far) element.dataset.far = far
    if (element.dataset.farther !== farther) element.dataset.farther = farther
  })

  // Backing resolution follows the visible scale, unlike the card labels above. Restoring full
  // resolution while every node is still on screen stalls the start of a move out of the map.
  const mapScale = useRef(false)
  useMotionValueEvent(camera.viewport, 'change', ({ zoom }) => {
    const small = zoom < FARTHER
    if (small === mapScale.current || !root.current) return
    mapScale.current = small
    root.current.dataset.mapScale = String(small)
  })

  // Code sits to the left of the graph. Never keep a second stage and its keyboard
  // handlers alive. Within the graph the camera and reader handle their own travel.
  useReviewSlide(root, look === 'graph' && waiting ? 'preparing' : look, look === 'code' ? 0 : 1, reduced)
  useGraphCut(graph, session, reduced)

  // When the review becomes ready, and when its AI review lands and what held the keyboard may have gone with the old
  // story, the review takes the keyboard when it is nowhere, now and once more next frame, never from typing.
  useEffect(() => {
    const element = root.current
    if (!element) return
    takeKeyboardIfNowhere(element)
    const frame = requestAnimationFrame(() => takeKeyboardIfNowhere(element))
    return () => cancelAnimationFrame(frame)
  }, [assessment, brief])

  // ⌘D, the panel's Discuss and Submit's "Discuss with the agent" (`rv-discuss`): the questions that wait go to the
  // review's agent, which opens beside the review, and the keyboard goes to its talk box. With nothing waiting and the
  // agent already beside the review, only the keyboard moves. A sample review has no agent.
  // The host says which Hobkin is the review's agent, and whether it ended, so the window knows it after a reload too.
  const hostAgent = useStore(loader, useShallow((state) => state.preparation?.agent ?? null))
  useEffect(() => {
    if (hostAgent) useReviewAgent.getState().know(review.id, hostAgent.hobkin)
  }, [hostAgent, review.id])
  const discuss = useRef(async () => {})
  discuss.current = async () => {
    if (!ask) return
    const agent = useReviewAgent.getState().of(review.id)
    const waiting = questionsToDiscuss(reviewMemory.getState().notesOf(review)).length
    // An agent that ended, as a verdict or End ends one, is reopened by the host, with its history.
    if (agent.open && agent.hobkin && waiting === 0 && !hostAgent?.ended) return focusAgentBox(review.id)
    await discussWaiting(session, reviewMemory, ask)
    focusAgentBox(review.id)
  }
  useEffect(() => {
    const element = root.current
    if (!element) return
    const onDiscuss = () => void discuss.current()
    element.addEventListener('rv-discuss', onDiscuss)
    return () => element.removeEventListener('rv-discuss', onDiscuss)
  }, [])

  // The frame hands the keyboard to the screen's section. The review takes it from there, so its keys work.
  useEffect(() => {
    const element = root.current
    if (!element) return
    const releaseFocus = handOffCanvasFocus(element)

    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement
      // The shortcut sheet owns its navigation and dismissal; no graph or verdict key can pass through it.
      if(shortcutOpen.current)return
      // With the keyboard in the proof beside the review, its keys are its own, but those the review shares (`keyOwner`).
      const typing = target.closest('input, textarea, select, [contenteditable="true"]') != null
      const heard = { key: event.key, shift: event.shiftKey, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, typing }
      if (keyOwner(heard, inProofPanel(target)) === 'proof') return
      // ⌘/ shows every key of the review, and hides them again (⌘? too, where the Mac's Help menu lets it through).
      if (!event.defaultPrevented && listsKeys(heard)) {
        setShortcuts(!shortcutOpen.current)
        event.preventDefault()
        return
      }
      // ⌘D: the review's agent, with the questions that wait, and the keyboard in its talk box (086-review-rework).
      if (!event.defaultPrevented && opensAgent(heard)) {
        event.preventDefault()
        if (!event.repeat) void discuss.current()
        return
      }
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.isComposing) return
      if (event.key === 'Escape') {
        // A field leaves itself and keeps its words (the review's input, the finder), and a dialog, a menu or a list
        // closes itself. Neither ever closes the review.
        if (!reviewTakesEscape(target)) return
        let left = false
        escapeReview(
          session.getState(),
          () => {
            left = true
            closing.current = true
            useView.getState().closeReview()
          },
          // In the code view, a selection of several lines goes back to the cursor's line first.
          () => codeViewKey({ key: 'Escape', shift: false, alt: false }),
        )
        // Whatever closed may have held the keyboard, such as the code panel. It stays in the review.
        if (!left && !element.contains(document.activeElement)) element.focus({ preventScroll: true })
        event.preventDefault()
        return
      }
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return
      // A focused button is pressed by Enter and Space, as buttons are.
      if ((event.key === 'Enter' || event.key === ' ') && target.closest('button, a, summary, [role="button"]')) return
      // While the graph look waits for its change review there is no graph to walk, and no input to write in: only the
      // switch's keys work (spec 071), so nothing happens out of sight.
      if (session.getState().look === 'graph' && waitsForReview(loader.getState()) && !SWITCH_KEYS.has(event.key)) return
      // Inside the code and the description, Up and Down scroll it.
      if (target.closest('[data-rv-code], [data-rv-description], [data-rv-reader]') && ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(event.key) && !event.shiftKey) return
      const steps = element.querySelector<HTMLElement>('[data-rv-steps]')
      const inSteps = steps?.contains(target) ?? false
      // Inside the panel, Up and Down are its own.
      if (inSteps && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && !event.shiftKey) return
      // A key pressed in the code that closes it, as Enter does, gives the keyboard back to the review, where it was before.
      const inCode = target.closest('[data-rv-panel]') != null
      const used = pressKey(session.getState(), { key: event.key, shift: event.shiftKey, alt: event.altKey }, {
        panelKey,
        // The code view's own keys, while it is the look (spec 071).
        codeKey: codeViewKey,
        // \ hides the panel, or brings it back. The panel does it, and keeps the keyboard where it belongs.
        toggleSteps: () => steps?.dispatchEvent(new Event('rv-toggle')),
        // Shift+S puts the keyboard on "Make it a stack" in the corner beside "Refresh review", when the change has one. A key held down only repeats.
        focusStack: () => {
          if (!event.repeat) focusStackButton(element.closest('[data-rv-load]'))
        },
        // { and } go to the layer under and over, in a review that is a layer of a stack. The strip in the panel does it; a key held down only repeats.
        moveLayer: (direction) => {
          if (!event.repeat) steps?.querySelector('[data-rv-layers]')?.dispatchEvent(new CustomEvent(LAYER_EVENT, { detail: direction }))
        },
        // S opens Submit over the review, from the verdict in the panel's foot or along the code view's line, which hears
        // `rv-submit` (`panel/Actions.tsx`). A key held down only repeats.
        submit: () => {
          if (!event.repeat) openReviewActions(element)
        },
        // A and M open Submit on their choice, which shows what it will do: the same key, Enter or a second click there
        // within ten seconds does it. A key held down only repeats: it never gives that second press.
        verdict: (kind: Verdict) => {
          if (!event.repeat) element.querySelector('[data-rv-submit]')?.dispatchEvent(new CustomEvent('rv-submit', { detail: kind }))
        },
        // T opens the proof beside the review, or closes it, and Shift+T opens its full page (`proof/ProofBeside.tsx`). A
        // key held down only repeats: it never opens and closes it again and again.
        proofKey: (shift) => {
          if (!event.repeat) proofKeys.current?.press(shift, proofFrom(document.activeElement))
        },
      })
      if (used) event.preventDefault()
      if (inCode && session.getState().code == null) element.focus({ preventScroll: true })
    }
    element.addEventListener('keydown', onKeyDown)
    // A key pressed with the keyboard fallen to the page, as when what held it was drawn again, is the review's too.
    const releaseStrays = hearStrayKeys(element, onKeyDown)
    return () => {
      releaseFocus()
      releaseStrays()
      element.removeEventListener('keydown', onKeyDown)
    }
  }, [loader, placeKey, session])

  const stage = useMemo(() => ({ session, source, camera, suggestions }), [camera, session, source, suggestions])
  // What the review's panel leaves of the canvas, at the right: the dock's room, and the proof's.
  // The code view has no panel: it takes the whole width, and what centers on what the panel leaves, as the finder, centers on it all.
  const panelRoom = look === 'code' ? 0 : stepsOpen ? stepsPanelWidth(canvas.width) : STEPS_STRIP
  useEffect(() => {
    if (look === 'code') camera.side.jump(0)
  }, [camera, look])
  // The outline floats over the graph (086-review-rework): it never takes room from it.
  const room = canvas.width - panelRoom
  // The camera a review left for another page comes back to is for the graph's first showing. Once the code view has been
  // shown, the graph frames where the story is when it comes back.
  const [resume, setResume] = useState(() => resumedCamera(kept, session.getState().resumed))
  useEffect(() => {
    if (look === 'code' || brief) setResume(null)
  }, [look, brief])

  return (
    <StageProvider value={stage}>
      <MotionConfig reducedMotion={reduced ? 'always' : 'never'}>
        <EntranceContext.Provider value={entrance}>
          <div ref={root} tabIndex={-1} className="rv" data-reduced={reduced} data-treatment={treatment} data-far="false" data-farther="false" data-entrance={entrance?.quiet ? 'quiet' : undefined} data-rv-root data-digest-loaded-review={live && !waiting ? review.id : undefined} data-digest-loaded-head={live && !waiting ? review.change.head : undefined}>
            {/* Graph or Code (spec 071): the graph with its story, outline, dock and code panel, or the code view, which
                has its own line at the bottom with the switch, the input under the lines and the review's short words.
                While the graph waits for its change review, the progress of that review shows in its place. */}
            {look === 'graph' && waiting ? (
              <PreparingGraph loader={loader} closeReview={close} />
            ) : look === 'graph' ? (
              <>
                <div ref={graph} className="rv-graph absolute inset-0" inert={brief}>
                  <Graph />
                </div>
                <StoryLayer opening={brief} canvas={canvas} panelHeight={panelHeight} historical={historical} units={assessment?.units?.units} blind={assessment?.blind?.check ?? null} ask={ask} resume={resume} />
                <Outline panelHeight={panelHeight} />
                <DescriptionPanel canvas={canvas.width} room={room} command={describe} />
                <WireCard />
              </>
            ) : (
              <CodeView ask={ask} units={assessment?.units?.units} verdict={<CodeVerdict loader={loader} live={live} verdict={verdict} ask={ask} landed={landed} />} />
            )}
            <Finder />
            {look === 'graph' && !waiting ? (
              <>
                <Notice />
                <Dock room={room} ask={ask} units={assessment?.units?.units} brief={brief} />
              </>
            ) : null}
            {/* The review's panel is the graph's: the code view is the code alone, with the verdict along its line (the user, 2026-11-25). */}
            {look === 'graph' ? <Panel canvas={canvas} loader={loader} preparing={waiting} live={live} close={close} verdict={verdict} ask={ask} landed={landed} brief={brief} /> : null}
            {look === 'graph' ? <CodePanel height={panelHeight} windowHeight={windowHeight} units={assessment?.units?.units} ask={ask} /> : null}
            <ProofBeside canvas={canvas.width} room={room} root={root} keys={proofKeys} />
            <AnimatePresence initial={false}>
              {shortcuts ? <Shortcuts key="shortcuts" onClose={() => setShortcuts(false)} /> : null}
            </AnimatePresence>
            {import.meta.env.DEV ? <DevTools onReplay={() => setEntrance(planEntrance(session.getState().view.nodes, session.getState().view.edges, session.getState().view.flow))} /> : null}
          </div>
        </EntranceContext.Provider>
      </MotionConfig>
    </StageProvider>
  )
})
