import { AnimatePresence, animate, motion, useMotionValue, type MotionValue, type Transition, type Variants } from 'motion/react'
import { Suspense, useEffect, useLayoutEffect, useRef, type ComponentType, type CSSProperties, type ReactNode } from 'react'
import { spring, stagger, tween } from '@/lib/motion.ts'
import { HomeScreen } from '@/features/home/HomeScreen.tsx'
import { DigestScreen } from '@/features/chat/DigestScreen.tsx'
import { ReportsScreen } from '@/features/reports/ReportsScreen.tsx'
import { RoutinesScreen } from '@/features/routines/RoutinesScreen.tsx'
import { SettingsScreen } from '@/features/settings/SettingsScreen.tsx'
import { useNeedsSignIn } from '@/features/signin/SignInGate.tsx'
import { useHasHost, useHost } from '@/lib/host/index.ts'
import { SignInScreen } from '@/features/signin/SignInScreen.tsx'
import { agentEntry, entryTransition } from '@/features/work/agent-entry.ts'
import { MainAgentScreen } from '@/features/main-agent/MainAgentScreen.tsx'
import { ChangeReviewScreen } from '@/features/work/ChangeReviewScreen.tsx'
import { WorkScreen } from '@/features/work/WorkScreen.tsx'
import { WorldScreen } from '@/features/work/WorldScreen.tsx'
import { YoloScreen } from '@/features/work/YoloScreen.tsx'
import { LudicrousScreen } from '@/features/work/LudicrousScreen.tsx'
import ProjectScreen from '@/features/project/ProjectScreen.tsx'
import { ProofScreen } from '@/features/proofs/ProofScreen.tsx'
import { ActionsScreen } from '@/features/actions/ActionsScreen.tsx'
import { CanvasPane } from '@/features/canvas-panel/CanvasPane.tsx'
import { CanvasScreen } from '@/features/canvas-panel/CanvasScreen.tsx'
import { useSplit, useSplitSizes } from '@/features/canvas-panel/use-board.ts'
import { useAgentBesideReview } from '@/features/review/agent/agent-store.ts'
import { useCanvasPlace } from '@/features/canvas-panel/use-place.ts'
import { HobkinScreen } from '@/features/hobkins/HobkinScreen.tsx'
import { useVoice } from '@/features/voice/store.ts'
import { NotWiredYet } from './NotWiredYet.tsx'
import { AgentDragLayer } from './AgentDragLayer.tsx'
import { Divider, GridCanvasDivider } from './Divider.tsx'
import { dragLeft, useDragEdge } from './drag-edge.ts'
import { useShownGrid } from './grid-store.ts'
import { columnsOf } from './grids.ts'
import { useKeptPlace } from './kept-place.ts'
import { keepAgentPreview } from './keep-agent.ts'
import { slidesIn, startPainted } from './painted-slides.ts'
import { ScreenBoundary } from './ScreenBoundary.tsx'
import { PAGE_TOP } from './screen-layout.ts'
import { SystemMonitor } from './SystemMonitor.tsx'
import { ScreenMenu } from './ScreenMenu.tsx'
import { useStill } from './still.ts'
import { partScreen, type PartScreen } from '@/integration/screens.ts'
import { mountedIntegrationContent } from './integration-window.ts'
import { lazyScreen } from './lazy-screen.ts'
import { type CoreScreenId, type ScreenId } from './screens.ts'
import { canvasGrowth, DIVIDER_WIDTH, pageInsetMove, useView, type ScreenMotion } from './view-store.ts'

// The menu's screens load with the frame. A screen loaded on demand slides in empty, and React shows it only once its
// fallback has been up for a while, so its content would appear in place after the slide instead of sliding in.
const IntegrationsScreen = lazyScreen(() => import('@/features/integrations/IntegrationsScreen.tsx').then((module) => ({ default: module.IntegrationsScreen })))
const SkillsScreen = lazyScreen(() => import('@/features/skills/SkillsScreen.tsx').then((module) => ({ default: module.SkillsScreen })))
const ExtensionsScreen = lazyScreen(() => import('@/features/extensions/ExtensionsScreen.tsx').then((module) => ({ default: module.ExtensionsScreen })))
const MemoryScreen = lazyScreen(() => import('@/features/memory/MemoryScreen.tsx').then((module) => ({ default: module.MemoryScreen })))
const ReviewScreen = lazyScreen(() => import('@/features/review/ReviewScreen.tsx').then((module) => ({ default: module.ReviewScreen })))

/**
 * Screens that so far can show only sample data. While a host is connected they are not drawn: the user's own
 * hobkin is never shown made-up data. Each leaves this list when it reads hobkin.
 */
const NOT_WIRED: ReadonlySet<ScreenId> = new Set<ScreenId>([])

