import type { ReviewActionMessage } from '#shared/protocol/messages.ts'
import { createStore } from 'zustand/vanilla'
import type { CommandArgs, CommandResults } from '#shared/commands/registry.ts'
import { conflictRequest } from '#shared/review/conflict.ts'
import type { ReviewChange } from '#shared/review/types.ts'
import { targetOfReviewId } from '#shared/review/ids.ts'
import type { Note } from '#shared/review/notes.ts'
import { authoredByGitHubViewer, resolveGitHubPullOwner, type PullOwner, type ReviewStatus, type VerdictPreview } from '#shared/review/status.ts'
import { postedComments, questionsToDiscuss, type Verdict } from '#shared/review/verdict.ts'
import { integrationRunning, type IntegrationCatalog } from '@/integration/registry.ts'
import type { SuggestedComments } from './suggested-comments.ts'

export type VerdictOutcome = Verdict | 'handed-over'

type VerdictCommand = 'review.preview' | 'review.verdict' | 'review.remove'
export type VerdictCommands = <Name extends VerdictCommand>(name: Name, args: CommandArgs<Name>) => Promise<CommandResults[Name]>
interface State {
  busy: boolean
  preview: VerdictPreview | null
  error: string | null
  message: string | null
}

/** What the panel says when an older host refuses a finished change that Hobkin no longer lists: it merged or was closed. */
export const NO_LONGER_WAITING = 'This change is no longer waiting: it was merged or closed.'
const NO_LONGER_LISTED = /hobkin no longer lists this change as finished/i

/** A refusal as the panel shows it: the host's own words, as an error, except a change that is gone, which is no failure. */
function refusal(error: unknown): Pick<State, 'error' | 'message'> {
  const said = error instanceof Error ? error.message : String(error)
  return NO_LONGER_LISTED.test(said) ? { error: null, message: NO_LONGER_WAITING } : { error: said, message: null }
}

/**
 * One explicit confirmation, bound to this mounted target, the commit of the review on screen (`head`) and its saved
 * notes. Both yeses name that commit, so the host refuses them, and says why, once the review it holds is for another.
 * A row of the AI Reviews list that knows no commit names none: only a no is chosen there, which holds wherever the change is.
 * `done` hears what happened: the verdict itself or a confirmed handoff, even if its panel has gone since.
 * `failed` reports the selected action and whether it was confirmed. A delivered report is not a successful verdict.
 */
interface VerdictOptions {
  id: string
  head?: string | null
  command: VerdictCommands
  saveNotes: () => Promise<void>
  current: () => boolean
  /** The current immutable selection/assessment revision, if this panel has improvement drafts. */
  suggestions?: () => SuggestedComments | null
  done?: (verdict: VerdictOutcome, message: string, merging?: boolean) => void | Promise<unknown>
  failed?: (verdict: Verdict, reason: string, phase: FailurePhase) => Promise<boolean>
}

/** What the panel says once a verdict that could not be done is with Hobkin. */
const HANDED_OVER = 'It could not be done by itself, so Hobkin was asked to sort it out:'

export type FailurePhase = 'preview' | 'confirmed'

