import { Globe, Presentation } from 'lucide-react'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { AgentContext, ConversationMeta } from '#shared/protocol/context.ts'
import { AgentModelLine } from '@/app/AgentModelChoice.tsx'
import type { RunningAgent } from '@/app/running-agents.ts'
import { AGENT_PAGE_TOP } from '@/app/screen-layout.ts'
import { holdStill, useStill } from '@/app/still.ts'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { endingOf, pressEndOf, takeBackEnd, useEnding } from '@/features/work/end-agent.ts'
import { spring, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { ContextMeter } from './ContextMeter.tsx'
import { useGoing } from './going.ts'
import { usePane } from './pane.ts'

/**
 * The parts every agent's page shares (`034-durable-hobkins`, `021-agent-rendering`): a run's and a durable hobkin's
 * pages are one page, and only what each shows in them is its own.
 */

/** The split's spring: it forms on the screens' spring and undoes on their exit spring. */
export const splitSpring = (split: boolean) => (split ? spring.screen : spring.screenExit)

/**
 * The page's side gutter, set as `--page-gutter` on the whole page (`HobkinScreen.tsx`) and read by its header, lines,
 * conversation and talk box: a tenth of the page each side, or in the split, where the page takes the chat's place and
 * width, the chat's own 16px. Each is one calc of both units, so it travels from one to the other on the split's spring.
 */
export const pageGutter = (split: boolean) => (split ? 'calc(0% + 16px)' : 'calc(10% + 0px)')

const RISE_IN = {
  initial: { opacity: 0, transform: 'translateY(22px) scale(0.96)' },
  animate: { opacity: 1, transform: 'translateY(0px) scale(1)', transition: { transform: spring.rise, opacity: tween.enter } },
} as const

/**
 * One agent's own pieces on its page: its header, its lines and its conversation. Moving to another agent, the next
 * one's fade in over these as these fade out, and the ones leaving take no keyboard and no pointer. Leaving the agent
 * screen, they go with it as they are (`going.ts`).
 */
export function PartFrame({ children, identity }: { children: ReactNode; identity?: { agent: string; createdAt: string; epoch: string } }) {
  const present = useIsPresent()
  const going = useGoing()
  return (
    <motion.div
      className="absolute inset-0 flex flex-col"
      data-hobkin-agent={identity?.agent}
      data-hobkin-creation={identity?.createdAt}
      data-hobkin-owner-epoch={identity?.epoch}
      inert={!present}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1, transition: tween.enter }}
      exit={going}
    >
      {children}
    </motion.div>
  )
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * The name's box. A durable hobkin's name is a button whose padding shows on hover, and a run's name, which cannot be
 * renamed, sits in the same box: the two pages' names, the line under them and the rows below stand at the same pixels.
 */
const NAME_BOX = 'truncate rounded-lg px-2 py-0.5 -mx-2 text-left'

interface PageHeaderProps {
  /** The agent, by the window's id for it: End and Control+X go by it. */
  agentId: string
  split: boolean
  /** Its face, 48 pixels. */
  face: ReactNode
  title: string
  /** A durable hobkin is renamed in place: the name is a button that opens a field. Its own command, which throws when refused. */
  rename?: { max: number; send: (title: string) => Promise<void> }
  agent?: RunningAgent
  externalWorker?: string
  /** End is drawn while the agent is there to end; `false` draws it off, as for a run the host cannot force stop now. */
  end: { ready: boolean; why: string } | null
  /** What the last stop of its turn did, in the host's words. */
  status?: string | null
  /** How full its context is, shown left of End (`083-context-meter`). Nothing shows without one. */
  context?: AgentContext | null
  /** Conversation size and start/end time shown in the context tooltip. */
  conversation?: ConversationMeta | null
  conversationControl?: ReactNode
}

/**
 * Its face, its name, the line under it, how full its context is, and End, which asks once. Control+X presses End too (`end-agent.ts`), so the
 * key and the button share the ask: a durable hobkin ends, a run is force stopped.
 *
 * Its top leaves room for the floating menu above it. In the split the menu is over the canvas and the page is where the
 * chat is, so it leaves room for the window's own buttons and a drag strip instead.
 */
