import { AnimatePresence, motion } from 'motion/react'
import { Check, ListChecks, PenLine } from 'lucide-react'
import { flushSync } from 'react-dom'
import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { focusHome } from '@/app/focus-home.ts'
import { stillVariants, useStill } from '@/app/still.ts'
import { Hob } from '@/avatar/Hob.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { play } from '@/features/sound/index.ts'
import { useChat } from '@/features/chat/chat-store.ts'
import { useAgentPrompt } from '@/features/chat/prompt-target.ts'
import { useSetup } from '@/features/onboarding/store.ts'
import { useTour } from '@/features/tour/store.ts'
import { spring, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { stepReplyProblem, type QuestionStep, type StepReply } from '../../../../shared/protocol/question.ts'
import { CardFactsLine, ChoiceText, PickMark } from './CardParts.tsx'
import { WAIT_MS, askerName, onSheet, shouldPeek, timeLeft, type Choice, type Question } from './queue.ts'
import { answersOf, draftOf, finalAnswer, give, goTo, keyIntent, replyWords, reviewing, severalReply, startProgress, stepsOf, toggle, type Draft, type KeyIntent, type Progress } from './steps.ts'
import { useQuestions } from './store.ts'
import { watchAskTyping } from './typing.ts'
// Hobkin's own questions rise on this sheet, and the answers go back to it (022 S4).
import './host-bridge.ts'
import { hostStore } from '@/lib/host/client.ts'
import { markNativeQuestionTerminal, mountQuestionDrive, orderedReply } from './drive.ts'
import type { QuestionWindowAction, QuestionWindowReceipt } from '../../../../packages/hobkin/src/cli/question-window-contract.mjs'

const TICK_MS = 250
/** After this long without a key or a pointer move in the sheet, the user counts as idle again. */
const ENGAGED_MS = 4000
/** How far a step slides as the next one pushes it aside. */
const STEP_TRAVEL = 36
/** The rows' shared corner, a step below the sheet's own. */
const ROW = 'rounded-[18px]'

/** A covered or disconnected window does not own an actionable question. */
function currentHostQuestion() {
  const host = hostStore.getState()
  return host.link === 'open' && !useSetup.getState().open && !useTour.getState().open && document.visibilityState === 'visible' ? host.question : null
}

/**
 * A question from Hobkin, on a surface of its own: a sheet that rises from the bottom of the window while
 * everything behind it blurs, so the question reads the same over any screen. Questions asked together come up in a
 * row on the same sheet, one step at a time, and go back together after a review. Spec: 022-questions.
 */
export function QuestionSheet() {
  const queue = useQuestions((state) => state.queue)
  const freshWait = useQuestions((state) => state.freshWait)
  // The first-run setup and its tour cover the window, and the frame under them is out of reach. The sheet steps
  // aside until both are gone, so a question nobody can see never runs out its wait into Action Items.
  const setupOpen = useSetup((state) => state.open)
  const touring = useTour((state) => state.open)
  const covered = setupOpen || touring
  const question = onSheet(queue, covered)
  const mainPromptOpen = useChat((state) => state.draft.place === 'editor')
  const agentPromptOpen = useAgentPrompt((state) => state.agent !== null)
  const promptOpen = mainPromptOpen || agentPromptOpen
  const still = useStill()
  const [typing, setTyping] = useState(false)
  const opened = useQuestions(state => state.opened)
  const id = question?.revision ?? question?.id
  const lastHeard = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (id && id !== lastHeard.current && document.hasFocus() && document.visibilityState === 'visible') {
      lastHeard.current = id
      play('chime')
    }
  }, [id])
  useEffect(() => watchAskTyping(document, setTyping), [])
  useEffect(() => {
    if ((!promptOpen && !typing) || !id) useQuestions.setState({ opened: id })
  }, [promptOpen, typing, id])
  const peek = question && shouldPeek(id!, promptOpen, typing, opened)
  useLayoutEffect(() => {
    if (!question?.revision || !peek) return
    const { id, revision, from } = question
    const steps = stepsOf(question)
    return mountQuestionDrive({ revision, current: currentHostQuestion, apply: (action) => {
      if (action.op !== 'current' && action.op !== 'open') return null
      if (action.op === 'open') flushSync(() => useQuestions.setState({ opened: revision }))
      return { op:action.op,id,revision,from,state:'waiting',at:0,steps,given:steps.map(()=>null) }
    } })
  }, [question, peek])

  // Stepping aside and coming back, the question gets its whole wait.
  useEffect(() => {
    freshWait()
  }, [covered, freshWait])

  return (
    <AnimatePresence>
      {question && peek ? (
        <div key={`peek:${id}`} className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center px-4">
          <motion.button
            type="button"
            data-ui-question-peek={question.revision}
            aria-label="Open waiting question"
            onClick={() => useQuestions.setState({ opened: id })}
            initial={still ? false : { y: 4 }}
            animate={{ y: still ? 0 : [4, 0, 2] }}
            transition={{ duration: 0.24, ease: 'easeOut' }}
            className="pointer-events-auto flex h-7 w-full max-w-[760px] items-center justify-center gap-2 rounded-t-[30px] border border-b-0 border-input bg-popover font-label text-[12px] font-medium text-muted-foreground shadow-float"
          >
            <span aria-hidden="true" className="grid size-4 place-items-center rounded-full bg-primary text-[10px] font-bold text-primary-foreground">
              ?
            </span>
            {waitingWords(question)}
          </motion.button>
        </div>
      ) : question ? (
        <Sheet key={question.revision ?? question.id} question={question} at={1} of={queue.waiting.length} left={timeLeft(queue)} />
      ) : null}
    </AnimatePresence>
  )
}

