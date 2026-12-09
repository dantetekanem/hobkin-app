import { nativeEntryMatches } from '@/features/agent-activity/saved-authority.ts'
import { ArrowDown } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useMemo } from 'react'
import { MAIN_ACTIVITY, type ActivityEntry } from '#shared/protocol/activity.ts'
import { handOffCanvasFocus } from '@/app/focus.ts'
import { Rise } from '@/app/Reveal.tsx'
import { holdStill, useStill } from '@/app/still.ts'
import { Hob } from '@/avatar/Hob.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { sampleLength } from '@/features/agent-activity/sample.ts'
import { stepsOf, type Step } from '@/features/agent-activity/steps.ts'
import { Arrivals } from '@/features/agent-activity/arrive.ts'
import { ShowStamps, Stamped } from '@/features/agent-activity/Stamp.tsx'
import { StepItem, stepHeight } from '@/features/agent-activity/StepView.tsx'
import { AgentLines } from '@/features/agent-activity/AgentLines.tsx'
import { SubagentActivity } from '@/features/teams/SubagentActivity.tsx'
import { lastStepTime, mainTimeOf, type EntryTime } from '@/features/agent-activity/use-agent-activity.ts'
import { useFollow } from '@/features/agent-activity/use-follow.ts'
import { useWindowedList, WindowedRows } from '@/features/agent-activity/windowed-list.tsx'
import { windowedSteps } from '@/features/agent-activity/windowed-place.ts'
import { turnStartedAt, doingNow as turnWord } from '@/features/chat/doing.ts'
import { useNow } from '@/features/chat/use-now.ts'
import { useHasHost, useHost, useWatchJob } from '@/lib/host/index.ts'
import { spring, tween } from '@/lib/motion.ts'
import { sampleTimeOf, useMainHead, useMainSteps, useSampleStart } from './main-steps.ts'
import { quietLine, quietSince } from './mind.ts'
import { SAMPLE_MAIN } from './sample.ts'

/** hobkin's own hue, as its helpers' faces take their colors from it. */
const HUE = 42

const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1)

/** The main agent's turn: the host's while one is connected, the sample's before. Its steps, helpers and lines are read by the parts that show them. */
function useMain() {
  // While the mind is open, the host sends the main agent's steps whole. Otherwise they come as their tail.
  useWatchJob(MAIN_ACTIVITY)
  const live = useHasHost()
  const hostedBusy = useHost((state) => state.snapshot.busy === true)
  const hostedWord = useHost((state) => turnWord(state.snapshot))
  const start = useSampleStart()
  const now = useNow(!live && Date.now() - start <= sampleLength(SAMPLE_MAIN), 500)
  const playing = now - start < sampleLength(SAMPLE_MAIN)
  const turnStart = useHost((state) => turnStartedAt(state.snapshot))
  return {
    live,
    timeOf: live ? mainTimeOf : sampleTimeOf,
    turnStart: live ? turnStart : null,
    busy: live ? hostedBusy : playing,
    word: live ? hostedWord : playing ? 'thinking' : null,
    cwd: live ? undefined : SAMPLE_MAIN.cwd,
  }
}

/**
 * Hobkin's mind: its main agent, the one the chat talks to, as it works right now (Command+J). Its steps read as an
 * agent's do, at the newest unless the user scrolls up. The chat stays usable beside it. The steps and the tasks line
 * read the steps themselves, so a step draws the header only when its count or the face changes.
 */
export function MainAgentScreen() {
  const still = useStill()
  const { live, timeOf, turnStart, busy, word, cwd } = useMain()
  const head = useMainHead()
  const steps = head?.steps ?? 0
  const status = busy ? `${capital(word ?? 'thinking')}${steps ? ` · ${steps === 1 ? '1 step' : `${steps} steps`}` : ''}` : 'Waiting for your next message'

  return (
    <div className="relative flex h-full flex-col">
      <Rise className="flex items-center gap-3 px-[10%] pt-(--page-top) pb-2">
        <Hob mood={busy ? (head?.mood ?? 'thinking') : 'idle'} size={48} still={still} />
        <div className="min-w-0 flex-1">
          <h2 className="font-heading text-[20px] font-semibold tracking-[-0.022em]">Hobkin's mind</h2>
          <p className="truncate text-[13px] text-muted-foreground">{status}</p>
        </div>
        {head?.any ? (
          <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
            <Kbd>⌃O</Kbd>
            opens every block
          </span>
        ) : null}
      </Rise>
      {/* Outside the steps' scroller, so they stay in sight as the steps scroll, and their lists open over them. Every
          agent's page has the same lines. */}
      <AgentLines agentId={MAIN_ACTIVITY} hue={HUE} className="mx-[10%]" />
      {head === null ? (
        <Blank>Hobkin's mind needs hobkin to restart once: the running hobkin is older than this view and does not send its main agent's steps.</Blank>
      ) : !head.any ? (
        <Blank>{busy ? `${capital(word ?? 'thinking')}. Its steps draw here as it works.` : 'No steps yet. They draw here as hobkin works on your next message.'}</Blank>
      ) : (
        <Exchange timeOf={timeOf} turnStart={turnStart} ended={!busy} cwd={cwd} word={busy && head.thinking ? (word ?? 'thinking') : null} sample={!live} />
      )}
      {/* Its helpers at the page's foot, where an agent's input has them (046). The chat is its input, so no key opens them here. */}
      <SubagentActivity agentId={MAIN_ACTIVITY} hue={HUE} name="hobkin" keys={false} className="mx-[10%] shrink-0 pb-4" />
    </div>
  )
}

