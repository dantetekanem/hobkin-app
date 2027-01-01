import { AnimatePresence, MotionConfig, motion, type Transition } from 'motion/react'
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type RefObject } from 'react'
import { focusInput } from '@/app/keys.ts'
import { bindSetupControls, cleanSetupInput } from '@/app/setup-controls-window.ts'
import type { SetupControlsReceipt } from 'hobkin/src/cli/setup-controls-contract.mjs'
import { useStill } from '@/app/still.ts'
import type { Mood } from '@/avatar/moods.tsx'
import { isPet, PET_TOP } from '@/avatar/pets.ts'
import { usePet } from '@/avatar/use-pet.ts'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { useChat } from '@/features/chat/chat-store.ts'
import { useSettings, type Movement } from '@/features/settings/store.ts'
import { chooseStorySound, playStory, wakeCharacter } from './sound.ts'
import { firstVisit, useFirstVisit } from './welcome.ts'
import { useTour } from '@/features/tour/store.ts'
import { answerQuestion, hostStore, isLive, runCommand, useHasHost, useHost, useModels, usePendingQuestion, type QuestionReply } from '@/lib/host/index.ts'
import { spring, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { hasUsableModel } from '#shared/protocol/models.ts'
import type { ComputerKind, Goal, GoalCards, ProjectFolder, SetupSaved, SetupWorkDone } from '#shared/protocol/setup.ts'
import type { FirstModels } from '#shared/tiers/first-models.ts'
import { routinesFromHost } from '@/features/routines/host-data.ts'
import type { FirstRunStop } from '@/features/tour/steps.ts'
import { connectedNames } from './accounts.ts'
import { Actor, type Act } from './Actor.tsx'
import { AnswerField } from './AnswerField.tsx'
import { Bubble, saidAfter } from './Bubble.tsx'
import { cardPicksOf, cardsInOrder, firstRunOf, keptCards, NO_PICKS, offeredPicks, picksFrom, routinesWritten, writeRequest, writingOver, type Card, type NamedRoutine, type Written } from './cards.ts'
import { CardsScreen } from './CardsScreen.tsx'
import { Choices } from './Choices.tsx'
import { ConnectPanel } from './ConnectPanel.tsx'
import { FACE, footBelow, type Seat, type Viewport } from './face-size.ts'
import { FollowUps } from './FollowUps.tsx'
import { NeedsPanel } from './NeedsPanel.tsx'
import { PickCloud } from './PickCloud.tsx'
import { ownOption, pickedAnswer, picksOf } from './picks.ts'
import { bindProjectQuestionCancel, exactProjectPicks, retainedProjectNames } from './project-pick-offer.ts'
import { PiPanel } from './PiPanel.tsx'
import { checksWanted, goalAnswersOf, goalQuestions, GOAL_WORDS, goalsOf, projectStart, setupAnswersOf } from './goals.ts'
import { SAMPLE_PROJECTS, startingReply } from './questions.ts'
import { sampleGoalCards } from './sample-cards.ts'
import { MODEL_NOT_VERIFIED, beatOf, checkAnswer, followUpOf, holdsAt, offersLauncher, piBlocks, skipShows, spokenText, troubleAt, type Answers, type Ask, type BeatId, type Facts, type Tale, type Trouble } from './story.ts'
import { endedAs, markSetupEnded, tourFollows } from './first-run.ts'
import { useSetup } from './store.ts'
import { keepUsage, usageAnswer } from './usage-ask.ts'
import { useProofTools } from './use-proof-tools.ts'
import { resolveTaleKey, setupKey, type ChoiceSide, type TaleKey, type TaleKeyContext } from './tale-keys.ts'
import { WORLD_TIMES, World, type WorldPhase } from './World.tsx'
import { LAYER, arrivalFor, cardsStage, stageFor, type Arrival } from './world-geometry.ts'

/**
 * How the story opens, in seconds. The window holds empty for a moment, so the world does not start the instant
 * the app does. Then the sky comes, rests, and the mountains rise. Opened again from Settings, the wait is short.
 */
const OPENING = { hold: 1.4, holdAgain: 0.45, skyRest: 0.3 }
/** The character starts on its way as the last ridge is settling, not after it. A share of the land's time. */
const ARRIVE_AT = 0.85

/** How long the hand-off takes before the setup is taken away, in milliseconds: the flight, or a fade when held still. */
const HAND_OFF_MS = { flight: 840, fade: 280 }

/** How far the top of the chosen pet is above the middle of the character's square, as a share of the square. */
const topShare = (top: number) => (100 - top) / 256

/**
 * How far into the hill the character stands, in pixels. Its faces lean and bob from a point below its foot, which
 * lifts a foot, so standing exactly on the crest it looks like it floats.
 */
const SUNK = 7
const onTheGround = (seat: Seat): Seat => ({ ...seat, y: seat.y + SUNK })

/** The way in, with its last hop landing on the ground where the character then stands. */
function grounded(arrival: Arrival): Arrival {
  const hops = arrival.hops.map((hop, index) => (index === arrival.hops.length - 1 ? { ...hop, to: onTheGround(hop.to) } : hop))
  return { ...arrival, hops, stage: onTheGround(arrival.stage) }
}

/**
 * Where the two choices float, in pixels: how far above the top of the pet, never nearer the top of the window
 * than `top`, between `nearest` and `farthest` from the middle, and at least `edge` from the window's side.
 */
const CHOICES = { above: 96, top: 116, nearest: 344, farthest: 400, edge: 106 }

/** The Movement setting, as Motion's own rule for the things it does reduce. */
const REDUCED_MOTION: Record<Movement, 'always' | 'never' | 'user'> = {
  still: 'always',
  lively: 'never',
  system: 'user',
}

type InputAsk = Extract<Ask, { kind: 'input' }>
type ChoiceAsk = Extract<Ask, { kind: 'choice' }>
type PickAsk = Extract<Ask, { kind: 'pick' }>
type ProfileChange = { name?: string; email?: string; computer?: ComputerKind }

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

function useViewport(): Viewport {
  const [size, setSize] = useState<Viewport>(() => ({ width: innerWidth, height: innerHeight }))

  useEffect(() => {
    let frame = 0
    const measure = () => {
      frame = 0
      setSize({ width: innerWidth, height: innerHeight })
    }
    const onResize = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }

    addEventListener('resize', onResize)
    return () => {
      removeEventListener('resize', onResize)
      cancelAnimationFrame(frame)
    }
  }, [])

  return size
}

/** The face by the message input, which the character flies to at the end. The chat marks it with `data-hob-home`. */
function homeOfFace(): Seat | null {
  const box = document.querySelector('[data-hob-home]')?.getBoundingClientRect()
  if (!box || box.width === 0) return null

  return {
    x: box.left + box.width / 2,
    y: box.top + box.height / 2,
    scale: box.width / FACE,
  }
}

/** What the control that has the keyboard does with keys itself. */
function controlOf(target: Element): Pick<TaleKeyContext, 'typing' | 'pressable'> {
  return {
    typing: target.matches('input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"]), textarea, [contenteditable="true"]'),
    pressable: target.matches('button, a[href], [role="button"]'),
  }
}

/** Only the current question's options count, never Skip setup or buttons in a panel still fading out. */
function optionPair(dialog: HTMLElement, target: Element, kind: Ask['kind'] | undefined) {
  if (!kind || kind === 'cards') return null
  const selector = `[data-setup-options="${kind}"]`
  const row = target.closest(selector) ?? dialog.querySelector(selector)
  const buttons = row?.querySelectorAll('button')
  if (buttons?.length !== 2) return null
  return { left: buttons[0]!, right: buttons[1]! }
}

const DIALOGS = '[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"]'
const COVERED = '[inert], [data-base-ui-inert], [aria-hidden="true"], [hidden], [data-ending-style]'