/** What the folded sheet says while a question waits for the user to finish typing. */
function waitingWords({ from, steps }: Question): string {
  const many = steps?.length ?? 1
  return `${many > 1 ? `${many} questions` : 'A question'} from ${askerName(from)}`
}

function Sheet({ question, at, of, left }: { question: Question; at: number; of: number; left: number }) {
  const still = useStill()
  const answer = useQuestions((state) => state.answer)
  const defer = useQuestions((state) => state.defer)
  const tick = useQuestions((state) => state.tick)
  const freshWait = useQuestions((state) => state.freshWait)
  const steps = useMemo(() => stepsOf(question), [question])
  const inSet = steps.length > 1
  // Hobkin's pick is a plain question's. Questions asked in steps come without one.
  const pick = question.steps ? undefined : question.recommended
  const [progress, setProgress] = useState<Progress>(() => startProgress(steps))
  const [drafts, setDrafts] = useState<Draft[]>(() => steps.map((step) => draftOf(step, null, pick)))
  const lists = useRef<(HTMLDivElement | null)[]>([])
  const fields = useRef<(HTMLInputElement | null)[]>([])
  const review = useRef<HTMLDivElement | null>(null)
  const touchedAt = useRef(0)
  const trustedGesture = useRef(false)
  const primaryControl = useRef<HTMLButtonElement>(null)
  const laterControl = useRef<HTMLButtonElement>(null)
  const onReview = reviewing(progress)
  const step = onReview ? null : steps[progress.at]!
  const draft = onReview ? null : drafts[progress.at]!
  const typedHere = (draft?.typed.length ?? 0) > 0

  // The sheet hands the keyboard back home when it leaves.
  useEffect(() => {
    return () => {
      requestAnimationFrame(() => {
        if (document.activeElement === document.body) focusHome()
      })
    }
  }, [])

  // A step coming on screen gets its own whole wait, and takes the keyboard where its draft is: the review, the field or the choices.
  // Use preventScroll so WebKit never scrolls the root window while the sheet slides in from translateY(100%).
  const arrive = useEffectEvent((at: number) => {
    freshWait()
    if (at === steps.length) {
      review.current?.focus({ preventScroll: true })
      return
    }

    const shown = steps[at]
    const kept = drafts[at]
    if (!shown || !kept) return
    if (kept.selected === shown.choices.length) fields.current[at]?.focus({ preventScroll: true })
    else lists.current[at]?.focus({ preventScroll: true })
  })
  useEffect(() => {
    arrive(progress.at)
  }, [progress.at])

  // Hobkin's 30 seconds. They run only while the user leaves the sheet alone, measuring elapsed wall time so throttled
  // timers in an occluded WebKit window still expire on schedule instead of stretching past the host's abort deadline.
  useEffect(() => {
    let last = Date.now()
    const timer = setInterval(() => {
      const now = Date.now()
      const elapsed = Math.max(0, now - last)
      last = now
      const engaged = now - touchedAt.current < ENGAGED_MS || typedHere
      tick(elapsed, engaged)
    }, TICK_MS)
    return () => clearInterval(timer)
  }, [tick, typedHere])

  const touch = () => {
    touchedAt.current = Date.now()
  }
  const stillCurrent = () => !question.revision || hostStore.getState().question?.revision === question.revision
  const later = () => {
    if (!stillCurrent()) return
    if (!question.workStart && question.revision && trustedGesture.current) markNativeQuestionTerminal(question.revision, 'deferred')
    defer(question.id)
  }

  const send = (answers: readonly StepReply[]) => {
    const trusted = trustedGesture.current
    trustedGesture.current = false
    const given = finalAnswer(question, answers)
    if (question.workStart && (!trusted || currentHostQuestion()?.revision !== question.revision)) return
    if (given && stillCurrent()) {
      if (question.revision && trusted) markNativeQuestionTerminal(question.revision, 'answered')
      answer(question.id, given)
    }
  }

  const setDraft = (index: number, change: Partial<Draft>) => {
    setDrafts((all) => all.map((each, place) => (place === index ? { ...each, ...change } : each)))
  }

  /** Gives the step on screen its answer. A lone question goes at once. In a set, the next step still unanswered comes, or the review. */
  const commit = (reply: StepReply) => {
    const index = progress.at
    const next = give(progress, steps, index, reply)
    if (next === progress) return
    const answers = inSet ? null : answersOf(next)
    if (answers) return send(answers)
    setDraft(index, draftOf(steps[index]!, next.given[index] ?? null))
    setProgress(next)
  }

  /** Moves the selection from the keyboard, and the keyboard with it: into the field, or onto the choices. */
  const select = (to: number) => {
    if (!step) return
    setDraft(progress.at, { selected: to })
    if (to === step.choices.length) fields.current[progress.at]?.focus({ preventScroll: true })
    else lists.current[progress.at]?.focus({ preventScroll: true })
  }

  /** The pointer selects the row it is over, and leaves the keyboard where it is. Not while the user types in the field. */
  const hover = (index: number, place: number) => {
    const typing = document.activeElement === fields.current[index]
    if (!typing && drafts[index]?.selected !== place) setDraft(index, { selected: place })
  }

  /** Answers the step with what is selected, picked or typed in it. Nothing goes for an empty field. */
  const done = () => {
    if (!step || !draft) return
    const choice = step.choices[draft.selected]
    if (step.multiple) {
      const reply = severalReply(draft.picks, draft.typed) ?? (choice ? { values: [choice.value] } : null)
      if (reply) commit(reply)
    } else if (choice) commit({ value: choice.value })
    else if (draft.typed.trim()) commit({ typed: draft.typed })
  }

  /** Answers with a choice, or with the field's words when the field is the row chosen. */
  const choose = (index: number) => {
    const choice = step?.choices[index]
    if (choice) commit({ value: choice.value })
    else done()
  }

  const flip = (index: number) => {
    const choice = step?.choices[index]
    if (step && draft && choice) setDraft(progress.at, { picks: toggle(step, draft.picks, choice.value), selected: index })
  }

  const sendAll = () => {
    const answers = answersOf(progress)
    if (answers) send(answers)
  }

  const go = (to: number) => {
    const next = goTo(progress, to)
    if (next !== progress) setProgress(next)
  }

  const act = (intent: KeyIntent) => {
    if (intent.kind === 'later') later()
    else if (intent.kind === 'choose') choose(intent.index)
    else if (intent.kind === 'toggle') flip(intent.index)
    else if (intent.kind === 'move') select(intent.to)
    else if (intent.kind === 'done') done()
    else if (intent.kind === 'step') go(intent.to)
    else if (intent.kind === 'type') select(step?.choices.length ?? 0)
    else sendAll()
  }

  // The CLI can stage exact drafts and point at native controls; only a human presses Answer, Send answers, or Later.
  const applyDrive = (action: QuestionWindowAction): QuestionWindowReceipt | null => {
    if (!question.revision) return null
    let next = progress
    let state: QuestionWindowReceipt['state'] = onReview ? 'review' : 'open'
    if (action.op === 'answer') {
      if (action.answers.length !== steps.length || action.answers.some((reply,index) => {
        const step = steps[index]!
        return stepReplyProblem(step, reply) || !orderedReply(step.choices, reply) || (step.multiple === true && 'value' in reply)
      })) return null
      touch()
      next = {at:inSet ? steps.length : 0,given:[...action.answers]}
      flushSync(() => {
        setDrafts(steps.map((step,index) => draftOf(step, action.answers[index]!)))
        setProgress(next)
      })
      state = inSet ? 'review' : 'open'
    } else if (action.op === 'step' || action.op === 'review') {
      if (!inSet || (action.op === 'step' && action.step > steps.length) || (action.op === 'review' && !answersOf(progress))) return null
      next = goTo(progress, action.op === 'review' ? steps.length : action.step-1)
      flushSync(() => setProgress(next))
      state = reviewing(next) ? 'review' : 'open'
      touch()
    } else if (action.op === 'submit') {
      if (!answersOf(progress) || (inSet && !onReview) || !primaryControl.current || primaryControl.current.disabled) return null
      if (!inSet && step && draft) {
        const choice = step.choices[draft.selected]
        const reply = step.multiple ? severalReply(draft.picks, draft.typed) : choice ? {value:choice.value} : draft.typed.trim() ? {typed:draft.typed.trim()} : null
        if (!reply || JSON.stringify(reply) !== JSON.stringify(progress.given[0])) return null
      }
      primaryControl.current.focus({ preventScroll: true })
      if (document.activeElement !== primaryControl.current) return null
      state = 'human-submit'
      touch()
    } else if (action.op === 'defer') {
      if (!laterControl.current) return null
      laterControl.current.focus({ preventScroll: true })
      if (document.activeElement !== laterControl.current) return null
      state = 'human-later'
      touch()
    }
    return {op:action.op,id:question.id,revision:question.revision,from:question.from,state,at:next.at,steps,given:next.given}
  }
  useLayoutEffect(() => {
    if (!question.revision) return
    return mountQuestionDrive({ revision:question.revision, current:currentHostQuestion, apply: applyDrive })
  })

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    trustedGesture.current = event.nativeEvent.isTrusted
    touch()
    if (event.nativeEvent.isComposing || (question.workStart && (!event.nativeEvent.isTrusted || event.repeat))) return
    if ((event.metaKey || event.ctrlKey || event.altKey) && event.key !== 'Escape') return
    // A button pressed from the keyboard takes its own Enter and Space.
    if ((event.key === 'Enter' || event.key === ' ') && (event.target as HTMLElement).closest('button')) return
    const intent = keyIntent(
      event.key,
      {
        steps: steps.length,
        at: progress.at,
        choices: step?.choices.length ?? 0,
        multiple: step?.multiple === true,
        other: step?.other === true,
        selected: draft?.selected ?? 0,
        inField: event.target === fields.current[progress.at],
      },
      { shift: event.shiftKey },
    )
    if (!intent) return
    // A letter lands in the field it moves to.
    if (intent.kind !== 'type') event.preventDefault()
    act(intent)
  }

  const primary = primaryLabel(progress, inSet)
  const ready = onReview || (step !== null && draft !== null && canAnswer(step, draft))

  return (
    <motion.div
      role="dialog"
      aria-modal="true"
      data-ask-sheet=""
      data-ui-question-sheet={question.revision}
      data-ui-drive-overlay="question"
      aria-label={question.question}
      className="fixed inset-0 z-50"
      initial="away"
      animate="here"
      exit="away"
      variants={{ away: {}, here: {} }}
      onPointerMove={touch}
      onClickCapture={(event) => { trustedGesture.current = event.nativeEvent.isTrusted }}
      onKeyDown={onKeyDown}
    >
      {/* The window behind blurs and darkens in the same movement as the sheet rises. A click there puts the question off. */}
      <motion.div
        className="absolute inset-0"
        variants={{ away: { backdropFilter: 'blur(0px)' }, here: { backdropFilter: 'blur(10px)' } }}
        transition={spring.screen}
      />
      <motion.div
        className="absolute inset-0 bg-scrim"
        variants={{ away: { opacity: 0 }, here: { opacity: 1 } }}
        transition={spring.screen}
        onClick={later}
      />

      <div className="pointer-events-none absolute inset-x-0 bottom-0 flex justify-center px-4">
        {/* A click on a part of it that takes no focus, such as the header, keeps the keyboard on the sheet. */}
        <motion.section
          tabIndex={-1}
          className="pointer-events-auto relative flex max-h-[calc(100dvh-24px)] w-full max-w-[760px] flex-col overflow-hidden rounded-t-[30px] bg-popover text-popover-foreground shadow-float outline-none"
          variants={stillVariants(
            {
              away: { opacity: 0, transform: 'translateY(100%)', transition: { transform: spring.screenExit, opacity: { duration: 0.2 } } },
              here: { opacity: 1, transform: 'translateY(0%)', transition: { transform: spring.screen, opacity: tween.enter } },
            },
            still,
          )}
        >
          {/* The time left before the question moves to Action Items. It holds while the user chooses or types. */}
          <div className="absolute inset-x-0 top-0 h-[3px] bg-border/50">
            <div
              className="h-full origin-left bg-primary transition-transform duration-[250ms] ease-linear"
              style={{ transform: `scaleX(${left / WAIT_MS})` }}
            />
          </div>

          <header className="flex items-center gap-3 px-8 pt-7">
            <Hob mood="listening" size={40} />
            <div className="min-w-0 flex-1">
              <p className="eyebrow">{question.from === 'hobkin' ? 'Hobkin asks' : 'Hobkin asks, for'}</p>
              {question.from === 'hobkin' ? null : <p className="truncate font-label text-[14px] font-medium">{question.from}</p>}
            </div>
            {of > 1 ? (
              <span className="text-[12px] text-muted-foreground tabular-nums">
                {at} of {of}
              </span>
            ) : null}
          </header>

          {inSet ? <StepTabs steps={steps} progress={progress} group={`ask-tab-${question.id}`} still={still} onGo={go} /> : null}

          {/* Every step stays in place, stacked, so the sheet keeps the height of its tallest and only the step on screen shows. */}
          <div className="scroll-quiet grid min-h-0 flex-1 grid-cols-1 overflow-x-hidden overflow-y-auto overscroll-contain px-8 pt-5 pb-1 [overflow-wrap:anywhere]">
            {steps.map((each, index) => (
              <Pane key={index} index={index} at={progress.at} still={still}>
                <StepBody
                  question={question}
                  step={each}
                  listId={`ask-${question.id}-${index}`}
                  draft={drafts[index]!}
                  given={progress.given[index] ?? null}
                  inSet={inSet}
                  still={still}
                  listRef={(node) => {
                    lists.current[index] = node
                  }}
                  fieldRef={(node) => {
                    fields.current[index] = node
                  }}
                  onPress={(place) => (each.multiple ? flip(place) : choose(place))}
                  onHover={(place) => hover(index, place)}
                  onType={(typed) => setDraft(index, { typed })}
                  onFieldFocus={() => setDraft(index, { selected: each.choices.length })}
                />
              </Pane>
            ))}
            {inSet ? (
              <Pane index={steps.length} at={progress.at} still={still}>
                <ReviewList listRef={review} steps={steps} progress={progress} from={askerName(question.from)} onGo={go} />
              </Pane>
            ) : null}
          </div>

          <footer className="flex items-center gap-2 px-8 pt-4 pb-6">
            <Hints step={step} steps={steps.length} />
            <Button ref={laterControl} variant="ghost" size="lg" tabIndex={-1} onClick={later} className="gap-2 px-3">
              {question.workStart ? 'Dismiss' : 'Later'}
              <Kbd className="bg-secondary">esc</Kbd>
            </Button>
            <Button ref={primaryControl} size="lg" tabIndex={-1} disabled={!ready} onClick={() => (onReview ? sendAll() : done())} className="gap-2 pr-2 pl-4">
              {primary}
              <Kbd className="bg-primary-foreground/15 text-primary-foreground">↵</Kbd>
            </Button>
          </footer>
        </motion.section>
      </div>
    </motion.div>
  )
}

