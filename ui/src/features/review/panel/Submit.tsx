import { CircleCheck, RefreshCw, TriangleAlert, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useStore } from 'zustand'
import { hobkinAgentId } from '#shared/protocol/hobkins.ts'
import { conflictKey } from '#shared/review/conflict.ts'
import type { MergeAsked, ReviewLanding, ReviewStatus, VerdictPreview } from '#shared/review/status.ts'
import type { Review } from '#shared/review/types.ts'
import { pullOfReview } from '#shared/review/ids.ts'
import { questionsToDiscuss, type Verdict } from '#shared/review/verdict.ts'
import { useView } from '@/app/view-store.ts'
import { Markdown } from '@/features/chat/markdown.ts'
import { dayLabel, timeOf } from '@/features/reports/time.ts'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { assessmentOf } from '@/features/work/review-follow.ts'
import { useHost } from '@/lib/host/hooks.ts'
import { cn } from '@/lib/utils.ts'
import type { Note } from '../notes/notes.ts'
import { registerNativeSuggestion } from '../review-suggestion-drive.ts'
import '../preparing/preparing.css'
import { underWay } from '../preparing-model.ts'
import { reviewMemory, useReduced, useReviewSuggestions, useSession } from '../state/context.tsx'
import { useReviewSlide } from '../useReviewSlide.ts'
import type { AskCommand } from './ask.ts'
import { useAskHobkin } from './use-ask.ts'
import { RecoveryAction } from './Evidence.tsx'
import { AskLink } from './AskLink.tsx'
import { unansweredWords, unseenNeeds, unseenWords } from './evidence.ts'
import { headerBadge, type UnitMatter } from './sidebar.ts'
import { ReviewFollowUp } from './ReviewFollowUp.tsx'
import { SuggestedComments } from './SuggestedComments.tsx'
import type { PrimaryDecision } from './investigate.ts'
import { CONFIRM_MS, createPanelFailure, createVerdictChoices, effectivePullOwner, failureRequest, forcePushForFailure, handOver, heldDown, isOwnGitHubPull, liveGitHubViewerOf, reviewRemedy, sendsComments, suggestionNote, verdictChoices, verdictComments, verdictKind, type FailureRequest, type VerdictChoice, type VerdictCommands, type VerdictOutcome } from '../verdict.ts'
import { createReviewRemoval, doesOf, KEEPS, lineAction, REMOVE_REVIEW_LINES, removeChoices, submitKey, submitOf, type RemoveChoice, type RemoveWays, type SubmitAction, type SubmitLine } from './foot.ts'

/** What the verdict needs from the review screen, in the panel's foot and along the code view's line. */
export interface VerdictProps {
  review: Review
  notes: readonly Note[]
  decision?: PrimaryDecision | null
  risks?: readonly UnitMatter[]
  live: boolean
  /** Host commands are required for a verdict. A disconnected review can still show evidence and keep notes. */
  verdict?: VerdictCommands | null
  /** Keeps the reviewer's notes in the host first, so what the host shows is what goes. */
  saveNotes?: () => Promise<void>
  /** Hears of a verdict the host did, with its words. */
  landed?: (verdict: VerdictOutcome, message: string, mergeWaiting?: boolean) => void | Promise<void>
  /** Sends the review's agent a message when explicitly asked, or null where Hobkin is not connected. */
  ask?: AskCommand | null
  /** How the host says the review stands: how its change lands, and the commit the change is at now. */
  status?: ReviewStatus | null
  /** Runs the review again, as Refresh review does. Without it, nothing here offers to. */
  rebuild?: () => void
}

/** What opened Submit: S with no choice, A or M with theirs. `key` goes up with each, so the same press asks again. */
export interface SubmitAsk {
  choice: Verdict | null
  key: number
}

/** The choices that send the reviewer's comments, and have nothing to send without one. */
const needsComment = (verdict: Verdict) => verdict === 'request-changes' || verdict === 'comment'

const noHost: VerdictCommands = async () => {
  throw new Error('Hobkin is not connected here.')
}
const nothingToSave = async () => {}
const inField = () => document.activeElement?.closest('input, textarea, [contenteditable="true"]') != null

/** What Submit says when a review is removed, which the screen closes on. */
const REMOVED = 'Removed the review.'

/** Where a change landed, in a line: "Merged into main at e44106a · 4:13 PM", with the day when it was not today. */
export function mergedWords({ into, sha, at }: ReviewLanding): string {
  const where = `Merged${into ? ` into ${into}` : ''}${sha ? ` at ${sha.slice(0, 7)}` : ''}`
  const when = timeOf(at)
  if (when == null) return where
  const time = new Date(when).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const day = dayLabel(when, Date.now())
  return `${where} · ${day === 'Today' ? time : `${day}, ${time}`}`
}