/** A field disappearing can leave the next key on the page before focus is restored. */
function setupOwnsKey(dialog: HTMLElement, target: Element): boolean {
  if (dialog.closest(COVERED)) return false
  if (target !== document.body) return target.closest(DIALOGS) === dialog
  if (document.activeElement && document.activeElement !== target) return false
  return ![...document.body.querySelectorAll(DIALOGS)].some(other =>
    other !== dialog && !other.closest(COVERED) && other.getClientRects().length > 0)
}

/** A click on a control is the control's. A click anywhere else goes on with the story. */
const OWN_CLICKS = 'button, a, input, textarea, label, form, section, [role="group"], [data-own]'

/** hobkin's face: the beat's own, unless the setup is leaving, a sign-in is under way, or an install is running. */
function faceFor(beatMood: Mood, { leaving, signingIn, busy }: { leaving: boolean; signingIn: boolean; busy: boolean }): Mood {
  if (leaving) return 'happy'
  if (signingIn) return 'searching'
  if (busy) return 'working'
  return beatMood
}

/** The window's cover fades out after the character has left its seat, and in at once when the setup opens over the app. */
function coverFade(leaving: boolean, still: boolean): Transition {
  if (!leaving) return { duration: 0.32, ease: 'linear' }
  if (still) return { duration: 0.24, ease: 'linear' }
  return { duration: 0.42, delay: 0.34, ease: 'linear' }
}

/**
 * The opening and what the character does through it. The world builds itself, phase by phase, then the character
 * comes. It always plays through: a click or a key before the character has landed does nothing.
 */
function useOpening(still: boolean, origin: 'first-run' | 'again') {
  const [phase, setPhase] = useState<WorldPhase>(still ? 'ready' : 'void')
  const [act, setAct] = useState<Act>('waiting')
  const timers = useRef<ReturnType<typeof setTimeout>[]>([])

  useEffect(() => {
    // Held still, the world is simply there and the character with it.
    if (still) return

    const hold = origin === 'again' ? OPENING.holdAgain : OPENING.hold
    const landAt = hold + WORLD_TIMES.sky + OPENING.skyRest
    const arriveAt = landAt + WORLD_TIMES.land * ARRIVE_AT
    const startArriving = () => setAct((now) => (now === 'waiting' ? 'arriving' : now))

    timers.current = [
      setTimeout(() => setPhase('sky'), hold * 1000),
      setTimeout(() => setPhase('land'), landAt * 1000),
      setTimeout(startArriving, arriveAt * 1000),
    ]
    return () => timers.current.forEach(clearTimeout)
    // Once, as the setup opens.
  }, [])

  const arrived = () => {
    setPhase('ready')
    setAct('talking')
  }
  const leave = () => setAct('leaving')

  return { phase, act, arrived, leave }
}

/** Asks the host what is on this Mac, once it answers: Pi and its packages, and whether Claude Code is signed in. */
function useThisMac() {
  const hasHost = useHasHost()
  const link = useHost((state) => state.link)
  const setPi = useSetup((state) => state.setPi)
  const setClaude = useSetup((state) => state.setClaude)
  const [attempt, setAttempt] = useState(0)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!hasHost || link !== 'open') return
    let current = true
    const { run, pi } = useSetup.getState()
    const relevant = () => current && useSetup.getState().run === run && useSetup.getState().pi === pi
    setFailed(false)
    runCommand('setup.pi').then(
      (state) => { if (relevant()) setPi(state) },
      () => { if (relevant()) setFailed(true) },
    )
    return () => { current = false }
  }, [hasHost, link, setPi, attempt])

  useEffect(() => {
    if (!hasHost || link !== 'open') return
    let current = true
    runCommand('claude-code.read').then(
      ({ status }) => {
        if (current) setClaude(status.installed && status.signedIn === true)
      },
      () => {},
    )

    return () => {
      current = false
    }
  }, [hasHost, link, setClaude])
  return { failed, retry: () => { if (failed && link === 'open') setAttempt(value => value + 1) } }
}

/**
 * hobkin's first model and tiers, set once the story reaches an account it found or signed in to (`tiers.first`, in
 * 017-model-tiers). Asked once per setup. A scripted host saves nothing and refuses, which is not said, unless it plays
 * a simulated new Mac, which keeps the result in memory. A home where a model was chosen before keeps it.
 * The story only needs to mention a problem switching the live chat.
 */
function useFirstModels(ready: boolean, onTrouble: (words: string) => void): FirstModels | null {
  const open = useHost((state) => state.link === 'open')
  const live = useHost((state) => state.model === 'live')
  const [models, setModels] = useState<FirstModels | null>(null)
  const asked = useRef(false)

  useEffect(() => {
    if (asked.current || !open || !ready) return
    asked.current = true
    const { run } = useSetup.getState()
    const { home, epoch } = hostStore.getState()
    const current = () => {
      const host = hostStore.getState()
      return host.link === 'open' && host.home === home && host.epoch === epoch && useSetup.getState().run === run
    }
    useSetup.setState({ choosingModels: true })
    runCommand('tiers.first').then(result => {
      if (!current()) return
      setModels(result)
      // While still on the account step, the story itself includes this warning.
      const { at } = useSetup.getState().tale
      if (result.set && result.applied === false && at !== 'found' && at !== 'connected') onTrouble(MODEL_NOT_VERIFIED)
    }, (error: unknown) => {
      if (live && current()) onTrouble(`I couldn’t set your models. ${reasonOf(error)}`)
    }).finally(() => {
      if (useSetup.getState().run === run) useSetup.setState({ choosingModels: false })
    })
  }, [ready, open])

  return models
}

/** The frame stays behind the setup, out of reach, until the setup hands over. Then the keyboard goes home. */
function useFrameOutOfReach(root: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const frame = document.getElementById('root')
    frame?.setAttribute('inert', '')
    if (!root.current?.contains(document.activeElement)) root.current?.focus({ preventScroll: true })

    return () => {
      frame?.removeAttribute('inert')
      requestAnimationFrame(() => focusInput())
    }
  }, [root])
}

/**
 * Whether the bubble that is up is said: all its words are there, by time or because the user went on. Kept by the
 * bubble's id, so a new bubble is never said for a frame before its words start.
 */
function useSaid(bubble: string, line: string, talking: boolean, still: boolean): [said: boolean, sayAll: () => void] {
  const [saidBubble, setSaidBubble] = useState<string | null>(null)

  useEffect(() => {
    if (!talking || still) return
    const timer = setTimeout(() => setSaidBubble(bubble), saidAfter(line))
    return () => clearTimeout(timer)
  }, [bubble, talking, still, line])

  return [still || saidBubble === bubble, () => setSaidBubble(bubble)]
}

/** The bubbles of a pick: the list it was given, or the folders found where the user's projects live. */
interface Bubbles {
  state: 'loading' | 'ready' | 'none'
  options: readonly string[]
  /** The folders found, with where each is, so what is picked goes to work mode by path. None for a list that is given. */
  folders: readonly ProjectFolder[]
  /** Why there are none, when there are none. */
  note?: string
}

const LOOKING: Bubbles = { state: 'loading', options: [], folders: [] }

/**
 * What there is to pick from for a question. A list is there at once. Projects are asked of the host, which reads
 * the names of the folders in the folder the user named. A browser tab on sample data has no folder, and shows
 * made-up ones.
 */
function useBubbles(ask: PickAsk | null, hasHost: boolean): Bubbles {
  const folder = ask && 'projectsIn' in ask.from ? ask.from.projectsIn : null
  const [found, setFound] = useState<{ folder: string; bubbles: Bubbles } | null>(null)

  useEffect(() => {
    setFound(null)
    if (folder === null || !hasHost) return
    let current = true

    runCommand('setup.projects', { folder }).then(
      ({ projects }) => {
        if (!current) return
        const names = projects.map(({ name }) => name)
        if (names.length) {
          setFound({ folder, bubbles: { state: 'ready', options: names, folders: projects } })
          return
        }
        setFound({ folder, bubbles: { state: 'none', options: [], folders: [], note: `I found no folders in ${folder}. Go back to name another one, or skip.` } })
      },
      (error: unknown) => {
        if (current) setFound({ folder, bubbles: { state: 'none', options: [], folders: [], note: reasonOf(error) } })
      },
    )
    return () => {
      current = false
    }
  }, [folder, hasHost])

  if (!ask) return LOOKING
  if ('options' in ask.from) return { state: 'ready', options: ask.from.options, folders: [] }
  // Made-up ones have nowhere to be, and nothing is handed to work mode without a host.
  // A new parent never gets the previous parent's same-name options, even before the effect runs.
  return hasHost ? (found?.folder === folder ? found.bubbles : LOOKING) : { state: 'ready', options: SAMPLE_PROJECTS, folders: [] }
}