/** A project's page, for the project the view has open. */
function OpenProjectPage() {
  const project = useView((view) => view.project)
  return <ProjectScreen slug={project ?? ''} />
}

/** Each canvas screen. A feature replaces its placeholder here when it is built. */
const SCREEN_VIEWS: Record<CoreScreenId, ComponentType> = {
  home: HomeScreen,
  reviews: ChangeReviewScreen,
  work: WorkScreen,
  world: WorldScreen,
  yolo: YoloScreen,
  ludicrous: LudicrousScreen,
  project: OpenProjectPage,
  proof: ProofScreen,
  routines: RoutinesScreen,
  reports: ReportsScreen,
  digest: DigestScreen,
  actions: ActionsScreen,
  integrations: IntegrationsScreen,
  skills: SkillsScreen,
  extensions: ExtensionsScreen,
  memory: MemoryScreen,
  agent: HobkinScreen,
  mind: MainAgentScreen,
  review: ReviewScreen,
  settings: SettingsScreen,
  canvas: CanvasScreen,
}

const PAGE_START = { '--page-top': `${PAGE_TOP}px` } as CSSProperties

const place = (x: number, y: number, scale: number) => `translateX(${x}%) translateY(${y}%) scale(${scale})`

/** Where a screen travels from and to, and whether it may travel at all: under Still it only fades. */
type Travel = ScreenMotion & { still: boolean; agent: boolean }

/**
 * A screen crosses the whole canvas. Along the menu it travels sideways, in the direction of its item.
 * Along the agents list it travels up and down, as the list does. The new one pushes the one leaving off the
 * canvas: both travel the full width together on one spring, so the eye follows them across, and a second key
 * press mid-flight simply retargets them.
 */
const travel: Variants = {
  enter: ({ axis, direction, still }: Travel) =>
    still ? { opacity: 0 } : { opacity: 1, transform: axis === 'x' ? place(direction * 100, 0, 1) : place(0, direction * 100, 1) },
  // Under Still a screen never travels, and one caught mid-travel when Still was chosen is set straight at once.
  center: ({ still, agent, resumed }: Travel) => ({
    opacity: 1,
    pointerEvents: 'auto',
    transform: place(0, 0, 1),
    transition: resumed ? { duration: 0 } : entryTransition(agent, still, { transform: still ? { duration: 0 } : spring.push, opacity: tween.enter }),
  }),
  exit: ({ axis, direction, still, agent, resumed }: Travel) => {
    if (resumed) return { opacity: 0, pointerEvents: 'none', transition: { duration: 0 } }
    return still
      ? { opacity: 0, transition: entryTransition(agent, still, { opacity: { duration: 0.2, ease: 'linear' } }) }
      : { transform: axis === 'x' ? place(-direction * 100, 0, 1) : place(0, -direction * 100, 1), transition: entryTransition(agent, still, { transform: spring.push }) }
  },
}

/**
 * The pieces of a screen land one after another as it travels in (Hero and Rise in Reveal.tsx), so they are seen
 * arriving with it. A screen that loads on demand mounts after its section has started, and its pieces would then
 * wait for an entrance that already happened and stay hidden. So every screen gets an entrance of its own, played
 * when the screen itself mounts.
 */
const arrive: Variants = {
  enter: {},
  center: { transition: { staggerChildren: stagger } },
}

/** Mount inside Suspense, once the destination's scroller exists. */
function ScreenContent({ screen, variants, resumed, integration, children }: { screen: ScreenId; variants: Variants; resumed?: boolean; integration?: PartScreen; children: ReactNode }) {
  const content = useRef<HTMLDivElement>(null)
  useKeptPlace(screen, content)
  useLayoutEffect(() => {
    const node = content.current
    if (!node || !integration) return
    mountedIntegrationContent.set(node, integration)
    return () => { mountedIntegrationContent.delete(node) }
  }, [integration])
  return <motion.div ref={content} data-ui-drive-content={screen} className="h-full" variants={variants} initial={resumed ? false : 'enter'} animate="center">{children}</motion.div>
}

/**
 * How the right side grows over the chat: on the screens' spring, as it always has. A durable hobkin's split forms on
 * that spring and undoes on the exit spring. Under Still it is set at once.
 */
function useGrowth(split: boolean, enteringAgent: boolean, still: boolean, move: ScreenMotion): Transition {
  const was = useRef({ split, move })
  const undoing = was.current.split && !split
  const resuming = move.resumed && was.current.move !== move
  useLayoutEffect(() => {
    was.current = { split, move }
  })
  if (still || resuming) return { duration: 0 }
  if (split) return spring.screen
  if (undoing) return spring.screenExit
  return entryTransition(enteringAgent, still, spring.screen)
}