/**
 * Submit (spec 086), over the review, as pi-coder's `s` asks what to do: the choices this review has, each on its own
 * line with its key and what it does (`submitOf`). "Discuss with the agent" comes first while questions wait, and opens
 * the review's agent with them, as ⌘D does: it sends `rv-discuss`, which the review screen hears, and talks to no agent
 * itself. Then the host's own verdicts, for the commit of the review on screen, and Remove last.
 *
 * A verdict's key or a click asks the host what it will do: its line then waits for a second press, with what will
 * happen under the choices, and the same key, Enter or a second click within ten seconds does it. A moved head needs
 * a fresh review; a checkout switch or rebase has its own confirmation. After ten seconds, or when the
 * keyboard leaves Submit, the line goes back. A key held down never gives the second press. Once the host has done it,
 * `landed` hears so. A yes is never blocked: with nodes that need the reviewer not seen, it says how many first.
 *
 * Remove is the review and the code. Its first click does nothing: Submit shows what will go and two ways, "Remove it and
 * delete the branch", which has the keyboard, and "Only remove the review", which keeps the branch and the pull request.
 * For another author's pull request there is no branch of the user's to delete: one confirm takes the review out.
 *
 * A change that lands is past choosing (spec 032). While an agent brings it up to date the choices wait, and Submit says
 * so. Once it merged, where it landed takes the choices' place.
 *
 * Escape, or a click beside it, closes Submit with nothing done, and gives the keyboard back to the review; never while
 * the host is doing a verdict, which nothing may take back. It floats: the graph never moves for it, and the steps panel
 * stays as it was. The choice lines keep their size and place (the user, 2026-11-12: "approve and merge is doing a weird
 * jump"). Only the current answer below them moves, and there's never a second copy of its controls.
 */