/** What the setup saved the last time it ran, so its fields start from it when it runs again. Asked once, as it opens. */
function useEarlier(): SetupSaved | null {
  const hasHost = useHasHost()
  const link = useHost((state) => state.link)
  const [earlier, setEarlier] = useState<SetupSaved | null>(null)

  useEffect(() => {
    if (!hasHost || link !== 'open') return
    let current = true
    // A host from before the setup kept its answers does not know the command, and the fields start empty.
    runCommand('setup.saved').then(
      (saved) => {
        if (current) setEarlier(saved)
      },
      () => {},
    )
    return () => {
      current = false
    }
  }, [hasHost, link])

  return earlier
}

/** A folder typed for where the projects live that is not on this Mac, at the beat that asked, and how many times one was. */
interface FolderMissing {
  folder: string
  at: BeatId
  tries: number
}

/** Each bubble's id. A beat whose words change while it is up, as an answer comes back, says them as a new bubble. */
function bubbleOf(tale: Tale, facts: Facts, missing: FolderMissing | null, line: string): string {
  if (tale.at === 'writing') return `${tale.at}:${facts.asked?.revision ?? facts.asked?.id ?? 'thinking'}`
  // Each step of an install is said as it starts.
  if (tale.at === 'pi' && facts.installing) return `${tale.at}:installing:${line}`
  if (tale.at === 'projects-said') return `${tale.at}:${facts.worked ? 'said' : 'waiting'}`
  // Each folder that is not there is said anew, the same one typed twice too.
  if (missing?.at === tale.at) return `${tale.at}:missing:${missing.tries}`
  return `${tale.at}:${tale.line}`
}

/** Whether the folder is on this Mac, as the host finds it. A host that cannot say lets it through, and the projects question says why. */
const folderThere = (folder: string): Promise<boolean> =>
  runCommand('setup.projects', { folder }).then(
    ({ found }) => found,
    () => true,
  )

/** The message that asks main hobkin to write the kept routines: the goals, their answers, the cards and the projects' checks. */
function writingRequestOf(answers: Answers, cards: readonly GoalCards[]): string | null {
  const goals = answers.goals ?? []
  const { replies } = answers
  return writeRequest({ goals, answers: goalAnswersOf(goals, replies), cards, picks: answers.cards ?? NO_PICKS, checks: checksWanted(goals, replies) })
}

/** The routines in hobkin's snapshot, as far as the writing reads them: id, title, the template each names, and whether it is on. */
function namedRoutines(schedules: unknown): NamedRoutine[] {
  return routinesFromHost({ schedules, errors: [] }).routines.map(({ id, title, template, enabled }) => ({ id, title, template, enabled }))
}

interface RefusedRequest {
  text: string
  home: string
  run: number
}

/** What the story needs of the writing. */
interface Writing {
  sent: RefObject<string | null>
  /** Only a definite refusal of the original request can authorize a hand-off retry. */
  retry: RefObject<Promise<RefusedRequest | null> | null>
  /** Gives main hobkin the answer to its question. It answers with what went wrong, or null once hobkin has it. */
  answer: (id: string, reply: QuestionReply, revision?: string) => Promise<string | null>
  /** The person said That's enough. */
  enough: () => void
}

interface WritingAt {
  /** The story is at the writing, and not leaving. */
  here: boolean
  /** The message that asks main hobkin to write the kept routines. */
  request: string | null
  /** The cards kept, in card order. */
  kept: readonly Card[]
  /** The id of the question main hobkin has open, or null. */
  open: string | null
  /** Once it is over, with the kept cards that have their routine. */
  onOver: (written: Written[]) => void
  onTrouble: (words: string) => void
}

/**
 * Main hobkin writes the kept routines (044-goal-first-setup). Reaching the writing sends it the message, once, in the
 * chat, and a question it opens is asked in the story. It is over when every kept card has a routine that names its
 * template, when hobkin stops with nothing open, when the person says enough, when the message did not go, or after
 * two minutes with nothing asked (`writingOver`). A question still open then is left to the question sheet.
 */
function useWriting({ here, request, kept, open, onOver, onTrouble }: WritingAt): Writing {
  const busy = useHost((state) => state.snapshot.busy === true)
  const schedules = useHost((state) => state.snapshot.schedules)
  const retry = useRef<Promise<RefusedRequest | null> | null>(null)
  const sent = useRef<string | null>(null)
  // The routines when the message went, so one that already named its template is not counted as written now.
  const before = useRef<NamedRoutine[]>([])
  const stirredAt = useRef(0)
  const [takenAt, setTakenAt] = useState<number | null>(null)
  const [failed, setFailed] = useState(false)
  const [enough, setEnough] = useState(false)

  // Once, on reaching it. Through the chat, so the message shows there. The story never comes back to it.
  useEffect(() => {
    if (!here || retry.current || !request) return
    stirredAt.current = Date.now()
    const { home, snapshot } = hostStore.getState()
    const run = useSetup.getState().run
    before.current = namedRoutines(snapshot.schedules)
    sent.current = request
    retry.current = useChat.getState().sendPlain(request)
      .catch(() => 'unknown' as const)
      .then((taken) => {
        if (taken === true) setTakenAt(Date.now())
        else {
          setFailed(true)
          onTrouble(taken === false
            ? 'I could not reach our chat just now, so I will write them once we are in.'
            : 'I could not confirm delivery. Check our chat before asking again.')
        }
        return taken === false && home ? { text: request, home, run } : null
      })
    // Once, with what was kept by then.
  }, [here])

  // A question that comes or goes is hobkin still at it, so its two minutes start over.
  useEffect(() => {
    stirredAt.current = Date.now()
  }, [open])

  useEffect(() => {
    if (!here || !retry.current) return
    const check = () => {
      const written = routinesWritten(kept, namedRoutines(hostStore.getState().snapshot.schedules), before.current)
      const state = { takenAt, failed, busy, open: open !== null, enough, stirredAt: stirredAt.current, kept: kept.length, written: written.length }
      if (writingOver(state, Date.now())) onOver(written)
    }
    check()
    // Time alone can end it too: a few quiet seconds after the message, or two minutes with nothing asked.
    const timer = setInterval(check, 1000)
    return () => clearInterval(timer)
  }, [here, takenAt, failed, busy, open, enough, schedules])

  const answer = async (id: string, reply: QuestionReply, revision?: string): Promise<string | null> => {
    const wrong = 'typed' in reply ? checkAnswer('reply', reply.typed) : null
    if (wrong) return wrong
    try {
      await answerQuestion(id, reply, revision)
      return null
    } catch (error) {
      return reasonOf(error)
    }
  }

  return { sent, retry, answer, enough: () => setEnough(true) }
}

/**
 * The routine cards for the goals picked: read from hobkin's templates through the host, or the sample's made-up ones
 * in a browser tab. Null while they are read. Run again, the cards start kept or dropped as the last setup left them.
 */
