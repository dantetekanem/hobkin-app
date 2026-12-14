import type { PendingQuestion, QuestionReply, QuestionStep, StepsReply } from '../../../../shared/protocol/question.ts'
import { headingOf } from '../actions/items.ts'
import { recordQuestionReceipt, takeNativeQuestionTerminal } from './drive.ts'
import { stepsOf } from './steps.ts'
import { pickFirst, type Question, type QuestionQueue } from './queue.ts'

/**
 * hobkin's own questions on the sheet (022-questions S4, 012 A6): the rules, with the host and the sheet handed in,
 * so they can be tested without a window. `host-bridge.ts` connects them to the real ones.
 *
 * A question hobkin asks reaches the host, which hands it to this window. It rises on the same sheet as any other,
 * with who asks, hobkin's pick and its reason. What the user does there goes back to hobkin: an answer by a choice
 * or in their own words, or "later", which hobkin keeps under Action Items. Left alone, the sheet's wait runs out and
 * puts it off the same way. A question hobkin takes back by itself leaves the sheet, and nothing goes back for it.
 */

interface Watched<State> {
  getState(): State
  subscribe(listener: (state: State, previous: State) => void): () => void
}

/** What the bridge needs of the sheet's store. */
interface Sheet {
  queue: QuestionQueue
  raise(question: Question): void
  defer(id: string): void
}

export interface QuestionLinks {
  host: Watched<{ question: PendingQuestion | null }>
  sheet: Watched<Sheet>
  answer(id: string, reply: QuestionReply | StepsReply, revision?: string): Promise<void>
  defer(id: string, revision?: string): Promise<void>
  approveStart?(id: string, revision: string): Promise<void>
}

/** A step as the sheet asks it, headed as a plain question is. */
function stepFromHost({ question, tldr, ...step }: QuestionStep): QuestionStep {
  const { question: heading, summary } = headingOf(question, tldr)
  return { ...step, question: heading, ...(summary ? { tldr: summary } : {}) }
}

/**
 * A question as the sheet asks it, headed the way Action Items heads it (`headingOf`), its pick first, with what its card
 * says. One that takes only its choices says so, so the sheet offers no field. One asked in steps brings them along.
 */
export function fromHost(pending: PendingQuestion): Question {
  const { id, from, question, tldr, choices, recommended, why, other, steps } = pending
  const { sure, reversible, defaultsAt, learn } = pending
  const { question: heading, summary } = headingOf(question, tldr)

  return {
    id,
    ...(pending.revision ? { revision: pending.revision } : {}),
    ...(pending.workStart ? { workStart: true } : {}),
    from,
    question: heading,
    choices: pickFirst(choices, recommended),
    ...(summary ? { tldr: summary } : {}),
    ...(recommended ? { recommended } : {}),
    ...(why ? { why } : {}),
    ...(sure ? { sure } : {}),
    ...(reversible === undefined ? {} : { reversible }),
    ...(defaultsAt ? { defaultsAt } : {}),
    ...(learn ? { learn } : {}),
    ...(other === false ? { other: false } : {}),
    ...(steps?.length ? { steps: steps.map(stepFromHost) } : {}),
  }
}

/** Connects them. Returns how to disconnect. */
export function connectQuestions({ host, sheet, answer, defer, approveStart }: QuestionLinks): () => void {
  // The questions raised for hobkin, and those already given back an answer or a "later".
  const raised = new Set<string>()
  const settled = new Set<string>()
  const trusted = new Set<string>()
  const key = (question: {id:string;revision?:string}) => question.revision ?? question.id

  const follow = (question: PendingQuestion | null, before: PendingQuestion | null) => {
    if (before && (!question || key(before) !== key(question)) && raised.has(key(before)) && !settled.has(key(before))) {
      settled.add(key(before))
      sheet.getState().defer(before.id)
    }
    if (question && !raised.has(key(question))) {
      recordQuestionReceipt(undefined)
      const identity = key(question)
      raised.add(identity)
      if (question.workStart) trusted.add(identity)
      sheet.getState().raise(fromHost(question))
    }
  }

  const stopHost = host.subscribe((state, previous) => {
    if (state.question !== previous.question) follow(state.question, previous.question)
  })
  const stopSheet = sheet.subscribe(({ queue }) => {
    for (const { id, revision, answer: given } of queue.answered) {
      const identity = key({id,revision})
      if (!raised.has(identity) || settled.has(identity)) continue
      settled.add(identity)
      // A guarded refusal must never be transformed into Later, especially when the asking was replaced.
      const pending = host.getState().question
      const human = takeNativeQuestionTerminal(revision, 'answered')
      if (pending?.workStart || trusted.has(identity)) {
        if (!pending?.workStart || !revision || pending.id !== id || pending.revision !== revision) continue
        const cancel = () => defer(id, revision).catch(() => {})
        if (human && 'value' in given && given.value === 'start' && approveStart) {
          void approveStart(id, revision).catch(cancel)
        } else void cancel()
        continue
      }
      void answer(id, given, revision).then(() => {
        if (!human || !revision || pending?.revision !== revision || (host.getState().question && host.getState().question?.revision !== revision)) return
        const steps = stepsOf(fromHost(pending))
        const replies = 'answers' in given ? given.answers : [given]
        recordQuestionReceipt({op:'receipt',id,revision,from:pending.from,state:'answered',at:steps.length,steps,given:replies})
      }).catch(() => { if (!revision) void defer(id).catch(() => {}) })
    }
    for (const { id, revision } of queue.deferred) {
      const identity = key({id,revision})
      if (!raised.has(identity) || settled.has(identity)) continue
      settled.add(identity)
      const pending = host.getState().question
      const human = takeNativeQuestionTerminal(revision, 'deferred')
      void defer(id, revision).then(() => {
        if (!human || !revision || pending?.revision !== revision || (host.getState().question && host.getState().question?.revision !== revision)) return
        const steps = stepsOf(fromHost(pending))
        recordQuestionReceipt({op:'receipt',id,revision,from:pending.from,state:'deferred',at:0,steps,given:steps.map(()=>null)})
      }).catch(() => {})
    }
  })
  // A question already up when this window connected.
  follow(host.getState().question, null)

  return () => {
    stopHost()
    stopSheet()
  }
}
