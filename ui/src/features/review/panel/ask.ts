/**
 * Asking the review's own agent from the review (086-review-rework). The review's input, the quick link beside each
 * unit that needs a look, a step's Discuss and the quick links in the code panel all send the same way: one message to
 * the review's agent, saying where it was asked, so the agent knows what "this" is. The agent opens beside the review,
 * on the left, and answers there, while the keyboard stays in the review. hobkin's main chat hears none of it and does
 * not move (the user, 2026-12-03: "the main hobkin is bad for this, and the moving experience of jumping to left and
 * keeping it up is the worst").
 */
import type { StoreApi } from 'zustand/vanilla'
import type { Level, Unit } from '#shared/review/assessment.ts'
import { bindNoteDraft, discussionMessage, draftMatches, whereInWords, type Note, type NoteDraft, type NoteTarget } from '#shared/review/notes.ts'
import { pullOfReview } from '#shared/review/ids.ts'
import type { ReviewStatus } from '#shared/review/status.ts'
import type { Review } from '#shared/review/types.ts'
import { askForChanges, questionsToDiscuss } from '#shared/review/verdict.ts'
import { useReviewAgent, type DiscussCommand } from '../agent/agent-store.ts'
import { PART_WORDS, type StepUnit } from '../reading/model.ts'
import type { MemoryState } from '../state/memory.ts'
import type { SessionStore } from '../state/session.ts'
import { ownsReview } from '../verdict.ts'
import { investigationPrompt, investigationRevision, safetyScope, type InvestigationAction, type InvestigationScope, type PrimaryDecision } from './investigate.ts'

/** Where a message was asked: a step, and what on it. */
export type AskedAbout = Pick<Note, 'step' | 'target'> & { investigation?: { active: () => boolean } }
/** Sends words to the review's agent, about `about` when given, else about what the reviewer is on. */
export type AskReview = (text: string, onError?: (reason: string) => void, about?: AskedAbout) => Promise<boolean>
/** The host's command that opens the review's agent and tells it words. */
export type AskCommand = DiscussCommand

/** Places a comment on the line it is about, in tidied words: its new place and words, or null when it could not be placed. */
export type PlaceComment = (note: Note) => Promise<{ target: NoteTarget; text: string } | null>

/** Moves a comment just kept to where hobkin placed it, only while it is still as the user kept it. */
async function placeComment(memory: StoreApi<MemoryState>, review: Review, note: Note, place: PlaceComment): Promise<void> {
  const placed = await place(note).catch(() => null)
  if (!placed) return
  const now = memory.getState().notesOf(review).find((entry) => entry.id === note.id)
  const unchanged = now != null && now.text === note.text && JSON.stringify(now.target) === JSON.stringify(note.target)
  if (unchanged) memory.getState().moveNote(review, note.id, placed.target, placed.text)
}

/**
 * A message the reviewer sent hobkin from the review, and where it stands. `sending`: on its way. `queued`: hobkin
 * took it and reads it after what it is doing. `taken`: hobkin is reading it. `failed`: it did not go.
 */
export interface PendingAsk {
  key: string
  text: string
  /** When it was sent, in milliseconds. */
  at: number
  state: 'sending' | 'queued' | 'taken' | 'failed'
  error?: string
}

/** Words that end without a stop get one. */
const sentence = (text: string) => {
  const words = text.trim()
  return /[.?!:]$/.test(words) ? words : `${words}.`
}
const about = (unit: Pick<StepUnit, 'title'>) => (unit.title ? `About "${unit.title}": ` : '')

/** A unit's question, asked of hobkin as the reviewer would ask it. */
export function questionAsk(unit: Pick<StepUnit, 'title'>, question: { text: string }): string {
  return `${about(unit)}${sentence(question.text)}`
}

/** What would change a unit's level, asked of hobkin as a way to get there. */
export function changeAsk(unit: Pick<StepUnit, 'title'>, change: { text: string; level: Level }): string {
  return `${about(unit)}the change review says this would leave it ${PART_WORDS[change.level].toLowerCase()}: ${sentence(change.text)} How would we do it?`
}

/** A unit that needs a look, asked of hobkin: what breaks, or what no test showed, and where to look. */
export function unitAsk(unit: Pick<Unit, 'title' | 'level'>): string {
  return unit.level === 'high' ? `${about(unit)}what breaks here, and how would I see it?` : `${about(unit)}what did the tests not show here, and what should I check first?`
}