export function Submit({ review, notes, decision, risks, live, verdict, saveNotes, landed, ask: command, status, rebuild, asked, onClose }: VerdictProps & {
  asked: SubmitAsk
  onClose: () => void
}) {
  const reduced = useReduced()
  const ask = useAskHobkin(command ?? null)
  const editing = useSession(session => session.editor != null)
  const kind = verdictKind(review.id)
  const codeHost = pullOfReview(review.id)?.host ?? 'GitHub'
  const questions = questionsToDiscuss(notes).length
  const liveViewer = useHost((state) => liveGitHubViewerOf(state, live))
  const owner = useMemo(() => effectivePullOwner(review.id, status?.owner, liveViewer), [review.id, status?.owner, liveViewer])
  const ownPull = isOwnGitHubPull(review.id, owner)
  const offeredChoices = useMemo(() => verdictChoices(review.id, owner).choices, [review.id, owner])
  // Someone else's pull request is approved or commented on, and only its review is removed: its author merges or closes it.
  const { lines, why, remove: ways } = submitOf(review.id, owner, questions)
  const choosable = removeChoices(ways)
  const comments = verdictComments(review.id, notes).length
  const selection = useReviewSuggestions()
  const drafts = useStore(selection, (state) => state.drafts)
  const selected = live && verdict ? drafts?.ids.length ?? 0 : 0
  const landing = status?.landing ?? null
  const mergeAsked = status?.mergeAsked ?? null
  const mergingInBg = mergeAsked?.state === 'merging'
  const merged = landing?.state === 'merged'
  const remedy = live && verdict ? reviewRemedy(review, status) : null
  const moved = remedy?.kind === 'review'
  const dialog = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLDivElement>(null)
  // Once the second press is given, the host is doing it: nothing may take it back.
  const doing = useRef<Verdict | null>(null)
  // The choice whose first press the host is answering.
  const asking = useRef<Verdict | null>(null)
  const pressTurn = useRef(0)
  const buttons = useRef(new Map<string, HTMLButtonElement>())
  // Read when a verdict lands, so a new one given later is the one that runs.
  const onLanded = useRef(landed)
  onLanded.current = landed
  const onAsk = useRef(ask)
  onAsk.current = ask
  const head = review.change.head
  const [failure, setFailureRequest] = useState<FailureRequest | null>(null)
  const sendFailure = useMemo(() => async (message: string) => (await onAsk.current?.(message)) ?? false, [])
  const reportDirect = useMemo(() => async (request: string, reason: string) => {
    setFailureRequest(failureRequest(handOver(request, reason, 'confirmed', head), sendFailure))
    return false
  }, [head, sendFailure])
  // Remove was pressed and Submit is showing what goes.
  const [removing, setRemoving] = useState(false)
  // A grammar suggestion taken in changes the user's own comment to it. Like any change of the notes, that takes back
  // the choice shown, to be shown again with the words as they are now.
  const suggestion: Suggestion = {
    takes: (original) => suggestionNote(notes, original) != null,
    register: (button, preview, original, words) => {
      const currentNotes = reviewMemory.getState().notesOf(review)
      const matches = currentNotes.filter(note => suggestionNote([note], original))
      const note = matches.length === 1 ? matches[0] : undefined
      if (!note || !notes.some(n => n.id === note.id && n.text === note.text) || preview.suggested?.filter(row => row.original.trim() === original.trim()).length !== 1) return
      const revision = reviewMemory.getState().of(review).notes
      const identity = JSON.stringify([review.snapshot,preview.confirm,note,original,words])
      return registerNativeSuggestion(button, {
        review, note:note.id, identity,
        current: () => live && !!verdict && !landing && (status?.head == null || status.head === head) && !doing.current && !choices.getState().busy && choices.getState().preview === preview && preview.suggested?.filter(row => row.original.trim() === original.trim()).length === 1 && preview.suggested.some(row => row.original === original && row.suggestion === words) && reviewMemory.getState().of(review).notes === revision && !reviewMemory.getState().of(review).draft && JSON.stringify([review.snapshot,preview.confirm,reviewMemory.getState().notesOf(review).find(n => n.id === note.id),original,words]) === identity,
      })
    },
    take: (original, words) => {
      const note = suggestionNote(reviewMemory.getState().notesOf(review), original)
      if (note) reviewMemory.getState().editNote(review, note.id, { text: words, intent: note.intent })
    },
  }

  const choices = useMemo(
    () =>
      createVerdictChoices({
        id: review.id,
        head,
        command: verdict ?? noHost,
        saveNotes: saveNotes ?? nothingToSave,
        current: () => true,
        suggestions: () => live && verdict ? selection.getState().drafts : null,
        comments: () => verdictComments(review.id, reviewMemory.getState().notesOf(review)),
        markSent: (ids) => reviewMemory.getState().markSent(review, ids, Date.now()),
        landed: (done, message, merging) => onLanded.current?.(done, message, merging),
        failed: createPanelFailure(kind, head, setFailureRequest, sendFailure, owner, review.id),
      }),
    [review, verdict, live, selection, saveNotes, head, kind, sendFailure, owner],
  )
  useEffect(() => choices.connect(), [choices])
  useLayoutEffect(() => selection.subscribe((state, before) => {
    if (!live || !verdict || doing.current || state.drafts === before.drafts) return
    const { busy, preview } = choices.getState()
    if (busy || preview) choices.suggestionsChanged()
  }), [choices, live, selection, verdict])
  const flow = useStore(choices)
  const armed = flow.preview?.verdict ?? null
  const removal = useMemo(
    () => createReviewRemoval({ id: review.id, command: verdict ?? noHost, removed: () => onLanded.current?.('discard', REMOVED), failed: (reason) => reportDirect('Only remove the review', reason) }),
    [review.id, verdict, reportDirect],
  )
  const removalFlow = useStore(removal)
  // A yes is never blocked: with nodes that need the reviewer not seen, its first press says how many (spec 053).
  const unseen = useSession((session) => unseenNeeds(session.review.nodes, session.seen))
  // What Submit shows for Remove: what goes, with its choices, once it was pressed.
  const removeShown = ways === 'both' ? removing && (armed === 'discard-branch' || flow.busy || flow.error != null) : removalFlow.asked || removalFlow.busy || (removing && removalFlow.error != null)

  // What a shown verdict sends is the notes as they stood. When they change, it is taken back, to be shown again.
  useEffect(() => {
    let known = reviewMemory.getState().of(review).notes
    return reviewMemory.subscribe((state) => {
      const now = state.of(review).notes
      if (now === known) return
      known = now
      const { preview, busy } = choices.getState()
      if (doing.current || !(preview || busy)) return
      choices.cancel()
      choices.setState({ message: 'Your notes changed, so that was taken back. Choose it again to see what goes now.' })
    })
  }, [choices, review])

  // Remove goes back to its line once nothing waits and nothing is wrong.
  useEffect(() => {
    if (removing && !armed && !flow.busy && flow.error == null && !removalFlow.asked && !removalFlow.busy && removalFlow.error == null) setRemoving(false)
  }, [armed, flow.busy, flow.error, removalFlow.asked, removalFlow.busy, removalFlow.error, removing])
  // Another choice taken takes Remove back.
  useEffect(() => {
    if (armed && armed !== 'discard-branch') {
      removal.cancel()
      setRemoving(false)
    }
  }, [armed, removal])

  // Submit takes the keyboard as it opens, so its keys are its own and none reaches the review underneath.
  useLayoutEffect(() => {
    dialog.current?.focus({ preventScroll: true })
  }, [])
  // The line that waits for its second press holds the keyboard, so Enter gives it and leaving takes it back. A key
  // still down from the first only repeats there, and the line stops repeats (`heldDown`): it takes a key pressed anew.
  // Remove's default, "Remove it and delete the branch", or its one choice, holds it the same way.
  useEffect(() => {
    const target = armed === 'discard-branch' ? 'remove-delete' : removalFlow.asked ? 'remove-review' : armed
    const button = target ? buttons.current.get(target) : undefined
    if (button && !inField()) button.focus({ preventScroll: true })
  }, [armed, removalFlow.asked])

  // A change that starts to land, here or elsewhere, takes back a choice that waits. A line that held the keyboard can
  // no longer hold it, so the keyboard goes to the box under the choices, and stays in Submit.
  const landingState = landing?.state ?? null
  useLayoutEffect(() => {
    if (!landingState) return
    if (!doing.current) choices.cancel()
    removal.cancel()
    if (dialog.current?.contains(document.activeElement)) (box.current ?? dialog.current).focus({ preventScroll: true })
  }, [landingState, choices, removal])

  useLayoutEffect(() => {
    if (moved && !doing.current && armed && isYes(armed)) choices.cancel()
  }, [moved, armed, choices])

  const press = async (choice: Verdict, recovery?: VerdictPreview) => {
    if (choices.getState().busy) return
    setFailureRequest(null)
    const turn = ++pressTurn.current
    if (choices.armed() === choice) {
      doing.current = choice
      asking.current = null
    } else asking.current = choice
    try {
      if (recovery) await choices.confirm(recovery)
      else await choices.press(choice)
    } finally {
      if (turn === pressTurn.current) {
        doing.current = null
        asking.current = null
      }
    }
  }
  // Remove's first press shows what goes: the host's own words for the no that deletes the branch, or, for another
  // author's pull request, what taking only the review out does.
  const pressRemove = () => {
    if (flow.busy || removalFlow.busy) return
    setFailureRequest(null)
    setRemoving(true)
    if (ways === 'both') void press('discard-branch')
    else {
      choices.cancel()
      removal.ask()
    }
  }
  const choose = (choice: RemoveChoice) => {
    if (choice.id === 'delete') void press('discard-branch')
    else {
      choices.cancel()
      void removal.run()
    }
  }
  const off = !verdict || landing != null || mergingInBg
  /** Whether a line can be chosen now. A key chooses only what a click could. */
  const usable = (line: SubmitLine): boolean => {
    if (line.kind === 'discuss') return ask != null
    if (off || (moved && line.kind === 'verdict' && isYes(line.verdict))) return false
    // What sends the reviewer's comments has nothing to send without one.
    return !(line.kind === 'verdict' && needsComment(line.verdict) && comments === 0 &&
      (!sendsComments(review.id, line.verdict) || (selection.getState().drafts?.ids.length ?? 0) === 0 || !live))
  }
  // The keyboard goes back to the review, unless something took it meanwhile, as the review's agent takes it for Discuss.
  const close = () => {
    if (doing.current) return
    choices.cancel()
    removal.cancel()
    const element = dialog.current
    if (element?.contains(document.activeElement)) element.closest<HTMLElement>('[data-rv-root]')?.focus({ preventScroll: true })
    onClose()
  }
  const act = (action: SubmitAction) => {
    switch (action.do) {
      case 'press': {
        const line = lines.find((each) => each.kind === 'verdict' && each.verdict === action.verdict)
        if (line && usable(line)) void press(action.verdict)
        return
      }
      case 'remove': {
        const line = lines.find((each) => each.kind === 'remove')
        if (line && usable(line)) pressRemove()
        return
      }
      case 'show-push':
        dialog.current?.querySelector<HTMLButtonElement>('[data-show-push]')?.click()
        return
      case 'discuss': {
        // From its line, or from Submit for ⌘D, which opens the agent with nothing waiting too, as it does from the review.
        if (ask == null) return
        const from = buttons.current.get('discuss') ?? dialog.current
        from?.dispatchEvent(new CustomEvent('rv-discuss', { bubbles: true }))
        close()
        return
      }
      case 'close':
        close()
        return
      case 'walk': {
        const stops = [...(dialog.current?.querySelectorAll<HTMLElement>('[data-submit-line]:not([disabled]), [data-review-follow-up] button:not([disabled])') ?? [])]
        const at = stops.indexOf(document.activeElement as HTMLElement)
        const next = at < 0 ? stops.at(action.by > 0 ? 0 : -1) : stops[Math.max(0, Math.min(stops.length - 1, at + action.by))]
        next?.focus({ preventScroll: true })
        next?.scrollIntoView({ block: 'nearest' })
        return
      }
      case 'none':
        return
    }
  }
  // A and M open Submit on their choice, which shows what it will do at once; pressed again while it is open, the same.
  const actNow = useRef(act)
  actNow.current = act
  const opening = asked.choice
  useEffect(() => {
    if (opening) actNow.current({ do: 'press', verdict: opening })
  }, [asked.key, opening])

  // A yes is never held back by what Hobkin's own review could not show either, as tests that did not run: its first
  // press says so, and offers to run the review again, as the header does, unless a run is under way. That takes the yes back.
  const answer = headerBadge(null, status ? assessmentOf(status) : undefined)
  const unansweredSaid = unansweredWords(answer)
  const unanswered: Unanswered | null = unansweredSaid
    ? {
        words: unansweredSaid,
        again: answer.kind === 'failed' ? 'Try again' : 'Run again',
        run:
          rebuild && live && !off && !underWay(status)
            ? () => {
                choices.cancel()
                box.current?.focus({ preventScroll: true })
                rebuild()
              }
            : null,
      }
    : null
  // Under the choices, Submit says something only while it has something to say.
  const speaks = removeShown || Boolean(landing) || mergingInBg || flow.busy || flow.error != null || flow.preview != null || flow.message != null || !live

  // Reuse the same dialog and keyboard handling. A saved review has no command
  // channel; it offers local work only, never a pretend submission.
  const followUp = !landing && !mergingInBg && !armed && !flow.busy && !removalFlow.busy && !removeShown && !flow.error && !removalFlow.error
    && (!verdict || decision != null || notes.length > 0 || status?.assessment?.fix?.state === 'waiting')
  const answerPanel = useRef<HTMLDivElement>(null)
  // React to the local choice phase, not each new answer string or a refreshed host status.
  const phase = !verdict || landing ? null
    : flow.busy || removalFlow.busy ? 'working'
    : flow.error || removalFlow.error ? 'error'
    : armed ?? (removeShown ? 'remove' : flow.message ? 'message' : 'ready')
  useReviewSlide(answerPanel, phase, 0, reduced)
  const lineOf = (line: SubmitLine) => {
    const key = line.kind === 'verdict' ? line.verdict : line.kind
    const choice = line.kind === 'verdict' ? line : null
    const waitingHere = choice ? armed === choice.verdict : line.kind === 'remove' && removeShown
    const working = choice != null && flow.busy && (doing.current === choice.verdict || asking.current === choice.verdict)
    const sends = choice && sendsComments(review.id, choice.verdict) ? selected : 0
    const counted = line.kind === 'discuss' ? line.questions : choice && needsComment(choice.verdict) ? comments + sends : null
    // Under its name, what it does; while it waits for its second press, how to give it; while the host works, that it does.
    let says = doesOf(line, kind, ways, codeHost, { ownPull, hasComments: comments + sends > 0 })
    if (choice && waitingHere && flow.preview?.keepEditsOn) says = 'Choose how to keep your edits below'
    else if (choice && waitingHere) says = 'Again, or ↵, to confirm'
    else if (choice && working) says = doing.current === choice.verdict ? choice.doing : 'Checking…'
    return (
      <Button
        key={key}
        ref={(element) => {
          if (element) buttons.current.set(key, element)
          else buttons.current.delete(key)
        }}
        data-stop
        data-submit-line
        data-verdict={line.kind === 'verdict' ? line.verdict : undefined}
        data-remove={line.kind === 'remove' ? '' : undefined}
        data-remove-kind={line.kind === 'remove' ? ways : undefined}
        data-armed={waitingHere}
        aria-pressed={line.kind === 'discuss' ? undefined : waitingHere}
        aria-keyshortcuts={line.keys}
        variant="ghost"
        className={cn('rv-verdict relative h-auto w-full justify-start gap-3 overflow-hidden rounded-xl px-2.5 py-2 text-left', line.kind === 'remove' && 'text-destructive hover:text-destructive')}
        // Not disabled while the host works: a focused line that is disabled drops the keyboard out of Submit. A press
        // then does nothing. A change that lands is past choosing, and some choices are not this review's to give.
        disabled={!usable(line)}
        // A stopped key presses nothing: Enter held from the first press, or Space held while it was clicked, does not confirm.
        onKeyDown={(event) => {
          if (heldDown(event)) event.preventDefault()
        }}
        onClick={() => act(lineAction(line))}
      >
        <span className="grid w-6 shrink-0 place-items-center">{line.keys ? <Kbd>{line.keys}</Kbd> : null}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-[14px] font-semibold">
            {line.label}
            {counted != null ? <span className="ml-1.5 tabular-nums">{counted}</span> : null}
          </span>
          <span className={cn('truncate font-sans text-[12.5px] font-normal', !waitingHere && 'text-muted-foreground')}>{says}</span>
          {sends > 0 ? <span className="text-[12px] text-muted-foreground">Sends {sends} suggested {sends === 1 ? 'comment' : 'comments'}</span> : null}
        </span>
        {waitingHere ? <span className="rv-confirm-time" aria-hidden="true" style={{ animationDuration: `${CONFIRM_MS}ms` }} /> : null}
      </Button>
    )
  }

  const couldRecover = live && !off && !removeShown && !flow.busy && !removalFlow.busy && !armed
  const update = couldRecover && remedy?.kind === 'update' ? remedy.request : null
  const reviewAgain = couldRecover && rebuild && !underWay(status) && (moved || (failure?.approval && flow.error && !update))
  const push = couldRecover && command && !moved
    ? forcePushForFailure(review, status, failure, flow.error) : null

  // Every key pressed in Submit is heard here first, before the review underneath could take it (`submitKey`).
  const hearKey = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as Element
    const press = { key: event.key, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, repeat: event.repeat, onButton: target.closest('button') != null, onSuggestion: target.closest('[data-review-comment-checkbox]') != null }
    const action = submitKey(press, lines, armed, !!push)
    if (!action) return
    event.preventDefault()
    event.stopPropagation()
    act(action)
  }

  const saidBox = (
    <div
      ref={box}
      role="status"
      tabIndex={-1}
      className={cn('rv-scroll min-h-0 flex-1 overflow-y-auto rounded-xl bg-background px-3 py-2.5 text-[13.5px] leading-[1.45] [overflow-wrap:anywhere] outline-none', push && 'max-h-[min(180px,25vh)] flex-auto')}
    >
      <Said choices={offeredChoices} codeHost={codeHost} live={live} flow={flow} doing={doing.current != null} landing={landing} mergeAsked={mergeAsked} unseen={unseen} unanswered={unanswered} suggestion={suggestion} />
    </div>
  )

  return (
    // A focus or a blur in Submit is its own: the steps panel it is drawn from must not come out for it.
    <div className="absolute inset-0 z-40 flex justify-center px-6 pt-[16vh] pb-6" onFocus={(event) => event.stopPropagation()} onBlur={(event) => event.stopPropagation()}>
      <button type="button" tabIndex={-1} aria-label="Close review actions" className="absolute inset-0 cursor-default bg-background/40" onClick={close} />
      <div
        ref={dialog}
        role="dialog"
        data-ui-drive-overlay="review-verdict"
        aria-label="Review actions"
        tabIndex={-1}
        data-rv-enter={reduced ? undefined : 'actions'}
        className={cn('rv-float rv-scroll relative flex max-h-full w-full flex-col gap-1 self-start overflow-y-auto rounded-2xl p-2 outline-none', verdict ? 'max-w-[460px]' : 'max-w-[560px]')}
        onKeyDownCapture={hearKey}
        onBlur={(event) => {
          // The keyboard leaving Submit takes back the choice that waits, but never one the host is doing.
          if (doing.current || event.currentTarget.contains(event.relatedTarget)) return
          if (choices.getState().preview) choices.cancel()
          removal.cancel()
        }}
      >
        <header className="flex items-center gap-2 px-2.5 pt-1.5 pb-1">
          <h2 className="min-w-0 flex-1 font-heading text-[15px] font-semibold">Review actions</h2>
          <button type="button" className="flex items-center gap-1.5 rounded-lg px-1.5 py-1 text-[12.5px] text-muted-foreground hover:bg-secondary" onClick={close} aria-label="Return to the review">
            <Kbd>esc</Kbd> <X size={16} aria-hidden />
          </button>
        </header>
        {verdict && why ? <p className="px-2.5 pb-1 text-[13px] text-pretty text-muted-foreground">{why}</p> : null}
        {live && verdict && !landing ? <SuggestedComments className="mx-2.5 mb-2 shrink-0" disabled={doing.current != null || removalFlow.busy} /> : null}
        {merged ? (
          <p className="flex items-center gap-2 px-2.5 py-2 font-heading text-[15px] leading-snug font-semibold text-pretty">
            <CircleCheck aria-hidden="true" className="size-[18px] shrink-0 text-ok-fg" />
            <span>{mergedWords(landing)}</span>
          </p>
        ) : verdict ? (
          <div className="flex shrink-0 flex-col gap-0.5" role="group" aria-label="What to do with the review">
            {lines.map(lineOf)}
          </div>
        ) : null}
        {update && command ? (
          <div className="mx-1 shrink-0 rounded-xl bg-secondary/60 px-3 py-2 text-[13px] leading-snug">
            <p>{status?.code?.conflict ? 'Conflicts with' : 'Behind'} <strong>{update.base}</strong>. The updated commit needs a new review and approval.</p>
            <RecoveryAction key={conflictKey(update)} id={review.id} request={update} command={command} editing={editing} />
          </div>
        ) : reviewAgain ? (
          <div className="mx-1 flex shrink-0 flex-col gap-2 rounded-xl bg-secondary/60 p-3 text-[13px]">
            {moved ? <p>This review is out of date. Check the current change before approving it.</p> : null}
            <Button data-stop data-submit-line variant="outline" onClick={() => { close(); rebuild!() }}>
              <RefreshCw aria-hidden className="size-4" /> Review latest commit
            </Button>
          </div>
        ) : null}
        {followUp ? (
          <ReviewFollowUp ref={speaks && (verdict || landing) ? undefined : answerPanel} review={review} status={status} notes={notes} decision={decision} risks={risks}
            local={!verdict} live={live} ask={ask} close={close} />
        ) : null}
        {speaks && (verdict || landing) ? (
          <div ref={answerPanel} className={cn('flex flex-col gap-1.5 pt-1', push ? 'shrink-0' : 'max-h-[min(340px,42vh)] min-h-0')}>
            {removeShown ? (
              <RemoveSaid ways={ways} choices={choosable} flow={flow} removal={removalFlow} lines={flow.preview?.verdict === 'discard-branch' ? flow.preview.lines : null} buttons={buttons} onChoose={choose} />
            ) : (
              saidBox
            )}
            {flow.preview?.keepEditsOn ? (
              <Button className="shrink-0 rounded-full" data-submit-line onKeyDown={event => { if (heldDown(event)) event.preventDefault() }}
                onClick={() => void press('approve-merge', flow.preview!)}>Keep edits on a new branch and merge</Button>
            ) : null}
            {push && command ? (
              <RecoveryAction key={conflictKey(push)} id={review.id} request={push} command={command} editing={editing} />
            ) : null}
            {failure && (flow.error || removalFlow.error) ? <AskLink key={failure.words} words={failure.words} ask={ask ? failure.ask : null} className="self-start" /> : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

/**
 * What Remove says once pressed: what will go, and its choices under it, "Remove it and delete the branch" first, as the
 * default. A choice that cannot be given yet, because the host has not said what it deletes, waits.
 */
function RemoveSaid({ ways, choices, flow, removal, lines, buttons, onChoose }: {
  ways: RemoveWays
  choices: RemoveChoice[]
  flow: { busy: boolean; preview: VerdictPreview | null; error: string | null }
  removal: { busy: boolean; error: string | null }
  lines: readonly string[] | null
  buttons: { current: Map<string, HTMLButtonElement> }
  onChoose: (choice: RemoveChoice) => void
}): ReactNode {
  const error = flow.error ?? removal.error
  const working = flow.busy || removal.busy
  const said = ways === 'review' ? REMOVE_REVIEW_LINES : lines
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-1.5" aria-label="What Remove will do">
      <div role="status" tabIndex={-1} className="rv-scroll flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto rounded-xl bg-background px-3 py-2 text-[13.5px] leading-[1.4] text-pretty [overflow-wrap:anywhere] outline-none">
        {error ? (
          <p className="flex items-start gap-2 text-bad-fg">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>{error}</span>
          </p>
        ) : working && !said ? (
          <p className="text-muted-foreground">Asking the host what it will do…</p>
        ) : (
          <>
            {said?.map((line, index) => <p key={index}>{line}</p>)}
            {ways === 'both' ? <p className="text-muted-foreground">{KEEPS}</p> : null}
          </>
        )}
      </div>
      <div className="flex shrink-0 flex-col gap-1.5">
        {choices.map((choice) => (
          <Button
            key={choice.id}
            ref={(element) => {
              if (element) buttons.current.set(`remove-${choice.id}`, element)
              else buttons.current.delete(`remove-${choice.id}`)
            }}
            data-stop
            data-remove-choice={choice.id}
            variant={choice.id === 'delete' || ways === 'review' ? 'destructive' : 'outline'}
            className="h-8 w-full justify-center rounded-full px-3 text-[13.5px] font-semibold"
            disabled={working || (choice.id === 'delete' && flow.preview?.verdict !== 'discard-branch')}
            // A stopped key presses nothing: the Enter that gave the first press does not give the second.
            onKeyDown={(event) => {
              if (heldDown(event)) event.preventDefault()
            }}
            onClick={() => onChoose(choice)}
          >
            <span className="truncate">{choice.label}</span>
          </Button>
        ))}
      </div>
    </div>
  )
}

/**
 * What Submit says under its choices: how the change lands, the host at work, what a choice will do while it waits for
 * its second press, the host's reason when it will not do it, its words when it did, or the sample notice. Nothing when
 * there is nothing to say.
 */
function Said({ choices, codeHost, live, flow, doing, landing, mergeAsked, unseen, unanswered, suggestion }: {
  suggestion: Suggestion
  choices: readonly VerdictChoice[]
  /** The code host a pull request is on, in words. */
  codeHost: string
  live: boolean
  flow: { busy: boolean; preview: VerdictPreview | null; error: string | null; message: string | null }
  doing: boolean
  landing: ReviewLanding | null
  mergeAsked: MergeAsked | null
  /** How many nodes that need the reviewer are not seen. */
  unseen: number
  unanswered: Unanswered | null
}): ReactNode {
  if (landing?.state === 'merged') return <p className="text-pretty text-muted-foreground">Nothing is left to decide here.</p>
  if (mergeAsked?.state === 'merging') {
    const hobkin = mergeAsked.hobkin
    return (
      <div className="flex flex-col gap-2">
        <p className="flex items-start gap-2.5 text-pretty">
          <span aria-hidden="true" className="pv-breath relative mt-[7px] size-2 shrink-0 rounded-full bg-primary" />
          <span>{mergeAsked.message ?? 'Merging in the background…'}</span>
        </p>
        {hobkin ? (
          <Button data-stop size="sm" variant="outline" className="h-7 self-start rounded-full px-2.5 text-[13px]" onClick={() => useView.getState().openAgentCanvas(hobkinAgentId(hobkin))}>
            Open conflict-fix agent
          </Button>
        ) : null}
      </div>
    )
  }
  if (landing?.state === 'refreshing') {
    return (
      <p className="flex items-start gap-2.5 text-pretty">
        {/* It breathes while the agent works, and holds still under reduced motion (preparing.css). */}
        <span aria-hidden="true" className="pv-breath relative mt-[7px] size-2 shrink-0 rounded-full bg-primary" />
        <span>{landing.message ?? 'Updating the branch. Review the result before merging.'}</span>
      </p>
    )
  }
  if (flow.busy) return <p className="text-muted-foreground">{doing ? 'The host is doing it…' : 'Asking the host what it will do…'}</p>
  if (flow.error) {
    return (
      <p className="flex items-start gap-2 text-bad-fg">
        <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <span>{flow.error}</span>
      </p>
    )
  }
  if (flow.preview) {
    const yes = isYes(flow.preview.verdict)
    const choice = choices.find((item) => item.verdict === flow.preview!.verdict)
    return <Preview choice={choice} codeHost={codeHost} preview={flow.preview} unseen={yes ? unseenWords(unseen) : null} unanswered={yes ? unanswered : null} suggestion={suggestion} />
  }
  if (flow.message) return <Markdown text={flow.message} />
  if (!live) return <p className="text-muted-foreground">Sample review: nothing is sent from here.</p>
  return null
}

/** The yeses, whose first press says what the reviewer has not seen. */
const isYes = (verdict: Verdict) => verdict === 'approve' || verdict === 'approve-merge'

/** Whether a grammar suggestion can be taken in, by the user's own comment it corrects, and taking it in. */
interface Suggestion {
  takes(original: string): boolean
  take(original: string, words: string): void
  register(button: HTMLButtonElement, preview: VerdictPreview, original: string, words: string): (() => void) | undefined
}

/** What a yes is told while Hobkin's own review gives it nothing to go on, and the way to run that review again. */
interface Unanswered {
  words: string
  /** The words of the way to run it again. */
  again: string
  /** Runs it again, or null where that is not offered. */
  run: (() => void) | null
}

/**
 * What a choice will do, as the host says it, while the choice waits for its second press. A yes given with nodes that
 * need the reviewer not seen says how many first, and that U goes to the next: the second press still does it.
 */
function Preview({ choice, codeHost, preview, unseen, unanswered, suggestion }: { choice: VerdictChoice | undefined; codeHost: string; preview: VerdictPreview; unseen: string | null; unanswered: Unanswered | null; suggestion: Suggestion }) {
  return (
    <div className="flex flex-col gap-2" aria-label={`What ${choice?.label ?? ''} will do`}>
      {unseen ? (
        <p className="flex items-start gap-2 text-pretty text-warn-fg">
          <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span>{unseen}</span>
        </p>
      ) : null}
      {unanswered ? (
        <div className="flex flex-col gap-1.5">
          <p className="flex items-start gap-2 text-pretty text-warn-fg">
            <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            <span>{unanswered.words}</span>
          </p>
          {unanswered.run ? (
            <Button data-stop size="sm" variant="outline" className="h-7 self-start rounded-full px-2.5 text-[13px]" onClick={unanswered.run}>
              <RefreshCw />
              {unanswered.again}
            </Button>
          ) : null}
        </div>
      ) : null}
      <p className="font-heading text-[12.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">{choice?.label} will</p>
      <ul className="flex flex-col gap-1 text-pretty">
        {preview.lines.map((line, index) => (
          <li key={index}>{line}</li>
        ))}
      </ul>
      {preview.note ? <pre className="rounded-lg bg-secondary/70 p-2.5 font-sans text-[13.5px] leading-[1.45] [overflow-wrap:anywhere] whitespace-pre-wrap">{preview.note}</pre> : null}
      {preview.suggested?.length ? (
        <div className="flex flex-col gap-1.5" aria-label="Grammar not changed">
          <p className="text-pretty">Not changed, since it could change what you meant. Use a suggestion to change your words to it:</p>
          {preview.suggested.map(({ original, suggestion: words }, index) => (
            <div key={index} className="flex flex-col gap-1 rounded-lg bg-secondary/70 p-2.5">
              <p className="text-[13.5px] leading-[1.45] [overflow-wrap:anywhere] whitespace-pre-wrap text-muted-foreground">{original}</p>
              <p className="text-[13.5px] leading-[1.45] [overflow-wrap:anywhere] whitespace-pre-wrap">{words}</p>
              {suggestion.takes(original) ? (
                <Button data-stop data-rv-suggestion ref={button => button ? suggestion.register(button, preview, original, words) : undefined} size="sm" variant="outline" className="h-7 self-start rounded-full px-2.5 text-[13px]" onClick={() => suggestion.take(original, words)}>
                  Use it
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {preview.post ? <CodeHostPost post={preview.post} codeHost={codeHost} /> : null}
      <p className="flex flex-wrap items-center gap-1 text-[13px] text-muted-foreground">
        {choice?.keys ? (
          <>
            <Kbd>{choice.keys}</Kbd> again,
          </>
        ) : null}
        <Kbd>↵</Kbd> or a second click within ten seconds does it. <Kbd>esc</Kbd> closes without taking action.
      </p>
    </div>
  )
}

const EVENT: Record<NonNullable<VerdictPreview['post']>['event'], string> = { APPROVE: 'an approval', COMMENT: 'a comment', REQUEST_CHANGES: 'a request for changes' }

/**
 * The review the pull request's code host will get, as the host will post it: its kind, the user's words when they
 * wrote any, and each comment on its lines.
 */
function CodeHostPost({ post, codeHost }: { post: NonNullable<VerdictPreview['post']>; codeHost: string }) {
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-secondary/70 p-2.5" aria-label={`The review ${codeHost} will get`}>
      <p className="font-heading text-[13px] font-semibold text-muted-foreground">
        {codeHost} gets {EVENT[post.event]}, on commit {post.commit_id.slice(0, 7)}
      </p>
      {post.body ? <p className="text-[13.5px] leading-[1.45] [overflow-wrap:anywhere] whitespace-pre-wrap">{post.body}</p> : null}
      {post.comments.map((comment, index) => (
        <div key={index} className="flex flex-col gap-0.5 border-t border-border pt-2">
          <p className="font-mono text-[12.5px] [overflow-wrap:anywhere] text-muted-foreground">
            {comment.path}, {comment.start_line ? `lines ${comment.start_line} to ${comment.line}` : `line ${comment.line}`}
            {comment.side === 'LEFT' ? ', as it was' : ''}
          </p>
          <p className="text-[13.5px] leading-[1.45] [overflow-wrap:anywhere] whitespace-pre-wrap">{comment.body}</p>
        </div>
      ))}
    </div>
  )
}