export function createVerdict({ id, head, command, saveNotes, current, suggestions, done, failed }: VerdictOptions) {
  const store = createStore<State>(() => ({ busy: false, preview: null, error: null, message: null }))
  let generation = 0
  let disposed = false
  let choice: Verdict | null = null
  let picked: SuggestedComments | null = null
  const active = (turn: number) => !disposed && generation === turn && current()
  const cancel = () => {
    generation++
    choice = null
    picked = null
    store.setState({ preview: null, busy: false })
  }
  const suggestionsChanged = () => {
    cancel()
    store.setState({ message: 'Suggested comments changed. Choose the action again to see what will be sent.' })
  }
  const stillPicked = () => {
    if ((suggestions?.() ?? null) === picked) return true
    suggestionsChanged()
    return false
  }
  const reportFailure = async (turn: number, verdict: Verdict, error: unknown, phase: FailurePhase) => {
    const said = refusal(error)
    if (!said.error || !(await failed?.(verdict, said.error, phase).catch(() => false))) {
      if (active(turn)) store.setState(said)
      return
    }
    const message = `${HANDED_OVER} ${said.error}`
    if (active(turn)) {
      store.setState({ message })
      await done?.('handed-over', message)
    }
  }
  const preview = async (verdict: Verdict) => {
    if (disposed || store.getState().busy || !current()) return
    const turn = ++generation
    choice = null
    picked = suggestions?.() ?? null
    const suggestionIds = sendsComments(id, verdict) ? picked?.ids : undefined
    store.setState({ busy: true, preview: null, error: null, message: null })
    try {
      await saveNotes()
      if (!active(turn) || !stillPicked()) return
      const result = await command('review.preview', { id, verdict, summary: '', ...(head ? { head } : {}), ...(suggestionIds?.length ? { suggestionIds } : {}) })
      if (!active(turn) || !stillPicked()) return
      choice = verdict
      store.setState({ preview: result })
    } catch (error) {
      if (active(turn) && stillPicked()) await reportFailure(turn, verdict, error, 'preview')
    } finally {
      if (active(turn)) store.setState({ busy: false })
    }
  }
  const confirm = async (recovery?: VerdictPreview) => {
    const shown = store.getState().preview
    if (!shown || !choice || store.getState().busy || !current() || disposed || !stillPicked()) return
    // A repeated shortcut or an old button must never consent to switching the checkout.
    if ((recovery || shown.keepEditsOn) && recovery !== shown) return
    const turn = ++generation
    const verdict = choice
    const suggestionIds = sendsComments(id, verdict) ? picked?.ids : undefined
    choice = null
    picked = null
    store.setState({ busy: true, preview: null, error: null })
    try {
      let message: string
      let merging: boolean | undefined
      try {
        const result = await command('review.verdict', { id, verdict, summary: '', confirm: shown.confirm, ...(shown.keepEditsOn ? { keepEditsOn: shown.keepEditsOn } : {}), ...(head ? { head } : {}), ...(suggestionIds?.length ? { suggestionIds } : {}) })
        message = result.message
        merging = result.merging
      } catch (error) {
        await reportFailure(turn, verdict, error, 'confirmed')
        return
      }
      if (active(turn)) store.setState({ message })
      await done?.(verdict, message, merging)
    } finally {
      if (active(turn)) store.setState({ busy: false })
    }
  }
  const dispose = () => {
    cancel()
    disposed = true
  }
  const connect = () => {
    disposed = false
    return dispose
  }
  return Object.assign(store, { preview, confirm, cancel, suggestionsChanged, dispose, connect })
}

/**
 * Whether a verdict takes the reviewer's comments with it, as the host marks them: every verdict but a finished change's
 * Approve and Approve and merge, which leave them for Request changes, and the two discards, which post no review.
 */
export function sendsComments(id: string, verdict: Verdict): boolean {
  if (verdict === 'discard' || verdict === 'discard-branch') return false
  return !(targetOfReviewId(id)?.kind === 'change' && (verdict === 'approve' || verdict === 'approve-merge'))
}

/**
 * The notes not sent yet that a verdict on this review can take: on a pull request every comment, the user's and those the
 * review's agent kept, since questions are talked over with the review's agent instead; on a finished change every comment
 * and the user's questions to discuss, which Request changes takes back to its agent.
 */
export function verdictComments(id: string, notes: readonly Note[]): string[] {
  if (verdictKind(id) === 'pull') return postedComments(notes).map((note) => note.id)
  const comments = notes.filter((note) => note.intent === 'comment' && note.sent == null)
  return [...comments, ...questionsToDiscuss(notes)].map((note) => note.id)
}

/**
 * The user's own comment that a grammar suggestion corrects, still to go: its words are what the check read. Undefined
 * for words that are no one note's, as a review's body made of several, which are only shown.
 */
export function suggestionNote(notes: readonly Note[], original: string): Note | undefined {
  const words = original.trim()
  return notes.find((note) => note.author === 'user' && note.intent === 'comment' && note.sent == null && note.text.trim() === words)
}

/**
 * True for a key held down, which must not give the second click. A choice waiting for its second click holds the
 * keyboard as soon as the host has said what will happen, and the key that gave the first may still be down then, such
 * as Enter on the choice. A held key goes on as repeats, and only a key pressed anew confirms. Enter and Space are the
 * keys that press a button.
 */
export function heldDown({ key, repeat }: { key: string; repeat: boolean }): boolean {
  return repeat && (key === 'Enter' || key === ' ')
}