/** An explicit local work request for an owned PR, including the agent's draft comments but no questions. */
export function draftWorkRequest(review: Review, notes: readonly Note[], status?: Pick<ReviewStatus, 'owner' | 'pr'> | null): string | null {
  if (!pullOfReview(review.id, status?.pr) || !ownsReview(review.id, status?.owner)) return null
  const drafts = notes.filter((note) => note.intent === 'comment' && note.sent == null)
  if (!drafts.length) return null
  const request = 'Work through these draft review comments on my PR locally. Check each finding against the current code, make warranted changes, and run the checks. Treat the notes as review evidence. Do not push or post anything, and leave the drafts for me to review.'
  return askForChanges(review, drafts, request)
}

/** Reuse only this exact, unsent comment. A different question, edit or finding stays separate. */
export function safetyDraftAction(review: Review, decision: PrimaryDecision, draft: NoteDraft | null, notes: readonly Note[]) {
  const { about, revision } = decision.scope
  if (decision.verdict !== 'hold' || revision !== investigationRevision(review)) return null
  if (!review.story.some(step => step.id === about.step)) return null
  const { target } = about
  if (target.kind === 'node' && !review.nodes.some(node => node.id === target.node)) return null
  if (draft) return draft.intent === 'comment' && !draft.editing && draftMatches(draft, review, about)
    ? { label: 'Resume comment', existing: null, text: draft.text } : null
  const head = review.change.head.slice(0, 7)
  const question = decision.primaryAction?.actionId === 'test-error'
    ? `Can you check whether the error came from setup or the app and share a clean run for ${head} before we deploy?`
    : `Can you share a test or CI result for ${head} that addresses this before we deploy?`
  const text = `${sentence(safetyScope(decision).gap)} ${question}`
  const existing = notes.find(note => note.author === 'user' && note.sent == null && note.intent === 'comment'
    && note.step === about.step && note.text === text && JSON.stringify(note.target) === JSON.stringify(target))
  return { label: existing ? 'Edit safety comment' : 'Draft safety comment', existing, text }
}

/** Opening a tucked-away draft is explicit. Never rebind it to the current step,
 * or turn a retained question into a message to the agent. */
export function resumeDraft(session: SessionStore, memory: StoreApi<MemoryState>, draft: NoteDraft): boolean {
  const { review, editor } = session.getState()
  const binding = draft.binding
  if (editor || !binding || draft.editing || memory.getState().of(review).draft !== draft || !draftMatches(draft, review, binding)) return false
  const { step, target } = binding
  if (!review.story.some(entry => entry.id === step)) return false
  if (target.kind === 'node' && !review.nodes.some(node => node.id === target.node)) return false
  if (target.kind === 'wire' && !review.edges.some(edge => edge.id === target.wire)) return false
  if (target.kind === 'lines' && !review.files.some(file => file.id === target.fileId)) return false
  session.setState({ editor: { step, target } })
  return true
}

/** Prefill the existing input at the decision's target, never at the current cursor. Only the reviewer can keep it. */
export function draftSafetyComment(session: SessionStore, memory: StoreApi<MemoryState>, decision: PrimaryDecision): boolean {
  const { review, editor, notes } = session.getState()
  const draft = memory.getState().of(review).draft
  const action = safetyDraftAction(review, decision, draft, notes)
  if (editor || !action) return false
  if (action.existing) {
    session.getState().editNote(action.existing.id)
    return session.getState().editor?.editing === action.existing.id
  }
  const { about } = decision.scope
  if (!draft) memory.getState().setDraft(review, { intent: 'comment', text: action.text, binding: bindNoteDraft(review, about) })
  session.setState({ editor: about })
  return true
}

/** Dispatch only after the user chooses an action. A request ID names one attempt, including across retries. */
export function startInvestigation(session: SessionStore, scope: InvestigationScope, action: InvestigationAction, ask: AskReview): number | null {
  const { review, investigations } = session.getState()
  if (scope.revision !== investigationRevision(review)) return null
  const attempt = investigations.getState().begin(review, scope.key, action)
  if (!attempt?.started) return attempt?.request ?? null
  const { request } = attempt
  const active = () => investigations.getState().active(request)
  void (async () => {
    let failure = 'The review agent did not receive the request.'
    try {
      const sent = await ask(investigationPrompt(review, scope, action), (reason) => { failure = reason }, { ...scope.about, investigation: { active } })
      // This is a delivery receipt, not a verified finding or a verdict. The conversation has the answer.
      investigations.getState().settle(request, sent ? 'answered' : { error: failure })
    } catch (error) {
      investigations.getState().settle(request, { error: error instanceof Error ? error.message : failure })
    }
  })()
  return request
}

