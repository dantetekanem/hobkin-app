import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { MAIN_PULSE, pulsesOf } from '#shared/protocol/pulse.ts'
import { holdStill, useStill } from '@/app/still.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Pulse } from '@/features/pulse/Pulse.tsx'
import { ScheduleLine } from '@/features/schedules/ScheduleLine.tsx'
import { useTurnRoom } from '@/features/schedules/use-turn-room.ts'
import type { SchedulePlace } from '@/features/schedules/schedules.ts'
import { useHost } from '@/lib/host/index.ts'
import { tween } from '@/lib/motion.ts'
import { useChat } from './chat-store.ts'
import { cn } from '@/lib/utils.ts'
import { bubbleNow, nextBubbleChange, reminderChoices, tipChoices, type Bubble } from './bubble.ts'
import { doingNow, elapsed, turnStartedAt } from './doing.ts'
import { SpeechBubble } from './SpeechBubble.tsx'
import { useNow } from './use-now.ts'

export interface StatusLineProps {
  /** Why nothing can be sent, when that is so. */
  reason: string | null
  /** Why the last send, stop, attachment or command did not go through. */
  problem: string | null
  /** What the last command said. */
  said: string | null
  turnRunning: boolean
  /** The message input holds text, so greetings and tips wait. */
  typing: boolean
  /** The first Escape of a stop was pressed, and the second is waited for. */
  stopArmed?: boolean
  /** A stop waits for hobkin's answer, which can take up to half a minute. */
  stopping?: boolean
}

/** The clock the greeting and the tips follow. It moves only when one of them starts or ends. */
function useBubbleClock(openedAt: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setTimeout(() => setNow(Date.now()), Math.max(50, nextBubbleChange(now, openedAt) - Date.now()))
    return () => clearTimeout(timer)
  }, [now, openedAt])
  return now
}

/** How long the turn has run: the one part of the row that counts the seconds, so only it draws again each second. */
function Elapsed({ since }: { since: number }) {
  const now = useNow(true)
  return <span className="tabular-nums">{elapsed(since, now)}</span>
}

/**
 * The row above the input. hobkin speaks there in a bubble from its face: what its turn is doing, for how long and
 * how to stop it, or, while it waits, the terminal app's greeting and tips. A problem, what a command said, or why
 * nothing can be sent show there as a plain line.
 */