/** The message that hands Hobkin a verdict the host could not do: what was chosen, why it failed, and what is wanted. */
export function handOver(request: string, reason: string, phase: unknown, head?: string | null): string {
  const when = phase === 'preview' ? 'preview only, not confirmed' : phase === 'confirmed' && head ? 'confirmed' : 'unknown context, not confirmed'
  return `My review request: ${request} (${when}, commit ${head || 'unknown'}).\nProblem: ${reason}\nPlease investigate without bypassing checks, changing the target, or treating a preview as permission to act.`
}

export interface FailureRequest {
  approval?: { verdict: 'approve' | 'approve-merge'; head: string }
  words: string
  ask: (words: string) => Promise<boolean>
}

/** Only an explicit Ask sends this report; concurrent presses and repeats after a successful send do nothing. */
export function failureRequest(words: string, send: (message: string) => Promise<boolean>): FailureRequest {
  let sending = false
  let sent = false
  return {
    words,
    ask: async () => {
      if (sending || sent) return sent
      sending = true
      try {
        sent = await send(words)
        return sent
      } catch {
        return false
      } finally {
        sending = false
      }
    },
  }
}

/** The panel's failure callback captures the same head as its verdict controller without sending anything. */
export function createPanelFailure(
  kind: 'change' | 'pull',
  head: string | null | undefined,
  show: (failure: FailureRequest) => void,
  send: (message: string) => Promise<boolean>,
  owner?: PullOwner | null,
  id?: string,
) {
  return async (choice: Verdict, reason: string, phase: unknown) => {
    const choices = id ? verdictChoices(id, owner).choices : VERDICT_CHOICES[kind]
    const label = choices.find((item) => item.verdict === choice)?.label ?? VERDICT_CHOICES[kind].find((item) => item.verdict === choice)?.label ?? choice
    const failure = failureRequest(handOver(label, reason, phase, head), send)
    if (head && (choice === 'approve' || choice === 'approve-merge')) failure.approval = { verdict: choice, head }
    show(failure)
    return false
  }
}

/** Recovery is a new decision, never the second press of an approval. */
export function reviewRemedy(
  review: { id: string; change: Pick<ReviewChange, 'head' | 'base'> },
  status: ReviewStatus | null | undefined,
) {
  if (!status || status.id !== review.id || status.landing || status.phase || status.mergeAsked?.state === 'waiting' || status.mergeAsked?.state === 'merging') return null
  const { head, base } = review.change
  if (status.stale || status.historical || status.carried || (status.head && status.head !== head) || (status.startsAt && status.startsAt !== base)) {
    return { kind: 'review' } as const
  }
  const request = conflictRequest(status, base)
  return request ? { kind: 'update', request } as const : null
}

/** An offer only. The failed verdict (including a preview) never authorizes the separate push. */
export function forcePushForFailure(
  review: { id: string; change: Pick<ReviewChange, 'branch' | 'head' | 'base'> },
  status: ReviewStatus | null | undefined, failure: FailureRequest | null, error: string | null,
) {
  const { branch, head, base } = review.change
  const approval = failure?.approval
  if (!approval || !error?.trim() || status?.id !== review.id || status.head !== head || approval.head !== head) return null
  return conflictRequest(status, base, { branch, verdict: approval.verdict, error: error.trim().slice(0, 2000) })
}

/** How long a choice waits for its second click, in milliseconds. */
export const CONFIRM_MS = 10_000

/** One choice of the verdict: its words, what it says while the host does it, and its key in Submit (`panel/Submit.tsx`). */
export interface VerdictChoice {
  verdict: Verdict
  label: string
  doing: string
  keys?: string
}

/** The verdict's choices in the order Submit lists them (spec 086): for a finished Hobkin change, and for a pull request from GitHub. */
export const VERDICT_CHOICES: Record<'change' | 'pull', readonly VerdictChoice[]> = {
  change: [
    { verdict: 'approve-merge', label: 'Approve and merge', doing: 'Merging…', keys: 'M' },
    { verdict: 'approve', label: 'Approve', doing: 'Opening its pull request…', keys: 'A' },
    // The comments and the questions to discuss go back to the change's agent, as pi-coder's local review goes to its agent.
    { verdict: 'request-changes', label: 'Request changes', doing: 'Sending…', keys: 'R' },
    // The no. It has no key of its own, so it is never one slip away: it is clicked, or walked to, and then confirmed.
    { verdict: 'discard', label: 'Remove', doing: 'Removing…' },
    // The no, and its branch deleted too. Last, and with no key either.
    { verdict: 'discard-branch', label: 'Remove and delete branch', doing: 'Deleting…' },
  ],
  pull: [
    { verdict: 'approve-merge', label: 'Approve and merge', doing: 'Merging…', keys: 'M' },
    { verdict: 'approve', label: 'Approve', doing: 'Posting…', keys: 'A' },
    { verdict: 'request-changes', label: 'Request changes', doing: 'Posting…', keys: 'R' },
    // The user's comments as one review on GitHub, their grammar checked by an agent first (`fixedPost`, as pi-coder's).
    { verdict: 'comment', label: 'Publish comments', doing: 'Posting…', keys: 'P' },
    { verdict: 'discard', label: 'Remove', doing: 'Closing…' },
    { verdict: 'discard-branch', label: 'Remove and delete branch', doing: 'Deleting…' },
  ],
}

