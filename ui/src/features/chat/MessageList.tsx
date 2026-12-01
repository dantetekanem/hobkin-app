import { ArrowDown, ChevronRight, Reply } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { shellFields } from '#shared/protocol/snapshot.ts'
import { holdStill, useStill } from '@/app/still.ts'
import { useView } from '@/app/view-store.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { CacheMissRow } from '@/features/agent-activity/CacheMissRow.tsx'
import { tellUnfold } from '@/features/agent-activity/unfold.ts'
import { MemoryLine } from '@/features/memory/MemoryLine.tsx'
import { ScheduleRuns } from '@/features/schedules/ScheduleRuns.tsx'
import { useHost } from '@/lib/host/index.ts'
import { isLive as hobkinLive } from '@/lib/host/state.ts'
import { spring, stagger, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { arrangementOf, arrivalsOf, copyOf, drawnOf, isLive, type Drawn } from './chat-rows.ts'
import { useChat } from './chat-store.ts'
import type { DayGroup, Entry, MessageEntry, NoticeEntry } from './conversation.ts'
import { CopyButton } from './CopyBlock.ts'
import type { Digest, DigestLine } from './digest.ts'
import { heldBy, type Holder } from './doing.ts'
import { MessageText, risen, StreamingMarkdown, sunk } from './markdown.ts'
import { shownTurn, stopLineId } from './stop-turn.ts'
import { ContinueButton } from './TalkControls.tsx'
import { nextReveal } from './stream-buffer.ts'
import { usePaced } from './use-paced.ts'
import type { PinnedScroll } from './use-pinned-scroll.ts'
import { useFirstWordShown } from './use-first-word.ts'
import { StoredImages } from './StoredImages.tsx'

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

// What is above a new message glides up to make room. No bounce: it is the new message that lands.
const makeRoom = { layout: spring.sheet }

export interface MessageListProps {
  days: DayGroup[]
  /** Changes when the whole conversation was replaced, so a history that just loaded does not arrive piece by piece. */
  epoch: number
  scroll: PinnedScroll
  /** What to say when there is nothing to show. */
  empty: string
  /** A label over the conversation, such as "Sample data". */
  label?: string
}

/**
 * The conversation: days, messages, notices and the reply being written, following the newest unless the user
 * scrolled up. What arrives while the user is looking rises into place the way the pieces of a canvas screen
 * do, and what is above it makes room. What was already there when the conversation loaded does not move.
 */
export function MessageList({ days, epoch, scroll, empty, label }: MessageListProps) {
  const still = useStill()
  // What the last paint showed. Only what is new since then arrives with movement.
  const drawn = useRef<Drawn | null>(null)
  const moves = drawn.current !== null && drawn.current.epoch === epoch
  const arrivals = arrivalsOf(days, epoch, drawn.current)
  const arriving = arrivals.size
  // The rows measure where they are only when something arrived, left or was replaced, not as a reply grows.
  const arrangement = arrangementOf(days)

  // Before the browser paints, and before the rows are measured for their move: when a message arrives or the
  // conversation was replaced, the view goes to the newest message, so the rows above it are seen to travel there.
  // A reply growing inside its row is followed by the scroll itself.
  const { stick } = scroll
  useLayoutEffect(() => {
    if (!moves || arriving > 0) stick()
  }, [days, stick])

  useEffect(() => {
    drawn.current = drawnOf(days, epoch)
  }, [days, epoch])

  return (
    <div className="relative h-full min-h-0">
      <div
        ref={scroll.scroller}
        onScroll={scroll.onScroll}
        role="log"
        aria-label="Messages"
        // What scrolls up under the header fades over the padding at the top, so no line is cut flat.
        className="scroll-quiet h-full overflow-x-hidden overflow-y-auto overscroll-contain px-4 pt-4 [mask-image:linear-gradient(to_bottom,transparent,black_16px)]"
      >
        <ol ref={scroll.content} className="mx-auto flex max-w-[640px] flex-col gap-5 pb-2 pl-[6px]">
          {label ? (
            <li className="flex justify-center">
              <span className="eyebrow rounded-full bg-surface-2 px-2.5 py-1">{label}</span>
            </li>
          ) : null}
          {days.length === 0 ? <li className="py-10 text-center text-[14px] text-muted-foreground">{empty}</li> : null}
          {days.map((day) => (
            <li key={day.key}>
              <motion.h2
                layout="position"
                layoutDependency={arrangement}
                transition={makeRoom}
                className="eyebrow mb-3 flex items-center gap-3 before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
              >
                {day.label}
              </motion.h2>
              <ol className="flex flex-col gap-4">
                {day.entries.map((entry) => (
                  <Row key={entry.key} entry={entry} order={arrivals.get(entry.key) ?? null} arrangement={arrangement} />
                ))}
              </ol>
            </li>
          ))}
        </ol>
      </div>

      <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
        <AnimatePresence>
          {scroll.pinned ? null : (
            <motion.button
              type="button"
              onClick={scroll.jumpToLatest}
              initial={holdStill({ opacity: 0, transform: 'translateY(10px) scale(0.96)' }, still)}
              animate={holdStill({ opacity: 1, transform: 'translateY(0px) scale(1)', transition: spring.alive }, still)}
              exit={holdStill({ opacity: 0, transform: 'translateY(10px) scale(0.96)', transition: tween.exit }, still)}
              className="pointer-events-auto flex h-8 items-center gap-1.5 rounded-full border border-border bg-card pr-1.5 pl-3 text-[12px] font-medium shadow-panel outline-offset-2 transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2"
            >
              <ArrowDown className="size-3.5" aria-hidden="true" />
              Newest
              <Kbd>⌘↓</Kbd>
            </motion.button>
          )}
        </AnimatePresence>
      </div>
    </div>
  )
}

/**
 * One entry. `order` is its place among the entries arriving now, or null when it was already there. It draws again
 * only when its own entry changes, so a token draws the reply being written and no other row.
 */
const Row = memo(function Row({ entry, order, arrangement }: { entry: Entry; order: number | null; arrangement: string }) {
  const still = useStill()
  const writing = entry.kind === 'message' && entry.state === 'writing'
  const text = useRevealed(entry.text, writing)
  // The time to a reply's first word ends when its words are first on screen.
  useFirstWordShown(entry.key, entry.kind === 'message' && entry.role === 'assistant' && /\S/.test(text))
  // As before the first word arrives, nothing is drawn before the first whole word.
  if (writing && !text) return null
  const mine = entry.kind === 'message' && entry.role === 'user'
  // Several arriving together land one after another.
  const delay = Math.min(order ?? 0, 6) * stagger
  return (
    // The row itself only ever changes place, to make room. The rise is on what it holds.
    <motion.li layout="position" layoutDependency={arrangement} transition={makeRoom} className="min-w-0">
      <motion.div
        initial={order === null ? false : holdStill(sunk, still)}
        animate={holdStill(risen, still)}
        transition={{ transform: { ...spring.rise, delay }, opacity: { ...tween.enter, delay } }}
        // A message grows from the side it was said on.
        style={{ transformOrigin: mine ? '100% 100%' : '0% 100%' }}
        className={cn('group/row flex min-w-0', entry.kind !== 'notice' ? 'flex-col gap-1' : 'items-baseline gap-2', mine && 'items-end')}
      >
        {entry.kind === 'shell' ? (
          <ShellTranscript message={{ role: 'bashExecution', ...entry }} at={entry.at} />
        ) : entry.kind === 'message' ? (
          <Message entry={{ ...entry, text }} mine={mine} />
        ) : entry.kind === 'schedule' ? (
          // A run of the main chat's own schedules: a quiet row with its time at its end, as a notice's.
          <ScheduleRuns row={entry} aside={<Clock at={entry.at} />} />
        ) : (
          <Notice entry={entry} />
        )}
      </motion.div>
    </motion.li>
  )
})

/** Current chat and saved History share the same literal native shell presentation. */
export function ShellTranscript({ message, at }: { message: unknown; at?: number | null }) {
  const shell = shellFields(message)
  if (!shell) return null
  const outcome = shell.cancelled ? 'Cancelled' : shell.exitCode === null ? 'Outcome unknown' : shell.exitCode === 0 ? 'Succeeded (exit 0)' : `Failed (exit ${shell.exitCode})`
  return (
    <section aria-label="Shell command" className="min-w-0 rounded-lg border border-border bg-surface-2 p-3">
      <div className="eyebrow mb-2 flex items-baseline gap-2">
        <span>Shell · {outcome}</span>
        {at == null ? null : <time dateTime={new Date(at).toISOString()}>{clock.format(at)}</time>}
      </div>
      <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-[13px]">{shell.command}</pre>
      {shell.commandPreviewCut ? <p className="text-[12px] text-muted-foreground">Command preview cut</p> : null}
      <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words font-mono text-[13px]">{shell.output || '(no output)'}</pre>
      {shell.truncated ? <p className="text-[12px] text-muted-foreground">Pi truncated the captured output</p> : null}
      {shell.outputPreviewCut ? <p className="text-[12px] text-muted-foreground">Output preview cut</p> : null}
    </section>
  )
}

const AUTHOR: Record<MessageEntry['role'], string> = { user: 'You', assistant: 'hobkin', note: 'Note' }

/** A row's time at its end, as a notice has it. */
function Clock({ at }: { at: number }) {
  return (
    <time dateTime={new Date(at).toISOString()} className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
      {clock.format(at)}
    </time>
  )
}

const HELD: Record<Holder, string> = {
  compacting: 'hobkin is compacting the conversation. Your message goes as soon as that ends.',
  turn: 'hobkin is finishing its turn. Your message goes as soon as that ends.',
}

function Message({ entry, mine }: { entry: MessageEntry; mine: boolean }) {
  const queued = entry.state === 'queued'
  // A message hobkin has not taken yet says what it waits behind, if anything. A message already taken never looks.
  const sentAt = queued ? entry.at : null
  const held = useHost((state) => (sentAt === null ? null : heldBy(state.snapshot, sentAt)))
  const copy = copyOf(entry)
  return (
    <>
      {/* The side a message is on says whose it is, so only an extension's note wears its name. The row keeps the
          height of its one line before the time is known, so a reply does not move when it is stored. */}
      <div className="flex min-h-[1.5em] items-center gap-2 text-[11px]">
        <span className={entry.role === 'note' ? 'eyebrow' : 'sr-only'}>{AUTHOR[entry.role]}</span>
        {queued ? <span className="eyebrow rounded-full bg-surface-2 px-1.5 py-px text-foreground">{held ? 'Waiting' : 'Sending'}</span> : null}
        {entry.at === null ? null : (
          <time dateTime={new Date(entry.at).toISOString()} className="text-[11px] text-muted-foreground tabular-nums">
            {clock.format(entry.at)}
          </time>
        )}
        {/* Shown while the pointer is on the reply or the keyboard is on the button, and no taller than the row. */}
        {copy === null ? null : <CopyButton text={copy} className="-my-1 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100" />}
      </div>
      {entry.about ? (
        <div className="mt-0.5 mb-1 flex max-w-[92%] items-center gap-1.5 text-[12px] text-code-fg">
          <Reply aria-hidden="true" className="size-3.5 shrink-0" />
          <span className="truncate">About {entry.about}</span>
        </div>
      ) : null}
      {entry.text ? (
        <div
          aria-busy={entry.state === 'writing' || undefined}
          // A theme's CSS names a message's text by whose it is (084-theme-styles).
          data-part="message"
          data-role={mine ? 'user' : 'hobkin'}
          className={cn(
            // Numbers in a sentence are set as text. The page's own line up for its lists and counters.
            'min-w-0 text-[15px] leading-relaxed break-words proportional-nums',
            // hobkin's words run to the conversation's right edge, where its other rows end. The user's own keep to a bubble.
            mine && 'max-w-[92%] rounded-2xl rounded-br-md bg-secondary px-3.5 py-2',
            // A queued message waits in a lighter tone until hobkin takes it. Opacity only, so it costs no layout.
            'transition-opacity duration-[220ms] ease-[ease]',
            queued && 'opacity-60',
          )}
        >
          {isLive(entry) ? <WritingText text={entry.text} /> : <MessageText text={entry.text} role={entry.role} />}
        </div>
      ) : null}
      {held ? <p role="status" className="max-w-[92%] text-[12px] text-muted-foreground">{HELD[held]}</p> : null}
      {entry.images ? entry.key.startsWith('outbox:') ? <div className="text-[12px] text-muted-foreground">{entry.images === 1 ? '1 image' : `${entry.images} images`}</div> : <StoredImages messageId={entry.key} count={entry.images} /> : null}
    </>
  )
}

/**
 * What shows of a reply being written: its finished lines, and the line still being written up to its last whole
 * word, at most one step every CADENCE_MS, so it grows a few words at a time rather than letter by letter
 * (`stream-buffer.ts`). The first step shows at once. A finished reply shows whole at once.
 */
function useRevealed(text: string, writing: boolean): string {
  return usePaced(text, writing, (all, shown) => nextReveal(all, shown, false))
}

/**
 * A reply as it arrives. It remembers where each piece began, so each piece fades in once as it first shows while
 * the words before it stay still. It keeps every piece until the reply is stored: Markdown keys its spans by their
 * order, so dropping an old piece would hand each later piece the span, and the fade, of the one before it. Drawn
 * again with the same text, it does nothing, so a word arriving that does not show yet costs no drawing.
 */
const WritingText = memo(function WritingText({ text }: { text: string }) {
  const still = useStill()
  const seen = useRef<{ text: string; marks: number[] }>({ text: '', marks: [] })
  if (text !== seen.current.text) {
    // Text the model rewrote starts over as one piece.
    const grew = text.startsWith(seen.current.text)
    seen.current = { text, marks: grew ? [...seen.current.marks, seen.current.text.length] : [0] }
  }
  return <StreamingMarkdown text={text} marks={seen.current.marks} still={still} />
})

const TONE_DOT: Record<NoticeEntry['tone'], string> = {
  critical: 'bg-bad',
  blocked: 'bg-warn',
  useful: 'bg-ok',
  quiet: 'bg-border-strong',
  system: 'bg-foreground',
}

const TONE_NAME: Record<NoticeEntry['tone'], string> = {
  critical: 'Critical',
  blocked: 'Blocked',
  useful: 'Useful',
  quiet: 'Notice',
  system: 'You',
}

function Notice({ entry }: { entry: NoticeEntry }) {
  const quiet = entry.tone === 'quiet'
  const { review } = entry
  if (/^notice:[^:]+:cache-miss:/.test(entry.key)) {
    return (
      <>
        <CacheMissRow className="flex-1">{entry.text}{entry.count > 1 && ` ×${entry.count}`}</CacheMissRow>
        {entry.at !== null && <Clock at={entry.at} />}
      </>
    )
  }
  if (entry.digest) return <DigestNotice entry={entry} digest={entry.digest} />
  return (
    <>
      {/* The tone is said in words for a screen reader, and shown as a color for the eye. */}
      <span className={cn('size-1.5 shrink-0 translate-y-[-2px] rounded-full', TONE_DOT[entry.tone])} aria-hidden="true" />
      <span className="sr-only">{TONE_NAME[entry.tone]}:</span>
      <span className={cn('min-w-0 flex-1 text-[13px] leading-snug break-words', quiet ? 'text-muted-foreground' : 'text-foreground')}>
        {entry.text}
        {entry.count > 1 ? <span className="ml-1.5 text-muted-foreground tabular-nums">×{entry.count}</span> : null}
        {review ? <OpenReview review={review} /> : null}
        {entry.memory ? <MemoryLine note={entry.memory} /> : null}
        {entry.tone === 'system' ? <ContinueStopped line={entry.key} /> : null}
      </span>
      {entry.at === null ? null : (
        <time dateTime={new Date(entry.at).toISOString()} className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
          {clock.format(entry.at)}
        </time>
      )}
    </>
  )
}

function OpenReview({ review }: { review: string }) {
  return (
    <button
      type="button"
      className="ml-2 rounded-md px-1.5 py-0.5 text-[12.5px] font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-2"
      onClick={() => useView.getState().openReviewFor(review)}
    >
      Open review
    </button>
  )
}

/**
 * A digest from hobkin's desk (075-chief-of-staff S4): one row with its point, which opens in place to what it held,
 * each line with its own Open review, or See and Undo. The row's line keeps its place and height open or closed, with
 * the chevron at its end, and what opens pushes the conversation below it down. The view is told first, so it holds
 * where the user reads instead of following the end.
 */
function DigestNotice({ entry, digest }: { entry: NoticeEntry; digest: Digest }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const lines = useId()
  const toggle = () => {
    tellUnfold(box.current, open)
    setOpen(!open)
  }
  return (
    <div ref={box} className="flex min-w-0 flex-1 flex-col">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? lines : undefined}
        onClick={toggle}
        className="-mx-2 flex h-6 min-w-0 items-center gap-2 rounded-lg px-2 text-left transition-colors duration-[160ms] ease-[ease] hover:bg-tone-1 focus-visible:outline-2"
      >
        <span className={cn('size-1.5 shrink-0 rounded-full', TONE_DOT[entry.tone])} aria-hidden="true" />
        <span className="sr-only">{TONE_NAME[entry.tone]}:</span>
        <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">{digest.point}</span>
        {entry.at === null ? null : (
          <time dateTime={new Date(entry.at).toISOString()} className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
            {clock.format(entry.at)}
          </time>
        )}
        <ChevronRight
          className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-[220ms] ease-[cubic-bezier(0.23,1,0.32,1)]', open && 'rotate-90')}
          aria-hidden="true"
        />
      </button>
      {open ? (
        <div id={lines} className="flex min-w-0 flex-col gap-1.5 pt-1 pl-3.5">
          {digest.notes.map((note, index) => (
            <p key={index} className="text-[13px] leading-snug break-words text-muted-foreground">
              {note}
            </p>
          ))}
          <ul className="flex min-w-0 flex-col gap-1.5">
            {digest.lines.map((line, index) => (
              <DigestItem key={index} line={line} />
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

/** One line a digest held: a dot for whether it is for today, its words, and what it lets the user do. */
function DigestItem({ line }: { line: DigestLine }) {
  const today = line.level === 'P0' || line.level === 'P1'
  return (
    <li className="flex min-w-0 items-baseline gap-2">
      <span className={cn('size-1 shrink-0 translate-y-[-2px] rounded-full', today ? 'bg-ok' : 'bg-border-strong')} aria-hidden="true" />
      <span className="sr-only">{today ? 'For today:' : 'Can wait:'}</span>
      <span className={cn('min-w-0 flex-1 text-[13px] leading-snug break-words', today ? 'text-foreground' : 'text-muted-foreground')}>
        {line.text}
        {line.review ? <OpenReview review={line.review} /> : null}
        {line.memory ? <MemoryLine note={line.memory} /> : null}
      </span>
    </li>
  )
}

/**
 * Continue, on Chat's line for the turn the user stopped, while nothing has started since. Pi cannot resume a stopped run,
 * so hobkin sends the word Continue as the user's message. Enter in an empty message does the same.
 */
function ContinueStopped({ line }: { line: string }) {
  const offered = useHost((state) => {
    const stopped = state.snapshot.mainStopped
    if (!hobkinLive(state) || typeof stopped !== 'string') return false
    return stopLineId(stopped) === line && shownTurn(state) === null
  })
  if (!offered) return null
  return <ContinueButton className="ml-2" onContinue={() => useChat.getState().continueTurn()} />
}