/** What the main button says: what Enter does where the user is. */
function primaryLabel(progress: Progress, inSet: boolean): string {
  if (reviewing(progress)) return 'Send answers'
  if (!inSet) return 'Answer'

  const othersAnswered = progress.given.every((given, place) => place === progress.at || given !== null)
  return othersAnswered ? 'Review' : 'Next'
}

/** Whether Enter would answer the step: a choice is selected, words are typed, or a step that takes several has picks. */
function canAnswer(step: QuestionStep, draft: Draft): boolean {
  const onChoice = draft.selected < step.choices.length
  const hasWords = draft.typed.trim().length > 0
  const hasPicks = step.multiple === true && draft.picks.length > 0
  return onChoice || hasWords || hasPicks
}

/**
 * One question on the sheet: its words, what its card says, and its choices, with the field for the user's own words.
 * Hobkin's pick, its reason and the card's facts belong to a plain question, so questions in a row show none.
 */
function StepBody({
  question,
  step,
  listId,
  draft,
  given,
  inSet,
  still,
  listRef,
  fieldRef,
  onPress,
  onHover,
  onType,
  onFieldFocus,
}: {
  question: Question
  step: QuestionStep
  /** Names its list and rows, one for each step on the sheet. */
  listId: string
  draft: Draft
  given: StepReply | null
  /** One of several in a row, which shows its header on its tab instead. */
  inSet: boolean
  still: boolean
  listRef: Ref<HTMLDivElement>
  fieldRef: Ref<HTMLInputElement>
  onPress: (place: number) => void
  onHover: (place: number) => void
  onType: (typed: string) => void
  onFieldFocus: () => void
}) {
  const plain = !question.steps
  const multiple = step.multiple === true
  const fieldPlace = step.choices.length
  const isPicked = (value: string) => (multiple ? draft.picks.includes(value) : given !== null && 'value' in given && given.value === value)

  return (
    <>
      {!inSet && step.header ? (
        <span className="mb-3 inline-flex h-6 items-center rounded-full bg-secondary px-2.5 font-label text-[12px] font-medium">{step.header}</span>
      ) : null}
      <h2 className={cn('font-semibold', step.question.length > 140 ? 'text-[19px] leading-snug' : 'text-[24px] leading-[1.2] text-balance')}>
        <Words text={step.question} />
      </h2>
      {step.tldr ? (
        <p className="mt-2 text-[15px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere] text-muted-foreground">
          <Words text={step.tldr} />
        </p>
      ) : null}
      {plain ? <CardFactsLine question={question} now={Date.now()} className="mt-3" /> : null}
      {multiple ? <p className="mt-2 eyebrow">Pick any</p> : null}

      <div
        ref={listRef}
        role="listbox"
        aria-label="Choices"
        aria-multiselectable={multiple ? true : undefined}
        aria-activedescendant={draft.selected < fieldPlace ? `${listId}-${draft.selected}` : undefined}
        tabIndex={-1}
        className="mt-5 flex flex-col gap-1.5 outline-none"
      >
        {step.choices.map((choice, place) => (
          <ChoiceRow
            key={choice.value}
            id={`${listId}-${place}`}
            place={place}
            choice={choice}
            question={question}
            multiple={multiple}
            picked={isPicked(choice.value)}
            active={draft.selected === place}
            recommended={plain && choice.value === question.recommended}
            group={listId}
            still={still}
            onPress={() => onPress(place)}
            onHover={() => onHover(place)}
          />
        ))}
        {step.other ? (
          <FieldRow
            fieldRef={fieldRef}
            place={fieldPlace}
            value={draft.typed}
            multiple={multiple}
            active={draft.selected === fieldPlace}
            group={listId}
            still={still}
            onChange={onType}
            onFocus={onFieldFocus}
          />
        ) : null}
      </div>
    </>
  )
}