/**
 * Between steps the mind says what hobkin is doing and, from two seconds on, how long it has been quiet: since its last
 * step, or since its turn began when that came later (mind.ts), as an agent's canvas counts its Thinking.
 */
function Quiet({ word, entries, timeOf, turnStart }: { word: string; entries: readonly ActivityEntry[]; timeOf: (id: string) => EntryTime | undefined; turnStart: number | null }) {
  const lastStep = useMemo(() => lastStepTime(entries, timeOf), [entries, timeOf])
  const since = quietSince(lastStep, turnStart)
  const now = useNow(since !== undefined, 1000)
  return (
    <li className="pl-2.5 text-[13px] text-muted-foreground tabular-nums">
      {/* It is now, so its place in the times' column is empty. */}
      <Stamped line="note">
        <span className="flex items-center gap-2">
          <span className="aa-running size-1.5 rounded-full bg-current" aria-hidden="true" />
          {quietLine(word, since, now)}
        </span>
      </Stamped>
    </li>
  )
}

function Blank({ children }: { children: string }) {
  return <p className="mx-auto mt-[18vh] max-w-[46ch] px-6 text-center text-[15px] leading-relaxed text-muted-foreground">{children}</p>
}

const NO_ENTRIES: readonly ActivityEntry[] = []

interface ExchangeProps {
  timeOf: (id: string) => EntryTime | undefined
  turnStart: number | null
  ended: boolean
  cwd?: string
  word: string | null
  sample: boolean
}

/**
 * The main agent's steps, top to bottom, drawn as an agent's canvas draws them, each with when it happened in a column
 * at its left. It opens at the newest and stays there as steps arrive, unless the user scrolled up to read, and then
 * offers the way back down. A keyboard handed to the mind lands here, so the arrows, Page keys, Home and End read it.
 * With the switch `hobkin:windowed-steps` on, only the steps in view and a view's height around them are drawn, and it
 * opens where it was left (windowed-list.tsx); otherwise every step it holds.
 */
function Exchange(props: ExchangeProps) {
  return windowedSteps() ? <WindowedExchange {...props} /> : <WholeExchange {...props} />
}