function useGoalCards(hasHost: boolean, earlier: SetupSaved | null, onTrouble: (words: string) => void) {
  const [cards, setCards] = useState<GoalCards[] | null>(null)
  const asked = useRef(0)

  const load = (goals: Goal[]) => {
    const round = ++asked.current
    const run = useSetup.getState().run
    const current = () => {
      const state = useSetup.getState()
      return round === asked.current && state.run === run && state.open && !state.tale.ended
    }
    const landed = (groups: GoalCards[]) => {
      if (!current()) return
      setCards(groups)
      const { answers, note } = useSetup.getState()
      const picks = answers.cards ?? picksFrom(earlier?.cards ?? [])
      note({ cards: offeredPicks(groups, picks) })
    }
    if (!goals.length) return landed([])
    if (!hasHost) return landed(sampleGoalCards(goals))
    setCards(null)
    runCommand('setup.watchers', { goals }).then(
      ({ goals: groups }) => landed(groups),
      (error: unknown) => {
        if (!current()) return
        // With no cards to show, the story goes on to the thanks, and the routines wait for the chat.
        setCards([])
        onTrouble(`I could not read my routine templates: ${reasonOf(error)}`)
      },
    )
  }

  return { cards, load }
}

/**
 * The first-run setup as a story, over the whole window. The window holds empty for a moment, the sky comes, the
 * mountains rise, and hobkin hops in from behind them to the middle and talks in speech bubbles. It installs Pi when it
 * is missing and finds an account or signs in to one, then asks the person's name and email, what they are working
 * toward and whose computer this is when that matters, and offers routines for the goals: each goal's question, its cards,
 * main hobkin writing the kept ones, and a first run. It hands a new user straight to chat. See
 * _specs/025-onboarding and _specs/044-goal-first-setup.
 *
 * While it is open the frame behind it takes no keyboard and no pointer.
 */