/**
 * A step in the stack. The one on screen sits in place; the others wait to its sides, faded, out of reach of the
 * pointer, the keyboard and a screen reader. Moving on pushes the step aside as the next one slides in.
 */
function Pane({ index, at, still, children }: { index: number; at: number; still: boolean; children: ReactNode }) {
  const here = index === at
  const side = still ? 0 : Math.sign(index - at)
  return (
    <motion.div
      inert={!here}
      aria-hidden={here ? undefined : true}
      initial={false}
      animate={{ opacity: here ? 1 : 0, transform: `translateX(${side * STEP_TRAVEL}px)` }}
      transition={{ transform: spring.push, opacity: here ? tween.enter : tween.exit }}
      style={{ gridArea: '1 / 1' }}
      className={cn('min-w-0', !here && 'pointer-events-none')}
    >
      {children}
    </motion.div>
  )
}

/** The questions in a row, each named by its header, with a mark for each one answered, and the review at the end. */
function StepTabs({ steps, progress, group, still, onGo }: { steps: QuestionStep[]; progress: Progress; group: string; still: boolean; onGo: (to: number) => void }) {
  const complete = progress.given.every((given) => given !== null)
  const tabs = [
    ...steps.map((step, index) => ({ index, label: step.header ?? `Question ${index + 1}`, answered: progress.given[index] !== null })),
    { index: steps.length, label: 'Review', answered: false },
  ]
  return (
    <div role="tablist" aria-label="Questions" className="flex flex-wrap items-center gap-1 px-7 pt-5">
      {tabs.map(({ index, label, answered }) => {
        const here = index === progress.at
        const isReview = index === steps.length
        return (
          <button
            key={index}
            type="button"
            role="tab"
            aria-selected={here}
            tabIndex={-1}
            disabled={isReview && !complete}
            onClick={() => onGo(index)}
            className={cn(
              'relative flex h-8 cursor-default items-center gap-2 rounded-full pr-3.5 pl-1.5 font-label text-[13px] font-medium transition-[color,opacity] duration-[160ms] ease-[ease] disabled:opacity-40',
              here || answered ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {here ? (
              <motion.span aria-hidden="true" layoutId={still ? undefined : group} transition={spring.follow} className="absolute inset-0 rounded-full bg-secondary" />
            ) : null}
            <span
              aria-hidden="true"
              className={cn(
                'relative grid size-5 place-items-center rounded-full text-[11px] font-semibold tabular-nums transition-colors duration-[160ms] ease-[ease]',
                answered ? 'bg-primary text-primary-foreground' : here ? 'bg-foreground text-background' : 'bg-secondary text-muted-foreground',
              )}
            >
              {answered ? <Check className="size-3" strokeWidth={3} /> : isReview ? <ListChecks className="size-3" /> : index + 1}
            </span>
            <span className="relative">{label}</span>
          </button>
        )
      })}
    </div>
  )
}

/** The selection's soft fill. It follows the selection from row to row, as the keyboard and the pointer move it. */
function Highlight({ group, still }: { group: string; still: boolean }) {
  return (
    <motion.span
      aria-hidden="true"
      layoutId={still ? undefined : group}
      transition={spring.follow}
      className={cn('absolute -inset-px bg-secondary ring-1 ring-border-strong/50 ring-inset', ROW)}
    />
  )
}

/** A choice's key: its number, square when the step takes several, filled once it is picked or about to be. */
function Mark({ place, multiple, picked, active }: { place: number; multiple: boolean; picked: boolean; active: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative mt-px grid size-[22px] shrink-0 place-items-center font-label text-[12px] font-semibold tabular-nums transition-colors duration-[120ms] ease-[ease]',
        multiple ? 'rounded-[7px]' : 'rounded-full',
        picked || (active && !multiple)
          ? 'bg-primary text-primary-foreground'
          : active
            ? 'bg-background text-foreground ring-[1.5px] ring-border-strong'
            : 'bg-secondary text-muted-foreground',
      )}
    >
      {picked ? <Check className="size-3.5" strokeWidth={3} /> : place + 1}
    </span>
  )
}