/**
 * How far an agent's page is inset from the right, to give a durable hobkin's split canvas the room. The split forming or
 * undoing on the page moves it on the split's spring; arriving on the page, a resize or Still put it straight there. A
 * page on its way out keeps the width it had, as everything else on it does.
 */
function usePageInset(onPage: boolean, split: boolean, canvasWidth: number, still: boolean): MotionValue<number> {
  const inset = useMotionValue(split ? canvasWidth : 0)
  const was = useRef({ onPage, split, sent: split ? canvasWidth : 0 })
  // Checked on every draw, so a split the window missed does not leave the page wide.
  useLayoutEffect(() => {
    const before = was.current
    const move = pageInsetMove({ onPage, wasOnPage: before.onPage, split, wasSplit: before.split, sent: before.sent, canvasWidth, still })
    const target = split ? canvasWidth : 0
    was.current = { onPage, split, sent: move === 'leave' ? before.sent : target }
    if (move === 'jump') inset.jump(target)
    else if (move === 'travel') animate(inset, target, split ? spring.screen : spring.screenExit)
  })
  return inset
}

/**
 * The canvas: the right side of a two-sided app. It runs flush to the top, bottom and right of the window,
 * and its left edge, rounded and shadowed, is the one division, where it lies over the chat.
 * The screen menu floats over its top. A screen fills it edge to edge, so its content may pass under the menu.
 *
 * The main hobkin's canvas is a screen of its own here, `canvas` (040-canvas-board). A durable hobkin's canvas forms a
 * split with its page instead: the right side grows over the whole chat, the page takes the chat's place, and the
 * canvas slides in at the right side's usual width. The menu, the drag strip and the page's top-right control keep
 * their places over the canvas, on the same spring.
 */