export function Storyteller() {
  const origin = useSetup((state) => state.origin)
  const automaticTools = useSetup((state) => state.automaticTools)
  const tale = useSetup((state) => state.tale)
  const answers = useSetup((state) => state.answers)
  const pi = useSetup((state) => state.pi)
  const claude = useSetup((state) => state.claude)
  const tell = useSetup((state) => state.tell)
  const answer = useSetup((state) => state.answer)
  const setPi = useSetup((state) => state.setPi)
  const close = useSetup((state) => state.close)
  const movement = useSettings((state) => state.movement)
  const still = useStill()
  const viewport = useViewport()
  const hasHost = useHasHost()
  const signingIn = useHost((state) => state.signIn.status === 'signing-in')
  // A real host can test a company command before the conversation has an account to start with.
  const liveHost = useHost((state) => state.link === 'open' && state.model === 'live')
  const { providers, ready: canStart } = useModels()
  const root = useRef<HTMLDivElement | null>(null)

  useFrameOutOfReach(root)
  useKeyboardKept(root)
  const discovery = useThisMac()
  const currentStep = () => useSetup.getState().open && useSetup.getState().tale === tale && !tale.ended

  // Main hobkin can ask questions of its own only on a real model. The scripted host's hobkin has no `ask_question`.
  const smart = useHost((state) => isLive(state) && state.model === 'live')
  const pending = usePendingQuestion()
  // The answers of the last setup, where the fields start when it runs again. The story still asks every question.
  const earlier = useEarlier()
  // What work mode did with the projects picked: null while the host has not said.
  const [worked, setWorked] = useState<SetupWorkDone | 'failed' | null>(null)
  // Something that was meant to be kept and was not. Said quietly at the bottom while the story is at the beat it was said at.
  const [trouble, setTrouble] = useState<Trouble | null>(null)
  const sayTrouble = (words: string) => setTrouble({ words, at: useSetup.getState().tale.at })
  // A folder typed for the projects that is not on this Mac: the folder question says so and asks again.
  const [missing, setMissing] = useState<FolderMissing | null>(null)
  // The routine cards for the goals picked, and the kept cards that have their routine once the writing is over.
  const { cards, load: loadCards } = useGoalCards(hasHost, earlier, sayTrouble)
  const [written, setWritten] = useState<Written[] | undefined>(undefined)
  // The routine the setup ran, for the tour's stop about its first report.
  const firstRun = useRef<FirstRunStop | null>(null)
  // What hobkin's model and tiers were set to once an account was found or connected.
  const skippedWithAccount = origin === 'first-run' && tale.ended === 'skipped' && canStart
  const models = useFirstModels(tale.at === 'found' || tale.at === 'connected' || skippedWithAccount, sayTrouble)
  const folderMissing = missing?.at === tale.at ? missing.folder : null
  // An install is running: nothing goes back from it, and at the Pi step hobkin says what it installs.
  const [busy, setBusy] = useState(false)
  const facts: Facts = useMemo(
    () => ({ pi, connected: canStart ? connectedNames(providers) : [], claude, smart, asked: followUpOf(pending), host: hasHost, worked, cards, written, models, folderMissing, installing: busy }),
    [pi, providers, canStart, claude, smart, pending, hasHost, worked, cards, written, models, folderMissing, busy],
  )
  const beat = beatOf(tale.at, answers, facts)
  const lastLine = tale.line >= beat.lines.length - 1
  const checkingPi = tale.at === 'subscription' && hasHost && !pi
  const line = checkingPi && discovery.failed ? "I couldn't check Pi on this Mac." : beat.lines[Math.min(tale.line, beat.lines.length - 1)]!
  const spoken = beat.detail ? `${spokenText(line)} ${beat.detail}` : spokenText(line)
  const leaving = tale.ended !== null

  const { phase, act, arrived, leave } = useOpening(still, origin)
  const [arrival] = useState(() => grounded(arrivalFor({ width: innerWidth, height: innerHeight })))
  const talking = act === 'talking'

  // Each question main hobkin asks is a bubble of its own, so its words arrive anew, and so is what it did with the projects.
  const bubble = bubbleOf(tale, facts, missing, line)
  const [said, sayAll] = useSaid(bubble, line, talking, still)
  // The question comes with the last bubble, once that bubble is said.
  const asking: Ask | null = talking && !leaving && lastLine && said ? (beat.ask ?? null) : null
  // An arrow belongs to this visit to this question, even if button focus fails or the next question
  // reuses both option values. Going back creates a new tale, with no answer highlighted.
  const [cursor, setCursor] = useState<{ question: Tale; side: ChoiceSide } | null>(null)
  const reached = cursor?.question === tale && asking?.kind === 'choice' ? cursor.side : null

  // A removed button or an outgoing text field can still own the keyboard when the next pair appears.
  // Start on the dialog, not an answer: Enter must never opt in on arrival.
  useLayoutEffect(() => {
    if (asking?.kind !== 'choice') return
    const active = document.activeElement
    if (active?.closest('[role="dialog"]') && !root.current?.contains(active)) return
    root.current?.focus({ preventScroll: true })
  }, [bubble, asking?.kind])

  // With nothing asked, or only a bubble to pass, the story waits for the user to go on.
  const waitsToGoOn = !lastLine || !beat.ask || beat.ask.kind === 'go'

  // The TLA+ tools, set up in the background. The quiet line says how it goes while nothing went wrong.
  const toolsLine = useProofTools(sayTrouble, automaticTools)
  const quietLine = troubleAt(trouble, tale.at) ?? toolsLine

  // The kept cards, and the message that asks main hobkin to write them, from what was answered.
  const goals = answers.goals ?? []
  const picksNow = answers.cards ?? NO_PICKS
  const kept = useMemo(() => keptCards(cardsInOrder(cards ?? []), picksNow), [cards, picksNow])
  const request = tale.at === 'writing' && answers.more ? writingRequestOf(answers, cards ?? []) : null

  // Main hobkin writes the kept routines. The story goes on by itself once that is over.
  const writing = useWriting({
    here: tale.at === 'writing' && !leaving,
    request,
    kept,
    open: facts.asked?.revision ?? facts.asked?.id ?? null,
    onOver: (done) => {
      // The story may have moved on since the last look, by "That's enough" or Skip setup.
      if (useSetup.getState().tale.at !== 'writing') return
      setWritten(done)
      tell('answered', { ...facts, written: done })
    },
    onTrouble: sayTrouble,
  })

  // Discovery starts on mount. Never ask the user to run the same check before they can sign in.
  useLayoutEffect(() => {
    if (tale.at === 'subscription' && facts.host && facts.pi && currentStep()) tell('on', facts)
  }, [tale, facts, tell])

  const on = () => {
    // Nothing goes on until the character has landed and talks.
    if (leaving || !talking) return
    if (!said) return sayAll()
    if (checkingPi) return discovery.retry()
    tell('on', facts)
  }
  const back = () => {
    if (leaving || !talking || busy) return
    tell('back', facts)
  }

  /** Keeps a part of the profile in hobkin's home. A browser tab on sample data has no home, and keeps nothing. */
  const keep = async (change: ProfileChange): Promise<string | null> => {
    if (!hasHost) return null
    try {
      await runCommand('profile.set', change)
      return null
    } catch (error) {
      return reasonOf(error)
    }
  }

  // The projects picked, with where each is, kept with every save once they were picked.
  const picks = useRef<ProjectFolder[]>([])
  // Each hand-off to work mode, so only the last one's answer is said.
  const handed = useRef(0)

  // The cards as last read, for saves made from a handler before the next render.
  const cardsNow = useRef(cards)
  cardsNow.current = cards

  /** The answers so far, kept in hobkin's home after each one, so hobkin knows them from the first conversation. */
  const keepAnswers = () => {
    if (!hasHost) return
    const now = useSetup.getState().answers
    const groups = (cardsNow.current ?? []).filter(group => now.goals?.includes(group.goal))
    const picked = cardPicksOf(groups, now.cards ?? NO_PICKS)
    runCommand('setup.save', setupAnswersOf(now, picks.current, picked)).catch((error: unknown) => {
      sayTrouble(`I could not keep your answers: ${reasonOf(error)}`)
    })
  }

  /** One of the questions answered: the story goes on, and the answers so far are kept. */
  const replied = (question: string, value: string) => {
    answer({ replies: { ...answers.replies, [question]: value } }, facts)
    keepAnswers()
  }

  /**
   * The folder and the projects picked go to work mode, which answers with what it did with each. Nothing turns work
   * mode on or starts a run here. Without a host nothing goes, and a failure is said quietly while the story goes on.
   */
  const handToWork = (folder: string, folders: readonly ProjectFolder[]) => {
    if (!hasHost) return
    const asked = ++handed.current
    setWorked(null)
    runCommand('setup.work', { folder, projects: folders.map(({ path }) => path) }).then(
      (done) => {
        if (asked !== handed.current) return
        setWorked(done)
        if (done.folder.problem) sayTrouble(`I could not keep ${folder} for work mode. ${done.folder.problem}`)
      },
      (error: unknown) => {
        if (asked !== handed.current) return
        setWorked('failed')
        sayTrouble(`I could not put your projects in Work: ${reasonOf(error)}`)
      },
    )
  }

  /** A typed answer: checked, kept, and the story goes on. It answers with what is wrong when it cannot be kept. */
  const typed = async (ask: InputAsk, text: string, current = currentStep): Promise<string | null> => {
    if (!current()) return 'The setup changed.'
    const wrong = checkAnswer(ask.field.kind, text)
    if (wrong) return wrong
    const value = text.trim()

    if (ask.field.kind === 'reply') {
      const { question } = ask.field
      // A folder for the projects that is not on this Mac is said in hobkin's bubble, and the field asks again.
      const asksFolder = goalQuestions(answers.goals ?? []).some(({ id, kind }) => id === question && kind === 'folder')
      const looksForFolder = value !== '' && asksFolder && hasHost
      if (looksForFolder && !(await folderThere(value))) {
        if (!current()) return 'The setup changed.'
        const at = useSetup.getState().tale.at
        setMissing((before) => ({ folder: value, at, tries: (before?.tries ?? 0) + 1 }))
        return null
      }

      if (!current()) return 'The setup changed.'
      setMissing(null)
      replied(question, value)
      return null
    }

    if (ask.field.kind === 'launcher') {
      if (!value) {
        back()
        return null
      }
      const { home } = hostStore.getState()
      setBusy(true)
      try {
        const installed = await runCommand('setup.launcher', { command: value, ...(pi?.launcher ? { replace: pi.launcher } : {}) })
        const host = hostStore.getState()
        if (!current() || host.home !== home || host.link !== 'open') return 'The setup changed.'
        setPi(installed)
        // setup.launcher refreshes the catalog. If the update hasn't reached the window yet, ConnectPanel waits for it.
        const catalog = host.models
        const connected = catalog && hasUsableModel(catalog) ? connectedNames(catalog.providers) : []
        tell('answered', { ...facts, pi: installed, connected })
        return null
      } catch (error) {
        return reasonOf(error)
      } finally {
        setBusy(false)
      }
    }

    if (ask.field.kind === 'name') {
      const refused = await keep({ name: value })
      if (refused) return refused
      if (!current()) return 'The setup changed.'
      answer({ name: value }, facts)
      return null
    }

    // An email left out is not an answer to keep.
    const refused = value ? await keep({ email: value }) : null
    if (refused) return refused
    if (!current()) return 'The setup changed.'
    answer(value ? { email: value } : {}, facts)
    return null
  }

  /**
   * Run it now starts the one routine hobkin offered, once, as `routine.run` does: the report comes later. A refusal,
   * such as background places that are full, is said in the quiet line, and the story goes on.
   */
  const runFirst = async (value: string) => {
    const routine = firstRunOf(written ?? [], smart)
    if (value !== 'run' || !routine) return answer({ firstRun: 'later' }, facts)
    const startedAt = Date.now()
    setBusy(true)
    try {
      await runCommand('routine.run', { id: routine.id })
      if (!currentStep()) return
      firstRun.current = { routineId: routine.id, title: routine.title, startedAt }
      answer({ firstRun: 'run' }, facts)
    } catch (error) {
      if (!currentStep()) return
      // Said once the story is on the beat after, where it stays up.
      answer({ firstRun: 'later' }, facts)
      sayTrouble(`I could not run ${routine.title} now: ${reasonOf(error)}`)
    } finally {
      setBusy(false)
    }
  }

  /**
   * The answer about telemetry: the story goes on at once, and the host keeps it, which makes it hobkin's own
   * setting on the real home. A refusal is said in the quiet line, and nothing is sent.
   */
  const usageChosen = (value: string) => {
    const upload = usageAnswer(value)
    answer({ usage: upload }, facts)
    void keepUsage(upload, (name, args) => runCommand(name, args)).then((trouble) => {
      if (trouble) sayTrouble(trouble)
      else useSettings.getState().setUsageEvents(upload)
    })
  }

  const chosen = (ask: ChoiceAsk, value: string) => {
    if (!currentStep()) return
    if (ask.field === 'more') return answer({ more: value === 'yes' }, facts)
    if (ask.field === 'usage') return usageChosen(value)
    if (ask.field === 'first-run') return void runFirst(value)
    if (ask.field === 'sound') return answer({ sound: value === 'sound-on' }, facts)
    // One of the questions, answered with one of its two words.
    if (typeof ask.field === 'object') return replied(ask.field.reply, value)

    const computer = value as ComputerKind
    // The story goes on at once. If hobkin could not keep it, that is said, since the questions still follow it.
    void keep({ computer }).then((refused) => {
      if (refused) sayTrouble(`I could not keep that in my profile: ${refused}`)
    })
    answer({ computer }, facts)
  }

  // Once up, the Pi panel stays through the Pi step, while hobkin says each install and after one fails, so what it
  // shows of the install is never lost to a new bubble.
  const [piUp, setPiUp] = useState(false)
  if (asking?.kind === 'pi' && !piUp) setPiUp(true)
  if (tale.at !== 'pi' && piUp) setPiUp(false)
  const piPanelShows = tale.at === 'pi' && talking && !leaving && (piUp || asking?.kind === 'pi')

  const picking = asking?.kind === 'pick' ? asking : null
  /** The goals picked before, as bubbles: this time's, or the last setup's, and the person's own words. */
  const goalsBefore = (): string[] => {
    const picked = answers.goals ?? earlier?.goals ?? []
    return [...picked.map((goal) => GOAL_WORDS[goal].bubble), ...(answers.own ?? [])]
  }
  const bubbles = useBubbles(picking, hasHost)
  const offeredFolder = picking && 'projectsIn' in picking.from ? picking.from.projectsIn : null
  const projectsOffer = useMemo(() => offeredFolder !== null && bubbles.state !== 'loading'
    ? { folder: offeredFolder, projects: bubbles.folders } : null, [offeredFolder, bubbles])
  const offerNow = useRef(projectsOffer)
  useLayoutEffect(() => { offerNow.current = projectsOffer }, [projectsOffer])
  const projectQuestion = hasHost && !busy && !signingIn
    ? asking?.kind === 'input' && asking.field.kind === 'reply' && asking.field.question === 'projects-folder'
      ? 'projects-folder' : picking?.question === 'projects' && projectsOffer ? 'projects' : undefined
    : undefined
  useLayoutEffect(() => {
    if (!root.current || !projectQuestion) return
    return bindProjectQuestionCancel(root.current, back)
  })
  const pet = usePet()
  // A list that is given takes bubbles of the user's own. Projects are only the ones that are there.
  const ownAllowed = picking !== null && 'options' in picking.from

  /** A pick answered. Projects are kept by path and handed to work mode, and the story goes on to what it did with them. */
  const pickedFor = (ask: PickAsk, picked: string[]) => {
    if (!currentStep()) return
    // The goals: their bubbles and the person's own words, which count as a project. Their cards are read at once.
    if (ask.question === 'goals') {
      const chosenGoals = goalsOf(picked)
      answer(chosenGoals, facts)
      keepAnswers()
      loadCards(chosenGoals.goals)
      return
    }
    if ('projectsIn' in ask.from && hasHost) {
      // An exiting cloud or a replacement parent is not authority to save a root.
      const state = useSetup.getState()
      if (!state.open || state.tale.at !== tale.at || state.answers.replies['projects-folder']?.trim() !== ask.from.projectsIn || !projectsOffer) return
      const exact = exactProjectPicks(projectsOffer, offerNow.current, ask.from.projectsIn, picked)
      if (exact === null) return
      picks.current = exact
      handToWork(ask.from.projectsIn, exact)
    }
    replied(ask.question, pickedAnswer(picked))
  }

  /** What was typed for a question before, when the user comes back to it, or the last time the setup ran. Own words start the project. */
  const typedBefore = (ask: InputAsk): string => {
    if (ask.field.kind === 'reply' && folderMissing) return folderMissing
    if (ask.field.kind === 'reply' && ask.field.question === 'project') return startingReply(answers, earlier, 'project') || projectStart(answers.own ?? [])
    if (ask.field.kind === 'reply') return startingReply(answers, earlier, ask.field.question)
    if (ask.field.kind === 'launcher') return ''
    return answers[ask.field.kind] ?? ''
  }

  // The public operation uses the live owner and native answer/navigation handlers, never story labels or answer text in its receipt.
  useLayoutEffect(() => {
    const element = root.current
    if (!element) return
    return bindSetupControls(element, (action, mayAct) => {
      const origin = useSetup.getState()
      const current = () => mayAct() && useSetup.getState().open && useSetup.getState().run === origin.run && !useSetup.getState().tale.ended
      const questionOf = (ask: Ask | null | undefined) => ask?.kind === 'input' && ask.field.kind === 'reply' ? ask.field.question : ask?.kind === 'pick' ? ask.question : ask?.kind === 'choice' && typeof ask.field === 'object' ? ask.field.reply : undefined
      const receipt = (effect: SetupControlsReceipt['effect']): SetupControlsReceipt => {
        const now = useSetup.getState()
        const ask = /^q[1-6]$/.test(now.tale.at) ? questionOf(beatOf(now.tale.at, now.answers, facts).ask) : undefined
        const question = ask && ['projects-folder','projects','validation','project','business','job'].includes(ask) ? ask : undefined
        return { op: action.op, step: now.tale.at, line: now.tale.line, effect, ...(question ? {question} : {}) }
      }
      if (!current() || origin.tale !== tale || ('step' in action && action.step !== undefined && action.step !== tale.at)) return
      if (action.op === 'status' || action.op === 'open') return () => current() ? receipt(talking ? 'inspected' : 'opening') : undefined
      if (!talking || !said || leaving || busy || signingIn || !current()) return
      if (action.op === 'skip' || action.op === 'finish') {
        if (action.op === 'skip' ? !skipShows(answers, facts) : tale.at !== 'tour') return
        const target = action.op === 'skip' ? element.querySelector<HTMLElement>('[data-setup-skip]') : element
        if (!target) return
        target.focus({preventScroll:true})
        return () => current() && element.ownerDocument.activeElement === target ? receipt('awaiting-human') : undefined
      }
      const cleanInput = asking?.kind !== 'input' || cleanSetupInput(element, typedBefore(asking))
      if (!cleanInput) return
      if (action.op === 'next' || action.op === 'back') {
        if (action.line !== tale.line) return
        // Cards, picks, sign-ins and installs have their own controls. Writing/finishing must never be entered by navigation.
        if (asking?.kind === 'cards' || asking?.kind === 'pick' || asking?.kind === 'follow-up' || asking?.kind === 'connect' || asking?.kind === 'pi' || asking?.kind === 'needs' || ['writing','routines-need','tour','first-run','usage'].includes(tale.at)) return
        if (action.op === 'next' && !waitsToGoOn) return
        if (action.op === 'next') on(); else back()
        return () => current() && useSetup.getState().tale !== tale && (useSetup.getState().tale.at !== tale.at || useSetup.getState().tale.line !== tale.line) ? receipt('navigated') : undefined
      }
      if (action.op !== 'answer' || !asking || !current() || action.question !== undefined && action.question !== questionOf(asking)) return
      if (asking.kind === 'pick' && 'options' in asking.from) {
        const forms = element.querySelectorAll<HTMLElement>('[data-setup-pick-cloud]')
        if (forms.length !== 1 || forms[0]!.dataset.setupDirty !== 'false') return
        let selected: unknown
        try { selected = JSON.parse(action.value) } catch { return }
        if (!Array.isArray(selected) || selected.length > 40) return
        const exact: string[] = []
        for (const option of selected) {
          if (typeof option !== 'string' || !option.trim() || option !== option.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(option) || exact.some(one => one.toLowerCase() === option.toLowerCase())) return
          if (!asking.from.options.includes(option) && ownOption([...asking.from.options, ...exact], option) !== option) return
          exact.push(option)
        }
        pickedFor(asking, exact)
        return () => current() && useSetup.getState().tale.at !== tale.at ? receipt('answered') : undefined
      }
      if (asking.kind === 'choice' && !['first-run','usage'].includes(String(asking.field)) && asking.options.some(option => option.value === action.value)) {
        const choices = element.querySelectorAll<HTMLElement>('[data-setup-choice]')
        const exact = [...choices].filter(node => node.getAttribute('data-setup-choice') === action.value)
        if (choices.length !== 2 || exact.length !== 1 || [...choices].some(node => node.matches(':disabled,[aria-disabled=true]')) || !current()) return
        chosen(asking, action.value)
        return () => current() && useSetup.getState().tale.at !== tale.at ? receipt('answered') : undefined
      }
      if (asking.kind !== 'input' || asking.field.kind === 'launcher' || asking.field.kind === 'reply' && asking.field.question === 'projects-folder' || !cleanInput || checkAnswer(asking.field.kind, action.value)) return
      let kept = false
      const same = () => current() && useSetup.getState().tale === tale
      void typed(asking, action.value, same).then(problem => { kept = problem === null }, () => {})
      return () => current() && kept && useSetup.getState().tale.at !== tale.at ? receipt(asking.field.kind === 'reply' || !action.value ? 'answered' : 'saved') : undefined
    })
  })

  const perform = (action: TaleKey, pair: ReturnType<typeof optionPair>) => {
    switch (action.do) {
      case 'on':
        return on()
      case 'back':
        return back()
      case 'cancel-signin':
        return void runCommand('signin.cancel').catch(() => {})
      case 'reach': {
        const button = pair?.[action.side]
        if (!button || button.disabled) return
        button.focus({ preventScroll: true })
        if (asking?.kind === 'choice') setCursor({ question: tale, side: action.side })
        return
      }
      case 'confirm':
        // Use the same disabled check, sound, animation and single answer as a pointer press.
        if (reached) pair?.[reached].click()
        return
    }
  }

  // The setup is a portal on the body. Listen there, not just inside the dialog: a lost first arrow
  // cannot be recovered by moving focus back on the next animation frame.
  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    const dialog = root.current
    const target = event.target
    if (!dialog || event.defaultPrevented || event.isComposing || !(target instanceof Element) || !currentStep()) return
    if (!setupOwnsKey(dialog, target)) return
    wakeCharacter()
    const press = {
      key: setupKey(event),
      meta: event.metaKey,
      ctrl: event.ctrlKey,
      alt: event.altKey,
      shift: event.shiftKey,
    }
    if (press.key === 'Tab' && reached) setCursor(null)
    const control = controlOf(target)
    const sideways = press.key === 'ArrowLeft' || press.key === 'ArrowRight'
    const confirm = reached !== null && (press.key === 'Enter' || press.key === ' ') &&
      (target === dialog || target === document.body || target.matches('[data-setup-choice]'))
    // Pi can keep its panel on screen while the next package question is still being spoken.
    const kind = piPanelShows ? 'pi' : asking?.kind
    const pair = (sideways || confirm) && !control.typing ? optionPair(dialog, target, kind) : null
    const action = resolveTaleKey(press, { ...control, asking: kind ?? null, paired: !!pair, reached: confirm, signingIn, busy })
    if (!action) return

    event.preventDefault()
    if (event.repeat && action.do === 'confirm') return
    perform(action, pair)
  })
  useLayoutEffect(() => {
    const listen = (event: KeyboardEvent) => keyDown(event)
    document.body.addEventListener('keydown', listen, true)
    return () => document.body.removeEventListener('keydown', listen, true)
  }, [])

  const onClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest(OWN_CLICKS)) return
    on()
  }

  // The character flies to the message input. A first conversation gets the keyboard instead of a tour.
  const [home, setHome] = useState<Seat | null>(null)
  useEffect(() => {
    if (!leaving) return
    setHome(homeOfFace())
    leave()

    // Ended while Pi is missing, or told to the end with no account, the setup is unfinished: it opens again where Pi
    // and the account are, and no tour starts.
    const ended = tale.ended === 'done' ? 'done' : 'skipped'
    const as = endedAs(ended, facts.connected.length > 0, (!hasHost || facts.pi !== null) && !piBlocks(facts.pi))
    const { home: leavingHome, epoch } = hostStore.getState()
    const handOver = () => {
      const current = hostStore.getState()
      const sameHost = current.home === leavingHome && current.epoch === epoch
      const visit = sameHost && as === 'finished' ? firstVisit(origin, current, writing.sent.current) : null
      // A real connection during a replay may still offer advice, but must not turn it into a first visit.
      if (visit || !sameHost || useFirstVisit.getState()?.first) useFirstVisit.setState(visit, true)
      close(as)
      if (!sameHost) return

      // Retrying a refused routine request belongs to setup, not to the optional tour.
      if (ended === 'done' && as === 'finished') {
        void writing.retry.current?.then((retry) => {
          const host = hostStore.getState()
          if (retry && retry.run === useSetup.getState().run && retry.home === host.home && isLive(host) && host.model === 'live') {
            void useChat.getState().send(retry.text)
          }
        })
      }
      if (!tourFollows(ended, as, visit !== null)) return
      const workFolder = worked !== null && worked !== 'failed' && worked.folder.saved !== null
      useTour.getState().startWith({ work: goals.includes('code') || workFolder, firstRun: firstRun.current })
    }
    const timer = setTimeout(handOver, still ? HAND_OFF_MS.fade : HAND_OFF_MS.flight)
    return () => clearTimeout(timer)
    // Once, as the story ends, with what was answered by then.
  }, [leaving])

  // A step that holds the story until Pi or an account is here marks the setup unfinished at once, so a window closed
  // there opens the setup again before it. Ending the setup marks it again, finished or not.
  const holds = holdsAt(tale.at, facts)
  useEffect(() => {
    if (holds) markSetupEnded('unfinished', useSetup.getState().answers.computer)
  }, [holds])

  // Good news is cheered: an account found or connected, Pi ready.
  const cheering = beat.mood === 'celebrating' && talking && !leaving
  useEffect(() => {
    if (cheering) playStory('cheer')
  }, [cheering, tale.at])

  // While the cards are up hobkin stands on the hill at the side, and its bubble fits between the window's edge and them.
  const onCards = tale.at.startsWith('cards-')
  const beside = cardsStage(viewport)
  const stage = onTheGround(onCards ? beside.seat : stageFor(viewport))
  const petTop = { x: stage.x, y: stage.y - FACE * stage.scale * topShare(isPet(pet) ? PET_TOP[pet] : 38) }
  // The two choices float in the sky, either side of what hobkin says, clear of it and inside the window.
  const choicesAt = { x: stage.x, y: Math.max(petTop.y - CHOICES.above, CHOICES.top) }
  const choicesApart = Math.min(clamp(viewport.width * 0.27, CHOICES.nearest, CHOICES.farthest), viewport.width / 2 - CHOICES.edge)
  const mood = faceFor(beat.mood, { leaving, signingIn, busy })
  const storyShows = talking && !leaving
  // Skip setup waits for Pi and a model account. It sits alone in the corner, so its coming moves nothing.
  const canSkip = skipShows(answers, facts) && !(busy && (tale.at === 'launcher' || tale.at === 'needs'))
  const launcherButton = liveHost && !signingIn && offersLauncher(tale.at, facts) ? (
    <Button variant="ghost" size="lg" className="px-3.5" onClick={() => { if (currentStep()) tell('open-launcher', facts) }}>
      {pi?.launcher ? 'Change company command' : 'Use a company command'}
    </Button>
  ) : null

  return (
    <MotionConfig reducedMotion={REDUCED_MOTION[movement]}>
      <div
        ref={root}
        role="dialog"
        aria-modal="true"
        aria-label="Set up Hobkin"
        data-ui-drive-overlay="setup"
        data-setup-step={tale.at}
        data-setup-line={tale.line}
        data-setup-ask={asking?.kind}
        data-setup-ready={String(talking && !leaving && !busy && !signingIn && said)}
        data-setup-project-question={projectQuestion}
        tabIndex={-1}
        onPointerDownCapture={wakeCharacter}
        onClick={onClick}
        className={cn('fixed inset-0 z-[45] overflow-hidden text-foreground outline-none select-none-chrome', leaving && 'pointer-events-none')}
      >
        {/* The window's own background, over the app. It fades as the setup hands over, and the app is there. */}
        <motion.div
          aria-hidden="true"
          className="absolute inset-0 bg-background"
          initial={origin === 'again' ? { opacity: 0 } : false}
          animate={{ opacity: leaving ? 0 : 1 }}
          transition={coverFade(leaving, still)}
        />

        <World phase={phase} leaving={leaving} still={still}>
          {/* Its shadow on the hill, so it stands on the ground. In front of the hill, behind the character. */}
          <div
            className={cn('absolute h-4 w-[128px] rounded-[50%] bg-black/30 blur-[6px] transition-opacity duration-300 ease-out', storyShows ? 'opacity-100' : 'opacity-0')}
            style={{ left: stage.x - 64, top: stage.y + footBelow(stage.scale) - 9, zIndex: LAYER.hill + 1 }}
          />
          <Actor
            act={act}
            arrival={arrival}
            seat={stage}
            home={home}
            mood={mood}
            beat={tale.at}
            still={still}
            followWithin={root}
            onArrived={arrived}
          />
        </World>

        {storyShows ? <Bubble id={bubble} line={line} detail={beat.detail} said={said} waits={waitsToGoOn} above={petTop} maxWidth={onCards ? beside.bubbleWidth : undefined} still={still} /> : null}

        {asking?.kind === 'choice' ? (
          <Choices
            key={tale.at}
            label={spoken}
            options={asking.options}
            around={choicesAt}
            apart={choicesApart}
            reached={reached}
            onLeave={side => { if (reached === side) setCursor(null) }}
            onChoose={(value) => chosen(asking, value)}
            onPicked={asking.field === 'sound' ? (value) => { if (currentStep()) chooseStorySound(value === 'sound-on') } : undefined}
            still={still}
          />
        ) : null}

        <AnimatePresence>
          {asking?.kind === 'input' ? (
            <AnswerField
              // By the bubble, so a field that asks again after a folder that is not there starts anew.
              key={bubble}
              ask={asking}
              label={spokenText(line)}
              initial={typedBefore(asking)}
              onAnswer={(text) => typed(asking, text)}
              still={still}
            />
          ) : null}
          {picking ? (
            <PickCloud
              key={`${tale.at}:${bubbles.state}:${projectsOffer?.folder ?? ''}`}
              label={spokenText(line)}
              options={bubbles.options}
              projectFolders={projectsOffer && hasHost ? projectsOffer.projects : undefined}
              state={bubbles.state}
              note={bubbles.note}
              initial={picking.question === 'goals' ? goalsBefore() : projectsOffer && hasHost
                ? retainedProjectNames(answers.replies['projects'] !== undefined ? picks.current : earlier?.projects ?? [], bubbles.folders)
                : picksOf(startingReply(answers, earlier, picking.question), bubbles.options, ownAllowed)}
              allowOwn={ownAllowed}
              remark={picking.note}
              top={stage.y + footBelow(stage.scale) + 28}
              onAnswer={(picked) => pickedFor(picking, picked)}
              still={still}
            />
          ) : null}
          {tale.at === 'writing' && storyShows ? (
            <FollowUps
              key={facts.asked?.revision ?? 'writing'}
              label={spokenText(line)}
              ask={asking?.kind === 'follow-up' ? asking : null}
              top={stage.y + footBelow(stage.scale) + 28}
              onAnswer={(id, reply) => writing.answer(id, reply, facts.asked?.revision)}
              onEnough={writing.enough}
              still={still}
            />
          ) : null}
          {asking?.kind === 'cards' ? (
            <CardsScreen
              key={asking.goal}
              group={cards?.find(({ goal }) => goal === asking.goal) ?? { goal: asking.goal, starters: [], more: [] }}
              picks={picksNow}
              onPicks={(next) => {
                if (!currentStep()) return
                useSetup.getState().note({ cards: next })
                keepAnswers()
              }}
              work={answers.computer === 'work'}
              area={beside.area}
              wide={beside.wide}
              onDone={() => { if (currentStep()) tell('answered', facts) }}
              onBack={back}
              still={still}
            />
          ) : null}
          {asking?.kind === 'go' && (!checkingPi || discovery.failed) ? (
            <GoOn key={tale.at} label={checkingPi ? 'Try again' : asking.label} onGo={on} still={still} />
          ) : null}
          {piPanelShows && pi ? (
            <PiPanel
              key="pi"
              pi={pi}
              launcherButton={launcherButton}
              onState={(next) => { if (currentStep()) setPi(next) }}
              onDone={(outcome) => { if (currentStep()) answer({ pi: outcome }, facts) }}
              onBusy={setBusy}
              still={still}
            />
          ) : null}
          {asking?.kind === 'connect' ? (
            <ConnectPanel
              key="connect"
              launcherButton={launcherButton}
              onDone={() => { if (currentStep()) answer({ account: 'connected' }, facts) }}
              still={still}
            />
          ) : null}
          {asking?.kind === 'needs' ? (
            <NeedsPanel
              key="needs"
              top={stage.y + footBelow(stage.scale) + 28}
              onDone={() => { if (currentStep()) tell('answered', facts) }}
              onBusy={setBusy}
              still={still}
            />
          ) : null}
        </AnimatePresence>

        <motion.div
          data-tauri-drag-region=""
          data-own=""
          className="absolute inset-x-0 top-0 z-[90] flex h-14 items-center justify-end"
          initial={{ opacity: 0 }}
          animate={{ opacity: storyShows ? 1 : 0 }}
          transition={tween.exit}
        >
          {storyShows && canSkip ? (
            <Button data-setup-skip="" variant="ghost" className="mt-1 mr-4" tabIndex={talking ? 0 : -1} onClick={() => tell('skip', facts)}>
              Skip setup
            </Button>
          ) : null}
        </motion.div>

        {quietLine ? (
          <p role="status" className="absolute inset-x-0 bottom-2 z-[90] mx-auto w-fit max-w-[70ch] rounded-full bg-card px-3 py-1 text-center text-[12px] text-muted-foreground shadow-panel">
            {quietLine}
          </p>
        ) : null}
        <p className="sr-only" aria-live="polite">
          {storyShows ? spoken : ''}
        </p>
      </div>
    </MotionConfig>
  )
}