/** The rows land one after another once the sheet is up. */
const riseOf = (place: number, still: boolean) =>
  still
    ? { initial: false as const }
    : {
        initial: { opacity: 0, transform: 'translateY(14px)' },
        animate: { opacity: 1, transform: 'translateY(0px)' },
        transition: { transform: spring.rise, opacity: tween.enter, delay: 0.12 + place * 0.05 },
      }

function ChoiceRow({
  id,
  place,
  choice,
  question,
  multiple,
  picked,
  active,
  recommended,
  group,
  still,
  onPress,
  onHover,
}: {
  id: string
  place: number
  choice: Choice
  question: Question
  multiple: boolean
  picked: boolean
  active: boolean
  recommended: boolean
  group: string
  still: boolean
  onPress: () => void
  onHover: () => void
}) {
  return (
    <motion.div
      id={id}
      role="option"
      aria-selected={active}
      aria-checked={multiple ? picked : undefined}
      onClick={onPress}
      onPointerMove={event => { if (!question.workStart || event.nativeEvent.isTrusted) onHover() }}
      {...riseOf(place, still)}
      className={cn('relative flex cursor-default items-start gap-3 border border-border px-3.5 py-3', ROW)}
    >
      {active ? <Highlight group={group} still={still} /> : null}
      <Mark place={place} multiple={multiple} picked={picked} active={active} />
      <span className="relative min-w-0 flex-1">
        <ChoiceText choice={choice} question={question} className={cn('text-[15px] leading-snug', picked ? 'font-semibold' : 'font-medium')} />
        {choice.description ? (
          <span title={choice.description} className="mt-0.5 line-clamp-2 text-[13px] leading-snug text-muted-foreground">
            <Words text={choice.description} />
          </span>
        ) : null}
        {recommended && question.why ? <span className="mt-1 block text-[13px] leading-snug text-muted-foreground">{question.why}</span> : null}
      </span>
      {recommended ? <PickMark sure={question.sure} className="relative mt-1" /> : null}
    </motion.div>
  )
}