export function StatusLine({ reason, problem, said, turnRunning, typing, stopArmed = false, stopping = false }: StatusLineProps) {
  const doing = useHost((state) => doingNow(state.snapshot))
  const startedAt = useHost((state) => turnStartedAt(state.snapshot))
  const userName = useHost((state) => (typeof state.snapshot.userName === 'string' && state.snapshot.userName.trim() ? state.snapshot.userName.trim() : null))
  const learning = useHost((state) => state.snapshot.learning)
  const attention = useHost((state) => state.snapshot.reportAttention)
  const tips = useMemo(() => tipChoices({ learning }), [learning])
  const reminders = useMemo(() => reminderChoices({ reportAttention: attention }), [attention])
  const working = turnRunning && doing !== null
  const [openedAt] = useState(() => Date.now())
  const clock = useBubbleClock(openedAt)
  const still = useStill()
  // hobkin's runs say when the turn began. Until they do, the moment this line appeared stands in.
  const seenAt = useRef<number | null>(null)
  if (!working) seenAt.current = null
  else seenAt.current ??= Date.now()

  const line = stopping ? 'stopping' : problem ? 'problem' : said ? 'said' : reason ? 'reason' : null
  const bubble = bubbleNow({ doing: working ? doing : null, typing, line, userName, openedAt, now: clock, tips, reminders })
  // A thought being read stays until the pointer or the keyboard leaves it.
  const [inspecting, setInspecting] = useState(false)
  const lastThought = useRef<Bubble | null>(null)
  if (bubble) lastThought.current = bubble
  const shown = bubble ?? (inspecting && (lastThought.current?.kind === 'tip' || lastThought.current?.kind === 'reminder') ? lastThought.current : null)
  const shownLine = shown ? null : line
  const pulsing = useHost((state) => Object.hasOwn(pulsesOf(state.snapshot), MAIN_PULSE))
  // The turn's working line stands where its elapsed time was, and gets the room between the bubble and the stop keys.
  const pulseShown = pulsing && bubble?.kind === 'doing' && !stopArmed
  // Beside a schedule the row is shared: the working line and the stop keys keep their room, the schedules line takes
  // what fits, and the bubble the rest (056).
  const room = useTurnRoom({ crowded: bubble?.kind === 'doing' || stopArmed, givesWay: pulseShown, doing: bubble?.kind === 'doing' ? bubble.text : '' })

  return (
    // The row's height is always there, so the input does not move when the bubble, a line or a schedule comes and goes.
    // The schedules line (056) takes width at its right end only while a schedule exists, and its list rises from here.
    <div ref={room.row} className="relative col-start-2 row-start-2 mb-2 flex h-6 items-center self-end">
      <div className="relative flex h-6 min-w-0 flex-1 items-center gap-2 pl-2" style={room.reserve}>
        <SpeechBubble bubble={shown} onInspect={setInspecting} />
        {pulseShown ? (
          // Unseen and as wide as the bubble floating at the row's left, so the working line is cut before it goes under it.
          <span aria-hidden="true" className="invisible max-w-[calc(100%+8px-var(--status-reserve,108px))] shrink-0 truncate border px-2.5 text-[12px]">
            {bubble?.text}
          </span>
        ) : null}
        {bubble?.kind === 'doing' || stopArmed ? (
          <span ref={room.keeps} className={cn('ml-auto flex items-center gap-2 text-[12px] text-muted-foreground', pulseShown ? 'min-w-0' : 'shrink-0')}>
            {bubble?.kind === 'doing' && !stopArmed ? (
              <Pulse run={MAIN_PULSE} fallback={<Elapsed since={startedAt ?? seenAt.current ?? Date.now()} />} className="min-w-0 truncate" />
            ) : null}
            {/* One Escape never stops hobkin: the first asks, and this says how to go on. */}
            {stopArmed ? (
              <span role="status" className="flex items-center gap-1 text-foreground">
                <Kbd>esc</Kbd> again to stop, or <Kbd>ctrl</Kbd>
                <Kbd>c</Kbd>
              </span>
            ) : (
              <span className="flex items-center gap-1">
                <Kbd>esc</Kbd>
                <Kbd>esc</Kbd> stops
              </span>
            )}
          </span>
        ) : null}
        <AnimatePresence mode="wait" initial={false}>
          {shownLine === null ? null : (
            <motion.div
              key={shownLine}
              // A problem goes by itself; while it is hovered or focused it stays so it can be read.
              onPointerEnter={shownLine === 'problem' ? () => useChat.getState().readProblem(true) : undefined}
              onPointerLeave={shownLine === 'problem' ? () => useChat.getState().readProblem(false) : undefined}
              onFocus={shownLine === 'problem' ? () => useChat.getState().readProblem(true) : undefined}
              onBlur={shownLine === 'problem' ? () => useChat.getState().readProblem(false) : undefined}
              role={shownLine === 'problem' ? 'alert' : 'status'}
              initial={holdStill({ opacity: 0, transform: 'translateY(6px)' }, still)}
              animate={holdStill({ opacity: 1, transform: 'translateY(0px)', transition: tween.enter }, still)}
              exit={holdStill({ opacity: 0, transform: 'translateY(4px)', transition: tween.exit }, still)}
              className={cn('flex h-6 min-w-0 items-center text-[12px]', shownLine === 'problem' ? 'text-destructive' : 'text-muted-foreground')}
            >
              <span className={cn('truncate', shownLine === 'said' && 'text-foreground')}>{shownLine === 'stopping' ? 'stopping…' : shownLine === 'problem' ? problem : shownLine === 'said' ? said : reason}</span>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
      {/* With no schedule it takes no room. While a turn runs it takes what the working line and the stop keys leave, before the bubble. */}
      <ScheduleLine place={HOME} inRow={{ width: room.line }} />
    </div>
  )
}

/** The main chat lists every schedule in the home. */
const HOME: SchedulePlace = { kind: 'main' }