const GO_LANDED = 'translateX(-50%) translateY(0px) scale(1)'

/** The one button under a bubble that only asks to go on, such as "Ready?". Enter passes it too. */
function GoOn({ label, onGo, still }: { label: string; onGo: () => void; still: boolean }) {
  return (
    <motion.div
      initial={{ opacity: 0, transform: still ? GO_LANDED : 'translateX(-50%) translateY(28px) scale(0.96)' }}
      animate={{ opacity: 1, transform: GO_LANDED, transition: { transform: spring.rise, opacity: tween.enter } }}
      exit={{ opacity: 0, transform: still ? GO_LANDED : 'translateX(-50%) translateY(14px) scale(0.98)', transition: tween.exit }}
      className="absolute bottom-[9vh] left-1/2 z-[80]"
    >
      <Button size="lg" className="h-12 gap-2.5 px-7 text-[15px]" onClick={onGo}>
        {label}
        <Kbd className="bg-foreground/10 text-primary-foreground">↵</Kbd>
      </Button>
    </motion.div>
  )
}

/**
 * Keeps the keyboard inside the setup. A control that goes away with the keyboard on it, such as a choice that was
 * picked or the field of a question that was answered, would leave it on the page, where the frame's keys would
 * take it. It goes back to the control it was last on when that is still there, and to the setup itself otherwise.
 */