function FieldRow({
  fieldRef,
  place,
  value,
  multiple,
  active,
  group,
  still,
  onChange,
  onFocus,
}: {
  fieldRef: Ref<HTMLInputElement>
  place: number
  value: string
  multiple: boolean
  active: boolean
  group: string
  still: boolean
  onChange: (typed: string) => void
  onFocus: () => void
}) {
  // In a step that takes several, words of the user's own count as one more pick.
  const counts = multiple && value.trim().length > 0
  return (
    <motion.label {...riseOf(place, still)} className={cn('relative flex cursor-text items-center gap-3 border border-border px-3.5 py-2', ROW)}>
      {active ? <Highlight group={group} still={still} /> : null}
      <span
        aria-hidden="true"
        className={cn(
          'relative grid size-[22px] shrink-0 place-items-center transition-colors duration-[120ms] ease-[ease]',
          multiple ? 'rounded-[7px]' : 'rounded-full',
          counts || active ? 'bg-primary text-primary-foreground' : 'bg-secondary text-muted-foreground',
        )}
      >
        {counts ? <Check className="size-3.5" strokeWidth={3} /> : <PenLine className="size-3" />}
      </span>
      <input
        ref={fieldRef}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={onFocus}
        placeholder={multiple ? 'Add an answer of your own' : 'Or type your own answer'}
        aria-label="Type your own answer"
        className="relative h-7 min-w-0 flex-1 bg-transparent text-[15px] outline-none placeholder:text-muted-foreground"
      />
    </motion.label>
  )
}

