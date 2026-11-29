import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'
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

  // hobkin chirps as it starts to hop. The ref outlives a hot update, so an update does not chirp again.
  const still = useStill()
  const heardMood = useRef(mood)
  useEffect(() => {
    const cue = hopCue(heardMood.current, mood, still)
    heardMood.current = mood
    if (cue) play(cue.name)
  }, [mood, still])

  return (
    // Out of the keyboard's way: poking the face is play, and typing wakes it.
    // `data-hob-home` marks where hobkin's face lives, for pages that hand the face over to it, such as the first-run setup.
    <button type="button" aria-label="hobkin" data-hob-home tabIndex={-1} className="col-start-1 row-start-3 row-span-2 cursor-default self-end rounded-full outline-offset-2" style={drawn ? FACE_OVERHANG : undefined} {...handlers}>
      <Hob mood={mood} size={FACE_SIZE} followWithin={followWithin} />
    </button>
  )
}