function useKeyboardKept(root: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const element = root.current
    if (!element) return
    let last: HTMLElement | null = null

    const reachable = (control: HTMLElement) => {
      const onThePage = control.isConnected && control.getClientRects().length > 0
      const usable = !control.closest('[inert]') && !control.hasAttribute('disabled')
      return onThePage && usable
    }
    const rescue = () => {
      const active = document.activeElement
      const nowhere = active === null || active === document.body
      // A window of the app over the setup keeps the keyboard it has.
      const held = !nowhere && (element.contains(active) || active.closest('[role="dialog"]') !== null)
      if (held) return

      const target = last && reachable(last) ? last : element
      target.focus({ preventScroll: true })
    }
    const onFocusIn = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement) last = event.target === element ? null : event.target
    }
    const onFocusOut = (event: FocusEvent) => {
      if (!event.relatedTarget) requestAnimationFrame(rescue)
    }

    const timer = setInterval(rescue, 250)
    element.addEventListener('focusin', onFocusIn)
    // On the document, so the keyboard leaving a window over the setup is seen too.
    document.addEventListener('focusout', onFocusOut, true)
    return () => {
      clearInterval(timer)
      element.removeEventListener('focusin', onFocusIn)
      document.removeEventListener('focusout', onFocusOut, true)
    }
  }, [root])
}