function WholeExchange({ timeOf, turnStart, ended, cwd, word, sample }: ExchangeProps) {
  const still = useStill()
  const scroll = useFollow()
  const entries = useMainSteps() ?? NO_ENTRIES
  // The tasks line above the steps is where task calls show.
  const steps = useMemo(() => stepsOf(entries, { ended, cwd, tasksOnLine: true }), [entries, ended, cwd])
  useEffect(() => (scroll.scroller.current ? handOffCanvasFocus(scroll.scroller.current) : undefined), [scroll.scroller])

  return (
    // Keep the top fade mask and entrance transform on a non-scrolling wrapper so WebKit scrolls a clean unmasked layer.
    <motion.div
      className="relative flex min-h-0 flex-1 flex-col [mask-image:linear-gradient(to_bottom,transparent,black_20px)]"
      initial={holdStill({ opacity: 0, transform: 'translateY(24px)' }, still)}
      animate={holdStill({ opacity: 1, transform: 'translateY(0px)', transition: { transform: spring.rise, opacity: { duration: 0.24, delay: 0.06 } } }, still)}
    >
      <div
        ref={scroll.scroller}
        onScroll={scroll.onScroll}
        tabIndex={-1}
        className="scroll-quiet relative flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-[10%] outline-none"
      >
        <ol ref={scroll.content} aria-label="What hobkin has done" className="mt-auto flex flex-col gap-3 pt-2 pb-10">
          <ShowStamps>
            {/* The steps drawn with the mind are simply there. Later ones arrive, and nothing leaves with a motion. */}
            <Arrivals>
              {steps.map((step) => (
                <StepItem key={step.key} step={step} timeOf={timeOf} ended={ended} />
              ))}
            </Arrivals>
            {word ? <Quiet word={word} entries={entries} timeOf={timeOf} turnStart={turnStart} /> : null}
          </ShowStamps>
          {sample ? <li className="self-center text-[12px] text-muted-foreground">Sample activity. With a host this is hobkin's own main agent, as it works.</li> : null}
        </ol>
        <ToNewest pinned={scroll.pinned} onJump={scroll.jumpToLatest} still={still} />
      </div>
    </motion.div>
  )
}

/** The way back down to the newest step, while the user reads further up. */
function ToNewest({ pinned, onJump, still }: { pinned: boolean; onJump: () => void; still: boolean }) {
  return (
    <div className="pointer-events-none sticky bottom-4 z-10 flex h-0 justify-center">
      <AnimatePresence>
        {pinned ? null : (
          <motion.button
            type="button"
            data-agent-newest
            onClick={onJump}
            initial={holdStill({ opacity: 0, transform: 'translateY(10px) scale(0.96)' }, still)}
            animate={holdStill({ opacity: 1, transform: 'translateY(0px) scale(1)', transition: spring.alive }, still)}
            exit={holdStill({ opacity: 0, transform: 'translateY(10px) scale(0.96)', transition: tween.exit }, still)}
            className="pointer-events-auto absolute bottom-0 flex h-8 items-center gap-1.5 rounded-full border border-border bg-card pr-1.5 pl-3 text-[12px] font-medium shadow-panel transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2"
          >
            <ArrowDown className="size-3.5" aria-hidden="true" />
            Newest
            <Kbd>End</Kbd>
          </motion.button>
        )}
      </AnimatePresence>
    </div>
  )
}

const stepKey = (step: Step) => step.key
/** The list's own gap and padding: `gap-3 pt-2 pb-10`. */
const SPACING = { gap: 12, top: 8, bottom: 40 }

/** The main agent's steps drawn windowed: only those in view and a view's height around them, each where it would be. */
function WindowedExchange({ timeOf, turnStart, ended, cwd, word, sample }: ExchangeProps) {
  const still = useStill()
  const entries = useMainSteps() ?? NO_ENTRIES
  // The tasks line above the steps is where task calls show.
  const steps = useMemo(() => stepsOf(entries, { ended, cwd, tasksOnLine: true }), [entries, ended, cwd])
  const list = useWindowedList({ name: MAIN_ACTIVITY, rows: steps, keyOf: stepKey, estimate: stepHeight, spacing: SPACING, activityIdentity: (step, run, id) => run === MAIN_ACTIVITY && step.entries.some(entry => nativeEntryMatches(run, entry, id)) })
  const { scroll } = list
  useEffect(() => (scroll.scroller.current ? handOffCanvasFocus(scroll.scroller.current) : undefined), [scroll.scroller])
  const draw = useCallback((step: Step) => <StepItem step={step} timeOf={timeOf} ended={ended} />, [timeOf, ended])

  return (
    // Keep the top fade mask and entrance transform on a non-scrolling wrapper so WebKit scrolls a clean unmasked layer.
    <motion.div
      className="relative flex min-h-0 flex-1 flex-col [mask-image:linear-gradient(to_bottom,transparent,black_20px)]"
      initial={holdStill({ opacity: 0, transform: 'translateY(24px)' }, still)}
      animate={holdStill({ opacity: 1, transform: 'translateY(0px)', transition: { transform: spring.rise, opacity: { duration: 0.24, delay: 0.06 } } }, still)}
    >
      <div
        ref={scroll.scroller}
        onScroll={scroll.onScroll}
        tabIndex={-1}
        // WebKit anchors no scroll here today; one that will must not move the view a second time (windowed-list.tsx).
        className="scroll-quiet relative flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto px-[10%] outline-none [overflow-anchor:none]"
      >
        <ol ref={scroll.content} aria-label="What hobkin has done" className="mt-auto flex flex-col gap-3 pt-2 pb-10">
          <ShowStamps>
            {/* The steps drawn with the mind are simply there. A step new to it arrives, and one scrolled back to does not. */}
            <WindowedRows list={list} draw={draw} />
            {word ? <Quiet word={word} entries={entries} timeOf={timeOf} turnStart={turnStart} /> : null}
          </ShowStamps>
          {sample ? <li className="self-center text-[12px] text-muted-foreground">Sample activity. With a host this is hobkin's own main agent, as it works.</li> : null}
        </ol>
        <ToNewest pinned={scroll.pinned} onJump={scroll.jumpToLatest} still={still} />
      </div>
    </motion.div>
  )
}