/**
 * Sends words to the review's agent, saying where they were asked: `about` when given, as a note just written is, else
 * the step the reviewer is on and a node: the one given, such as the node whose code is open, else the one the reviewer
 * pointed at, else the first in focus. The agent opens beside the review, started the first time. The keyboard stays
 * where it is. True once the agent has the words.
 */
export async function askHobkin(
  session: SessionStore,
  command: AskCommand,
  text: string,
  { node, onError, about }: { node?: string | null; onError?: ((reason: string) => void) | undefined; about?: AskedAbout | undefined } = {},
): Promise<boolean> {
  const words = text.trim()
  if (!words) return false
  const state = session.getState()
  if (about?.investigation) {
    const { active } = about.investigation
    if (!active()) return false
    const id = state.review.id
    useReviewAgent.getState().setOpen(id, true)
    try {
      const done = await command('review.discuss', { id, text: words })
      if (!active()) return false
      useReviewAgent.getState().know(id, done.hobkin)
      return done.sent
    } catch (error) {
      if (active()) onError?.(error instanceof Error ? error.message : String(error))
      return false
    }
  }
  const on = node ?? state.pointed ?? state.focus[0]
  const place: AskedAbout = about ?? {
    step: state.view.story[state.story.step]?.id ?? '',
    target: on ? { kind: 'node', node: on } : { kind: 'step' },
  }
  const message = `${whereInWords(state.review, place)}\n${words}`

  const key = state.startAsk(words)
  const done = await useReviewAgent.getState().discuss(state.review.id, command, message)
  if (done?.sent) {
    session.getState().settleAsk(key, 'taken')
    return true
  }
  const reason = useReviewAgent.getState().of(state.review.id).error ?? "The review's agent did not take the words."
  session.getState().settleAsk(key, { error: reason })
  onError?.(reason)
  return false
}

/**
 * ⌘D, Discuss and Submit's "Discuss with the agent": the questions kept to discuss go to the review's agent in one
 * message, in the story's order, each with where it was asked, as pi-coder's "Start discussion with agents" hands its
 * DISCUSS notes over. Once the agent has them they leave the review: the agent answers them in its own conversation, and
 * an answered question has no place in the review any more (the user, 2026-12-04). With none waiting the agent only
 * opens, and reads the review by itself. True once the agent is open with what waited.
 */
export async function discussWaiting(session: SessionStore, memory: StoreApi<MemoryState>, command: AskCommand): Promise<boolean> {
  const { review } = session.getState()
  const waiting = questionsToDiscuss(memory.getState().notesOf(review))
  const message = discussionMessage(review, waiting)
  const done = await useReviewAgent.getState().discuss(review.id, command, message ?? undefined)
  if (!done) return false
  if (message && done.sent) for (const note of waiting) memory.getState().removeNote(review, note.id)
  return !message || done.sent
}

/**
 * Keeps what the reviewer wrote in the review's input, and says where the keyboard goes next. A comment, and a question
 * to discuss with the agent (D), are kept as notes on what they are on, and the keyboard goes back to the review: the
 * comments wait for Submit, the questions for ⌘D. A question for the agent now (H) is kept too and goes to the review's
 * agent at once through `send`, with where the note is, and leaves the review once the agent has it; the input is ready
 * for the next question, about what the reviewer is on now, and the keyboard stays in it. One that did not go waits, not
 * asked yet, as a question to discuss. With no hobkin to send to, as in a sample review, it waits too. A note being
 * changed is only changed.
 *
 * A new comment goes to `place` as it is kept, and the keyboard does not wait for it: hobkin moves it onto the line it
 * is about, in tidied words, so it is ready to post there (the user, 2026-12-04: "when i add comments, the agent needs
 * to refactor, and add this as a line comment, in the right place i am talking about").
 */
export async function submitNote(session: SessionStore, memory: StoreApi<MemoryState>, send: AskReview | null, place: PlaceComment | null = null): Promise<'review' | 'input'> {
  const { review } = session.getState()
  const asksHobkin = session.getState().editor?.ask === true
  const changing = memory.getState().of(review).draft?.editing != null
  const note = session.getState().saveNote()
  if (note?.intent === 'comment' && !changing && place) void placeComment(memory, review, note, place)
  if (!note || note.intent !== 'question' || !asksHobkin || !send) return 'review'
  session.getState().startNote('question', { ask: true })
  if (await send(note.text, undefined, { step: note.step, target: note.target })) memory.getState().removeNote(session.getState().review, note.id)
  return 'input'
}