export function Canvas() {
  useHost(state => state.reviewedScreens)
  const catalog = useHost(state => state.snapshotReady && state.link === 'open' ? state.integrationCatalog : null)
  const screen = useView((view) => view.screen)
  const motionOf = useView((view) => view.screenMotion)
  const openAgent = useView((view) => view.openAgent)
  const engaged = useView((view) => view.canvasEngaged)
  const engageCanvas = useView((view) => view.engageCanvas)
  const conversationWidth = useView((view) => view.conversationWidth)
  // Model setup replaces ordinary screens, but never the screens holding agent controls.
  const needsModel = useNeedsSignIn()
  const hasHost = useHasHost()
  const still = useStill()
  const enteringAgent = screen === 'agent' && !needsModel
  const travelOf: Travel = { ...motionOf, still, agent: enteringAgent }
  // Every agent has the same page, a durable hobkin's and a run's (034-durable-hobkins).
  const builtin = SCREEN_VIEWS[screen as CoreScreenId]
  const integration = builtin ? undefined : partScreen(screen)
  const page = builtin ?? integration?.component
  // Another window can pause a page we are on, or the trail can return to one that stopped.
  // Keep the route and its keyboard shortcuts in agreement with the fallback we draw.
  useLayoutEffect(() => {
    if (catalog && !page && useView.getState().screen === screen) useView.getState().openMenuScreen('work')
  }, [catalog, page, screen])
  const View = needsModel ? SignInScreen : page ?? WorkScreen
  const splitNow = useSplit()
  const split = needsModel ? null : splitNow
  const shownGrid = useShownGrid()
  const gridColumns = columnsOf(shownGrid)
  const multiColumnSplit = split !== null && gridColumns > 1
  // A review with its own agent open beside it covers the chat the way a split does: the agent takes the chat's place,
  // inside the review's screen, and the review the rest (086-review-rework).
  const besideReview = useAgentBesideReview() && !needsModel
  const splitting = split !== null || besideReview
  const sizes = useSplitSizes()
  const trail = useView((view) => view.trail)
  const voiceOpen = useVoice((state) => state.open)
  // Keep a Review side-by-side beside Voice Mode instead of sliding under the left voice pane.
  const grow = canvasGrowth({ screen, canvasEngaged: engaged && !voiceOpen, conversationWidth, trail, split: splitting })
  // The main canvas moves the view, unless the right side covers the chat right then.
  useCanvasPlace({ covered: grow > 0, split: split ? { owner: split.owner, revision: split.canvas.revision } : null })
  const growth = useGrowth(splitting, enteringAgent, still, motionOf)
  const pageInset = usePageInset(enteringAgent, split !== null, sizes.canvasWidth, still)
  // Single-column splits keep the floating menu over the wide right canvas; multi-column splits (e.g. 2 verticals + canvas = 3 screens) center it across the full window.
  const shift = splitting && !multiColumnSplit ? grow : 0
  const dragEdge = useDragEdge((state) => state.edge)
  // Each agent has a key of its own, which focus and the keys go by. The agents share one section, though: moving from
  // one agent to the next, a durable hobkin or a run, keeps the canvas and its controls in place, and only the agent's
  // own pieces change on it.
  // Each project's page is its own too, so going from one project to another travels.
  const project = useView((view) => view.project)
  const key = needsModel
    ? 'connect'
    : screen === 'agent'
      ? `agent:${openAgent}`
      : screen === 'project'
        ? `project:${project}`
        : screen
  const section = enteringAgent ? 'agent' : key
  // Motion makes both screens' slides in their own effects, which run before this one.
  const surface = useRef<HTMLDivElement>(null)
  useEffect(() => (surface.current ? startPainted(slidesIn(surface.current)) : undefined), [section])

  const pane = (
    <motion.main
      data-active-canvas-screen={key}
      className="@container pointer-events-auto relative flex min-w-0 flex-1 flex-col rounded-l-[26px] bg-surface shadow-float"
      // The canvas takes room from the chat by sliding its left edge over it. The chat itself does not move.
      initial={false}
      animate={{ marginLeft: DIVIDER_WIDTH - grow }}
      transition={growth}
      // A click in the canvas is as good as stepping into it with the keyboard.
      onPointerDown={engageCanvas}
      // A click on an agent previewed from the agents list keeps it open, before the list lets the keyboard go.
      onPointerDownCapture={keepAgentPreview}
    >
      {/* Keep the readings outside page transitions and clear of the menu and per-page controls. */}
      <SystemMonitor />
      <div className="relative min-h-0 flex-1">
        {/* The empty top of the canvas, around the menu, is a title bar: it drags the window and a double-click zooms it.
            It never starts a text selection, which the Mac window would paint as a band of the selection color. */}
        {/* The empty top is a window-drag title bar, but it must not cover the top-right controls (Nerd stats, close,
            Stop) that some screens place there, or it swallows their clicks. Leave that corner out of the drag region. */}
        <motion.div
          data-tauri-drag-region
          className="select-none-chrome absolute top-0 right-80 z-10 h-14"
          initial={false}
          animate={{ left: dragLeft(shift, dragEdge, besideReview) }}
          transition={growth}
        />
        {/* Keep the grip at the visible seam, above the panes, including when an agent's canvas covers the sidebar. */}
        {multiColumnSplit ? (
          <GridCanvasDivider columns={gridColumns} canvasWidth={sizes.canvasWidth} />
        ) : grow === 0 || split ? (
          <Divider style={{ right: split ? sizes.canvasWidth : '100%' }} />
        ) : null}
        {needsModel ? null : <ScreenMenu shift={shift} transition={growth} />}
        {/* Every page starts at the same height under the menu and the trail, whatever the menu shows (screen-layout.ts). */}
        {/* The right side itself: an agent's navigator opens over 95% of it (SubagentActivity.tsx). */}
        <div ref={surface} data-canvas-surface className="relative grid h-full overflow-hidden rounded-l-[26px]" style={PAGE_START}>
          {/* An agent's canvas in its split (single agent or grid), drawn before the screens. */}
          <AnimatePresence initial={false}>
            {split ? <CanvasPane key="split" split={split} width={sizes.canvasWidth} /> : null}
          </AnimatePresence>
          <AnimatePresence initial={false} custom={travelOf}>
            <motion.section
              key={section}
              custom={travelOf}
              variants={travel}
              initial={motionOf.resumed ? false : 'enter'}
              animate="center"
              exit="exit"
              tabIndex={-1}
              data-canvas-screen={key}
              // An agent's page narrows to the chat's place while a durable hobkin's canvas is open beside it.
              style={section === 'agent' ? { marginRight: pageInset } : undefined}
              className="relative col-start-1 row-start-1 min-h-0 min-w-0 overflow-hidden rounded-l-[26px] outline-none will-change-transform"
            >
              <ScreenBoundary of={key}>
                <Suspense fallback={null}>
                  <ScreenContent screen={screen} variants={enteringAgent ? { enter: {}, center: { transition: agentEntry(still) } } : arrive} resumed={motionOf.resumed} integration={needsModel || NOT_WIRED.has(screen) ? undefined : integration}>
                    {hasHost && !needsModel && NOT_WIRED.has(screen) ? <NotWiredYet screen={screen} /> : <View />}
                  </ScreenContent>
                </Suspense>
              </ScreenBoundary>
            </motion.section>
          </AnimatePresence>
          {/* An agent dragged onto an agent's page: where letting go lands (091-agents-in-a-grid). */}
          <AgentDragLayer />
        </div>
      </div>
    </motion.main>
  )

  // WebKit briefly painted the entire pane (menu included) at the window origin during fast scrolling.
  // Keep the composited layer at that origin and lay the pane out inside it. The padding must not catch chat clicks.
  return (
    <div className="pointer-events-none absolute inset-0 z-30 flex transform-gpu" style={{ paddingLeft: conversationWidth }}>
      {pane}
    </div>
  )
}
