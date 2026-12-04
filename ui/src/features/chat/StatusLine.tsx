import { AnimatePresence, motion } from 'motion/react'
import { useState } from 'react'
import { holdStill, useStill } from '@/app/still.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { ScheduleLine } from '@/features/schedules/ScheduleLine.tsx'
import { useTurnRoom } from '@/features/schedules/use-turn-room.ts'
import type { SchedulePlace } from '@/features/schedules/schedules.ts'
import { useHost } from '@/lib/host/index.ts'
import { tween } from '@/lib/motion.ts'
import { useChat } from './chat-store.ts'
import { cn } from '@/lib/utils.ts'
import { DiscoveryCard } from '../discovery/DiscoveryCard.tsx'
import { bubbleNow, GREETING_MS } from './bubble.ts'
import { doingNow } from './doing.ts'
import { SpeechBubble } from './SpeechBubble.tsx'
import { useWakeAt } from './use-now.ts'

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

/**
 * The row above the input. hobkin speaks there in a bubble from its face: what its turn is doing and how to stop it,
 * or, while it waits, the terminal app's greeting and tips. A problem, what a command said, or why nothing can be sent
 * show there as a plain line.
 */
export function StatusLine({ reason, problem, said, turnRunning, typing, stopArmed = false, stopping = false }: StatusLineProps) {
  const doing = useHost((state) => doingNow(state.snapshot))
  const userName = useHost((state) => (typeof state.snapshot.userName === 'string' && state.snapshot.userName.trim() ? state.snapshot.userName.trim() : null))
  const home = useHost((state) => state.home)
  const working = turnRunning && doing !== null
  const [openedAt] = useState(() => Date.now())
  const now = Date.now()
  useWakeAt(now < openedAt + GREETING_MS ? openedAt + GREETING_MS : null)
  const still = useStill()

  const line = stopping ? 'stopping' : problem ? 'problem' : said ? 'said' : reason ? 'reason' : null
  const busy = typing || turnRunning || stopArmed || line !== null
  const bubble = bubbleNow({ doing: working ? doing : null, typing: busy, line, userName, openedAt, now })
  const shownLine = bubble ? null : line
  // Beside a schedule the row is shared: the stop keys keep their room, the schedules line takes what fits, and the
  // bubble the rest (056).
  const room = useTurnRoom({ crowded: bubble?.kind === 'doing' || stopArmed, doing: bubble?.kind === 'doing' ? bubble.text : '' })

  return (<>
    <DiscoveryCard key={home} home={home} quiet={!busy && !bubble} />
    {/* The row's height is always there, so the input does not move when the bubble, a line or a schedule comes and goes.
        The schedules line takes width at its right end only while a schedule exists. */}
    <div ref={room.row} className="relative col-start-2 row-start-3 mb-1 flex h-6 items-center">
      <div className="relative flex h-6 min-w-0 flex-1 items-center gap-2 pl-4" style={room.reserve}>
        <SpeechBubble bubble={bubble} />
        {/* The bubble says what the turn does, so the row's right says only how to stop it: no second working line, time
            or tokens (the user, 2026-12-03: "this is duplicated. we dont need the second working and tokens here"). */}
        {bubble?.kind === 'doing' || stopArmed ? (
          <span ref={room.keeps} className="ml-auto flex shrink-0 items-center gap-2 text-[12px] text-muted-foreground">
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
      {/* With no schedule it takes no room. While a turn runs it takes what the stop keys leave, before the bubble. */}
      <ScheduleLine place={HOME} inRow={{ width: room.line }} />
    </div>
  </>)
}

/** The main chat lists every schedule in the home. */
const HOME: SchedulePlace = { kind: 'main' }