export function PageHeader({ agentId, split, face, title, rename, agent, externalWorker, end, status = null, context = null, conversation = null, conversationControl }: PageHeaderProps) {
  const still = useStill()
  // A page sharing the screen starts its header where its place on it leaves room (`091-agents-in-a-grid`).
  const pane = usePane()
  const top = pane ? pane.headerTop : split ? 56 : AGENT_PAGE_TOP
  const [naming, setNaming] = useState<string | null>(null)
  const [renamed, setRenamed] = useState<string | null>(null)
  const ending = useEnding((store) => endingOf(store, agentId))
  const endProblem = useEnding((store) => (store.agent === agentId ? store.problem : null))
  const [renameProblem, setProblem] = useState<string | null>(null)
  const problem = endProblem ?? renameProblem
  const nameButton = useRef<HTMLButtonElement | null>(null)
  // Leaving the page takes the ask back, as it always has.
  useEffect(() => () => takeBackEnd(agentId, false), [agentId])
  /** The name being typed, read once: Enter and the blur as the field goes must not both send it. */
  const draft = useRef<string | null>(null)
  const shownTitle = renamed !== null && renamed !== title ? renamed : title

  const beginRename = (current: string) => {
    draft.current = current
    setNaming(current)
  }

  const stopRenaming = () => {
    draft.current = null
    setNaming(null)
    requestAnimationFrame(() => nameButton.current?.focus({ preventScroll: true }))
  }

  const sendRename = async () => {
    if (draft.current === null || !rename) return
    const next = draft.current.trim()
    stopRenaming()
    if (!next || next === title) return
    setProblem(null)
    setRenamed(next)
    try {
      await rename.send(next)
    } catch (error) {
      setRenamed(null)
      setProblem(message(error))
    }
  }

  const pressEnd = () => {
    setProblem(null)
    pressEndOf(agentId)
  }
  const stopAsking = () => takeBackEnd(agentId, true)
  const asking = end !== null && ending !== 'no'

  return (
    <motion.div
      className="flex flex-col gap-2 px-[var(--page-gutter,10%)] pb-3"
      initial={{ ...holdStill(RISE_IN.initial, still), paddingTop: top }}
      animate={{
        ...holdStill(RISE_IN.animate, still),
        paddingTop: top,
        transition: { ...RISE_IN.animate.transition, paddingTop: still ? { duration: 0 } : splitSpring(split) },
      }}
    >
      <div className="flex items-center gap-3">
        {pane ? (
          // Sharing the screen, the face is a handle: dragged onto another page, it moves the page beside it or swaps the two.
          <span
            data-pane-handle
            title="Drag onto another page to move it"
            className="shrink-0 cursor-grab touch-none active:cursor-grabbing"
            onPointerDown={pane.onHandleDown}
            onMouseDown={(event) => event.preventDefault()}
          >
            {face}
          </span>
        ) : (
          face
        )}
        <div className="min-w-0 flex-1">
          {naming !== null && rename ? (
            <input
              autoFocus
              aria-label="Name"
              value={naming}
              maxLength={rename.max}
              onChange={(event) => {
                draft.current = event.target.value
                setNaming(event.target.value)
              }}
              onBlur={() => void sendRename()}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void sendRename()
                } else if (event.key === 'Escape') {
                  // The rename is let go, and the screen stays.
                  event.preventDefault()
                  stopRenaming()
                }
              }}
              className="w-full rounded-lg bg-surface-2 px-2 py-0.5 font-heading text-[20px] font-semibold tracking-[-0.022em] outline-none select-text"
            />
          ) : (
            <h2 className="truncate font-heading text-[20px] font-semibold tracking-[-0.022em]">
              {rename ? (
                <button
                  ref={nameButton}
                  type="button"
                  title="Rename"
                  onClick={() => beginRename(shownTitle)}
                  // In the split, where the page has the chat's width, a long name is cut only at the end of its room:
                  // the padding its hover shows passes the edge instead of taking room from the name.
                  className={cn(NAME_BOX, 'transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2', split ? 'max-w-[calc(100%+1rem)]' : 'max-w-full')}
                >
                  {shownTitle}
                </button>
              ) : (
                <span className={cn(NAME_BOX, 'block max-w-full')}>{shownTitle}</span>
              )}
            </h2>
          )}
          {agent ? (
            <p className="truncate text-[13px] text-muted-foreground">
              <AgentModelLine agent={agent} />
            </p>
          ) : null}
        </div>
        {externalWorker && (
          <Tooltip>
            <TooltipTrigger
              render={<span tabIndex={0} className="shrink-0 cursor-default rounded-full bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring" />}
              aria-label={`External compute: ${externalWorker}`}
            >
              External
            </TooltipTrigger>
            <TooltipContent side="bottom">Running on {externalWorker}</TooltipContent>
          </Tooltip>
        )}
        <ContextMeter context={context} conversation={conversation} />
        {pane?.canvas ? (
          <button
            type="button"
            data-pane-canvas={agentId}
            data-pane-canvas-showing={pane.canvas.showing ? 'true' : undefined}
            title={
              pane.canvas.showing
                ? `Using the ${pane.canvas.kind === 'drawing' ? 'canvas' : 'browser'} on the right`
                : `Show this agent's ${pane.canvas.kind === 'drawing' ? 'canvas' : 'browser'} on the right`
            }
            onMouseDown={(event) => event.preventDefault()}
            onClick={pane.canvas.open}
            style={
              pane.canvas.showing && agent
                ? {
                    backgroundColor: `oklch(var(--agent-l, 0.62) 0.11 ${agent.hue} / 0.15)`,
                    borderColor: `oklch(var(--agent-l, 0.62) 0.11 ${agent.hue} / 0.42)`,
                  }
                : undefined
            }
            className={cn(
              'flex h-6 shrink-0 items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors duration-[160ms] ease-[ease]',
              pane.canvas.showing
                ? 'text-foreground hover:brightness-95 dark:hover:brightness-110'
                : 'border-border text-muted-foreground hover:bg-surface-2 hover:text-foreground',
            )}
          >
            {pane.canvas.kind === 'drawing' ? <Presentation className="size-3 shrink-0" aria-hidden="true" /> : <Globe className="size-3 shrink-0" aria-hidden="true" />}
            <span className="@max-[420px]:hidden">{pane.canvas.kind === 'drawing' ? 'Canvas' : 'Browser'}</span>
          </button>
        ) : null}
        {conversationControl}
        {pane ? (
          // Separate, beside End: this page leaves the screen and the others stay. Control+Z presses it for the open one.
          <Button
            data-separate={agentId}
            variant="ghost"
            size="sm"
            className={cn('shrink-0', !end || asking ? '-mr-2.5' : '-mr-1')}
            title={pane.separateTitle}
            onClick={pane.separate}
          >
            Separate <Kbd className="@max-[460px]:hidden">⌃Z</Kbd>
          </Button>
        ) : null}
        {end && !asking ? (
          <Button data-end-agent={agentId} variant="ghost" size="sm" className="-mr-2.5" disabled={!end.ready} onClick={pressEnd}>
            End <Kbd className={pane ? '@max-[380px]:hidden' : undefined}>⌃X</Kbd>
          </Button>
        ) : null}
      </div>
      <AnimatePresence initial={false}>
        {end && asking ? (
          <motion.div
            key="end"
            role="group"
            aria-label={`End ${shownTitle}`}
            className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-2xl bg-surface-2 px-4 py-3"
            initial={holdStill({ opacity: 0, transform: 'translateY(-8px) scale(0.98)' }, still)}
            animate={holdStill({ opacity: 1, transform: 'translateY(0px) scale(1)', transition: spring.alive }, still)}
            exit={holdStill({ opacity: 0, transform: 'translateY(-6px) scale(0.98)', transition: tween.exit }, still)}
            onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
              if (event.key !== 'Escape' || ending === 'busy') return
              event.preventDefault()
              stopAsking()
            }}
          >
            <p className="min-w-0 flex-1 basis-60 text-[13.5px] leading-snug">
              <span className="font-medium">End {shownTitle}?</span> <span className="text-muted-foreground">{end.why}</span>
            </p>
            <Button variant="destructive" size="sm" disabled={ending === 'busy'} onClick={pressEnd}>
              End it <Kbd>⌃X</Kbd>
            </Button>
            <Button data-end-keep={agentId} variant="ghost" size="sm" disabled={ending === 'busy'} onClick={stopAsking}>
              Keep it
            </Button>
          </motion.div>
        ) : null}
      </AnimatePresence>
      {problem ? (
        <p role="alert" className="text-[12px] text-bad-fg">
          {problem}
        </p>
      ) : status ? (
        <p role="status" className="text-[12px] text-muted-foreground">
          {status}
        </p>
      ) : null}
    </motion.div>
  )
}