/** Every answer before they go, each in words, under its question. Pressing one opens its question again. */
function ReviewList({
  listRef,
  steps,
  progress,
  from,
  onGo,
}: {
  listRef: Ref<HTMLDivElement>
  steps: QuestionStep[]
  progress: Progress
  from: string
  onGo: (to: number) => void
}) {
  return (
    <div ref={listRef} tabIndex={-1} className="outline-none">
      <h2 className="text-[24px] leading-[1.2] font-semibold text-balance">Check your answers</h2>
      <p className="mt-2 text-[15px] leading-relaxed text-muted-foreground">They go to {from} together. Press a number to change one.</p>
      <ol className="mt-5 flex flex-col gap-1.5">
        {steps.map((step, index) => {
          const given = progress.given[index]
          return (
            <li key={index}>
              <button
                type="button"
                tabIndex={-1}
                onClick={() => onGo(index)}
                className={cn(
                  'group flex w-full cursor-default items-start gap-3 border border-border px-3.5 py-3 text-left transition-colors duration-[120ms] ease-[ease] hover:bg-secondary',
                  ROW,
                )}
              >
                <Mark place={index} multiple={false} picked={false} active={false} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] leading-snug text-muted-foreground">
                    {step.header ? <span className="font-medium text-foreground">{step.header} · </span> : null}
                    {step.question}
                  </span>
                  <span className="mt-0.5 block text-[15px] leading-snug font-medium">{given ? replyWords(step, given) : ''}</span>
                </span>
                <span className="mt-0.5 shrink-0 text-[12px] text-muted-foreground opacity-0 transition-opacity duration-[120ms] ease-[ease] group-hover:opacity-100">
                  Change
                </span>
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

/** The keys that work where the user is. Escape and Enter sit on the buttons beside them. */
function Hints({ step, steps }: { step: QuestionStep | null; steps: number }) {
  const hint = (keys: string[], words: string) => (
    <span key={words} className="flex items-center gap-1">
      {keys.map((key) => (
        <Kbd key={key} className="bg-secondary">
          {key}
        </Kbd>
      ))}
      {words}
    </span>
  )
  const numbers = (most: number) => (most > 1 ? ['1', `${most}`] : ['1'])
  return (
    <p className="mr-auto flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      {step ? (
        <>
          {step.multiple ? hint([...numbers(step.choices.length), 'space'], 'pick any') : hint(numbers(step.choices.length), 'pick')}
          {hint(['↑↓'], 'move')}
          {steps > 1 ? hint(['←→'], 'questions') : null}
        </>
      ) : (
        <>
          {hint(numbers(steps), 'change')}
          {hint(['←'], 'back')}
        </>
      )}
    </p>
  )
}

/** Text as the asker wrote it, with what it put in backticks, such as a command or a path, in code type. */
function Words({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`\n]+`)/).map((part, index) =>
        part.length > 2 && part.startsWith('`') && part.endsWith('`') ? (
          <code key={index} className="rounded-[5px] bg-secondary px-1 py-px font-mono text-[0.86em] font-normal">
            {part.slice(1, -1)}
          </code>
        ) : (
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
    </>
  )
}
