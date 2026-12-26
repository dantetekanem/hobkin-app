import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
import { RUNNING_BADGE_MIN, useActiveSubagentCount, useListedAgentCount } from '@/app/running-agents.ts'
import { sampleStatus } from '@/app/sample.ts'
import { useStill } from '@/app/still.ts'
import { Hob, useHobReactions } from '@/avatar/Hob.tsx'
import { usePetChoice } from '@/avatar/use-pet.ts'
import { hopCue } from '@/features/sound/cues.ts'
import { play } from '@/features/sound/index.ts'
import { runCommand, useHasHost, useHost } from '@/lib/host/index.ts'
import { canUseModel } from '@/lib/host/state.ts'
import { turnStartedAt } from './doing.ts'
import { FACE_OVERHANG, FACE_SIZE } from './face-place.ts'
import { nextMoodChange, shownMood } from './mood.ts'
import { useWakeAt } from './use-now.ts'

export interface ChatAvatarProps {
  /** The area the eyes follow the pointer in. */
  followWithin: RefObject<HTMLDivElement | null>
  /** The message input holds text. */
  typing: boolean
}

/** hobkin's face beside the input. Its mood is hobkin's, with the user's pokes layered over it, as in the terminal app. */
export function ChatAvatar({ followWithin, typing }: ChatAvatarProps) {
  const live = useHasHost()
  // With No Pet nothing is drawn, so the face has no column and the input starts at the conversation's edge.
  const drawn = usePetChoice() !== 'none'
  const reaction = useHost((state) => state.snapshot.mood)
  const busy = useHost((state) => state.link === 'open' && state.snapshot.busy === true)
  const searching = useHost((state) => state.snapshot.searching === true)
  const tooling = useHost((state) => state.snapshot.tooling === true)
  const running = useHost((state) => (state.snapshot.runs ?? []).some((run) => run.state === 'running' && run.kind === 'background'))
  const listedCount = useListedAgentCount()
  const subagents = useActiveSubagentCount()
  const badge = listedCount >= RUNNING_BADGE_MIN ? (subagents ? `${listedCount}+${subagents}` : String(listedCount)) : null
  const suffix = subagents ? `, ${subagents} active subagent${subagents === 1 ? '' : 's'}` : ''
  const label = badge ? `${listedCount} agents${suffix}` : undefined
  const waiting = useHost((state) => (state.snapshot.decisions?.length ?? 0) > 0)
  const startedAt = useHost((state) => turnStartedAt(state.snapshot))
  // With no model to answer there is nothing to react to.
  const signedOut = useHost((state) => state.link === 'open' && (state.models !== null || state.signIn.status !== 'unknown') && !canUseModel(state))
  const asked = useHost((state) => state.question !== null)
  // A reaction ends by the clock, and a turn becomes long by it, so the face looks again at that moment, and only then.
  const now = Date.now()
  useWakeAt(nextMoodChange({ reaction, busy, startedAt }, now))

  const shown = shownMood({ reaction, busy, running, typing, asked, waiting, searching, tooling, busyMs: busy && startedAt ? now - startedAt : 0, now })
  // Before anyone has signed in there is nothing to react to: the face just says hello.
  const app = !live ? { mood: sampleStatus.mood, lasting: false } : signedOut ? { mood: 'hello' as const, lasting: false } : shown
  const { mood, handlers } = useHobReactions(app.mood, {
    lasting: app.lasting,
    onWake: () => void runCommand('avatar.wake').catch(() => {}),
  })

  // A key in the input wakes a sleeping face too, as it does in the terminal. A click on a sleeping face only wakes it.
  const asleep = app.lasting
  const wake = handlers.onClick
  const wasTyping = useRef(typing)
  useLayoutEffect(() => {
    if (typing && !wasTyping.current && asleep) wake()
    wasTyping.current = typing
  })

  // Only hobkin's own activity chirps. Pointer reactions move its face silently.
  const still = useStill()
  const heardMood = useRef(app.mood)
  useEffect(() => {
    const cue = hopCue(heardMood.current, app.mood, still)
    heardMood.current = app.mood
    if (cue) play(cue.name)
  }, [app.mood, still])

  return (
    // Out of the keyboard's way: poking the face is play, and typing wakes it.
    // `data-hob-home` marks where hobkin's face lives, for pages that hand the face over to it, such as the first-run setup.
    <button
      type="button"
      aria-label={label ? `hobkin, ${label}` : 'hobkin'}
      title={label}
      data-hob-home
      data-chat-pet={drawn ? '' : undefined}
      tabIndex={-1}
      className="relative col-start-1 row-start-4 cursor-default self-end rounded-full outline-offset-2"
      style={drawn ? FACE_OVERHANG : undefined}
      {...handlers}
    >
      <Hob mood={mood} size={FACE_SIZE} followWithin={followWithin} />
      {drawn && badge ? (
        <span
          aria-hidden="true"
          data-running-hobkins-count={String(listedCount)}
          className="pointer-events-none absolute right-[13px] bottom-[9px] z-10 grid h-[18px] min-w-[18px] place-items-center rounded-full border border-border-strong/70 bg-card px-1 text-[10px] leading-none font-semibold text-foreground tabular-nums whitespace-nowrap shadow-xs"
        >
          {badge}
        </span>
      ) : null}
    </button>
  )
}