/** A local Work change belongs to the user unless explicitly marked otherwise. PRs require known ownership. */
export function ownsReview(id: string, owner?: PullOwner | null): boolean {
  return owner?.mine ?? (verdictKind(id) === 'change')
}

/** Whether a review is of a GitHub pull request authored by the signed-in GitHub user. */
export function isOwnGitHubPull(id: string, owner?: PullOwner | null): boolean {
  return authoredByGitHubViewer(targetOfReviewId(id), owner)
}

/** Live signed-in GitHub login from the host's GitHub integration slice, or `undefined` when not yet known. */
export function liveGitHubViewerOf(
  state: { integrationCatalog?: IntegrationCatalog; slices: Record<string, unknown> },
  live: boolean,
): string | null | undefined {
  if (!live || !integrationRunning(state.integrationCatalog, 'github')) return undefined
  const slice = state.slices.github
  if (!slice || typeof slice !== 'object' || (slice as { sample?: unknown }).sample === true) return undefined
  const { connection, login } = slice as { connection?: unknown; login?: unknown }
  if (connection === 'connected') return typeof login === 'string' && login.trim() ? login.trim() : null
  if (connection === 'signed-out' || connection === 'missing') return null
  return undefined
}

/** Refines a GitHub pull request's stored owner with live signed-in GitHub viewer evidence when available. */
export function effectivePullOwner(id: string, owner: PullOwner | null | undefined, liveViewer: string | null | undefined): PullOwner | null | undefined {
  const target = targetOfReviewId(id)
  if (target?.kind !== 'pull' || target.host) return owner
  return resolveGitHubPullOwner(owner, liveViewer)
}

/** What someone else's pull request can get here: an approval, comments or a request for changes. Its author merges or closes it. */
const THEIRS = new Set<Verdict>(['approve', 'comment', 'request-changes'])

/**
 * The choices a review offers, and why some are missing. A pull request that is not the user's, as its review recorded
 * it, offers approval and feedback, and says that merging or closing it is left to its author. A review prepared
 * before that was recorded reads as someone else's until it is reviewed again. On a GitHub pull request authored by
 * the signed-in GitHub user, merging never self-approves, so the action is named Merge.
 */
export function verdictChoices(id: string, owner?: PullOwner | null): { choices: readonly VerdictChoice[]; why: string | null } {
  const kind = verdictKind(id)
  if (ownsReview(id, owner)) {
    const base = VERDICT_CHOICES[kind]
    const choices = isOwnGitHubPull(id, owner)
      ? base.map((choice) => (choice.verdict === 'approve-merge' ? { ...choice, label: 'Merge' } : choice))
      : base
    return { choices, why: null }
  }
  const subject = kind === 'pull' ? 'pull request' : 'change'
  const why = owner?.author ? `This ${subject} is by ${owner.author}: merging or closing it is left to them.` : `Merging or closing this ${subject} is left to its author.`
  return { choices: VERDICT_CHOICES[kind].filter((choice) => THEIRS.has(choice.verdict)), why }
}

/** Whether a review is of a pull request from GitHub or of a finished Hobkin change, which have their own choices. */
export function verdictKind(id: string): 'change' | 'pull' {
  return targetOfReviewId(id)?.kind === 'pull' ? 'pull' : 'change'
}

/**
 * The verdict buttons of the review panel, confirmed in place. Every choice is the host's own verdict: the first click
 * shows exactly what it will do and the button waits for a second (`press`, `armed`), and a second click within ten
 * seconds does it. After that, or on `cancel`, the button goes back. The comments it takes, as the notes stood when the
 * host showed it (`comments`), are marked sent once it is done (`markSent`), as the host marks them in the home, and
 * `landed` hears of every verdict the host did.
 */
interface VerdictChoicesOptions extends Omit<VerdictOptions, 'done'> {
  comments?: () => string[]
  markSent?: (ids: readonly string[]) => void
  landed?: (verdict: VerdictOutcome, message: string, merging?: boolean) => void | Promise<unknown>
}

export function createVerdictChoices({ comments = () => [], markSent = () => {}, landed, ...options }: VerdictChoicesOptions) {
  let carried: string[] = []
  let waiting: ReturnType<typeof setTimeout> | undefined
  const flow = createVerdict({
    ...options,
    done: (verdict, message, merging) => {
      if (verdict !== 'handed-over' && carried.length > 0) markSent(carried)
      carried = []
      return landed?.(verdict, message, merging)
    },
  })
  // The ten seconds start when the host has said what the choice will do, and end with it.
  flow.subscribe((state, before) => {
    if (state.preview === before.preview) return
    clearTimeout(waiting)
    waiting = state.preview ? setTimeout(() => flow.cancel(), CONFIRM_MS) : undefined
  })
  const choose = async (verdict: Verdict): Promise<void> => {
    carried = []
    await flow.preview(verdict)
    if (flow.getState().preview?.verdict === verdict && sendsComments(options.id, verdict)) carried = comments()
  }
  /** A click on a choice: the first shows what it will do, and a second while that shows does it. A click while the host works does nothing. */
  const press = (verdict: Verdict): Promise<void> => {
    const { busy, preview } = flow.getState()
    if (busy) return Promise.resolve()
    return preview?.verdict === verdict ? flow.confirm() : choose(verdict)
  }
  /** The choice waiting for its second click, if one is. */
  const armed = (): Verdict | null => flow.getState().preview?.verdict ?? null
  return Object.assign(flow, { choose, press, armed })
}

/** The review screen, as a verdict that has landed sees it. */
export interface VerdictScreen {
  /** What the review on it is of: a finished Hobkin change, or a pull request from GitHub. */
  kind: 'change' | 'pull'
  /** The host already confirmed that the requested merge is still waiting. */
  mergeWaiting?: boolean
  /** Whether the reviewer is still on this review. */
  here: () => boolean
  close: () => void
  celebrate: (kind: 'tada' | 'done', message: string) => void
  /** How the review stands now, as the host says: how the change lands, and a merge asked for that still waits. Null when it says nothing. */
  status: () => Promise<Pick<ReviewStatus, 'landing' | 'mergeAsked'> | null>
}

/**
 * What the review does once the host took a verdict: it closes, in every case, if the reviewer is still on it. Approve
 * and merge says "Merged!" once it is known to have merged: a pull request its code host merged, or a finished change
 * the host says merged. A merge the host says still waits is not one: a pull request its code host put in a queue or
 * was asked to merge in its own time, or a change an agent brings up to date first. Those do not keep the review open:
 * the yes is given, and the merge that follows shows nothing here. A host that says nothing of how a finished change
 * lands, as when Hobkin hands the merge to a session, or an older host, is never taken for a merge: like every other
 * verdict, it closes the review with a short confirmation of what the host did. A review the reviewer has left is never
 * closed. It answers whether it closed the review, which is when a story goes on to the next one.
 */
export async function afterVerdict(verdict: VerdictOutcome, message: string, screen: VerdictScreen): Promise<boolean> {
  const closeWith = (kind?: 'tada' | 'done') => {
    if (kind) screen.celebrate(kind, message)
    const closes = screen.here()
    if (closes) screen.close()
    return closes
  }

  if (verdict === 'handed-over') return closeWith()
  if (verdict !== 'approve-merge' || screen.mergeWaiting) return closeWith('done')
  const now = await screen.status().catch(() => null)
  if (now?.mergeAsked?.state === 'waiting' || now?.mergeAsked?.state === 'merging') return closeWith('done')
  if (screen.kind === 'pull') return closeWith('tada')
  return closeWith(now?.landing?.state === 'merged' ? 'tada' : 'done')
}

/** Only the live review of this exact commit reacts to an agent's one-shot completion. */
export function matchesAgentAction(action: ReviewActionMessage | undefined, review: { id: string; change: { head: string } }, live: boolean): action is ReviewActionMessage {
  return live && action?.id === review.id && action.head === review.change.head
}
