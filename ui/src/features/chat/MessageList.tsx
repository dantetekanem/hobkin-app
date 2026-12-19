import { ArrowDown, ChevronRight, Monitor, Reply } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { createContext, memo, useContext, useEffect, useLayoutEffect, useRef } from 'react'
import { shellFields } from '#shared/protocol/snapshot.ts'
import { holdStill, useStill } from '@/app/still.ts'
import { useView } from '@/app/view-store.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { CacheMissRow } from '@/features/agent-activity/CacheMissRow.tsx'
import { MemoryLine } from '@/features/memory/MemoryLine.tsx'
import { MessageRecordings } from '@/features/voice/AudioNotePlayback.tsx'
import { ScheduleRuns } from '@/features/schedules/ScheduleRuns.tsx'
import { useHost } from '@/lib/host/index.ts'
import { sameFields } from '@/lib/host/frame.ts'
import { isLive as hobkinLive } from '@/lib/host/state.ts'
import { spring, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { arrivalsOf, copyOf, drawnOf, isLive, sameRows, splitRows, type Drawn, type RowGroup } from './chat-rows.ts'
import { useChat } from './chat-store.ts'
import { newestToDress, type DayGroup, type Entry, type MessageEntry, type NoticeEntry } from './conversation.ts'
import { CopyButton } from './CopyBlock.ts'
import type { Digest } from './digest.ts'
import { heldBy, type Holder } from './doing.ts'
import { useSettings, type MessageReveal } from '@/features/settings/store.ts'
import { bufferedBlocksOf, BufferedMarkdown, GrowingMarkdown, MessageText } from './markdown.ts'
import { useGlossesAtVersion } from './dressing.ts'
import { GlossedText, useNearView } from './ReplyText.ts'
import { shownTurn, stopLineId } from './stop-turn.ts'
import { ContinueButton } from './TalkControls.tsx'
import { nextReveal, revealedNow } from './stream-buffer.ts'
import { usePaced } from './use-paced.ts'
import type { PinnedScroll } from './use-pinned-scroll.ts'
import { useFirstWordShown } from './use-first-word.ts'
import { StoredImages } from './StoredImages.tsx'

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

// All rows see the same integration version. Only the list needs to listen for it on every host update.
const ReplyVersion = createContext<string | null>(null)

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
 * scrolled up. New content appears in place.
 */
export function MessageList({ days, epoch, scroll, empty, label }: MessageListProps) {
  // What the last paint showed, so new rows and replaced conversations can be followed.
  const drawn = useRef<Drawn | null>(null)
  const moves = drawn.current !== null && drawn.current.epoch === epoch
  const arrivals = arrivalsOf(days, epoch, drawn.current)
  const arriving = arrivals.size
  // Only the newest words ask an integration for glosses (093-reply-glosses).
  const dressable = newestToDress(days)
  const version = useHost(state => state.replies?.version ?? null)

  // Follow new rows or a replaced conversation before paint; a growing row is followed by the scroll itself.
  const { stick } = scroll
  useLayoutEffect(() => {
    if (!moves || arriving > 0) stick()
  }, [days, stick])

  useEffect(() => {
    drawn.current = drawnOf(days, epoch)
  }, [days, epoch])

  return (
    <div className="relative h-full min-h-0">
      {/* Keep the top fade mask on a non-scrolling wrapper so WebKit scrolls a clean unmasked layer. */}
      <div className="h-full [mask-image:linear-gradient(to_bottom,transparent,black_16px)]">
        <div
          ref={scroll.scroller}
          onScroll={scroll.onScroll}
          role="log"
          data-chat-transcript-target="main:main"
          aria-label="Messages"
          // What scrolls up under the header fades over the padding at the top, so no line is cut flat.
          className="scroll-quiet h-full overflow-x-hidden overflow-y-auto overscroll-contain px-4 pt-4"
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
                <h2
                  className="eyebrow mb-3 flex items-center gap-3 before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border"
                >
                  {day.label}
                </h2>
                <ol className="flex flex-col [&>li+li]:mt-4 [&>li[data-notice]+li[data-notice]]:mt-1">
                  <ReplyVersion value={version}>
                    <DayRows entries={day.entries} arrivals={arrivals} dressable={dressable} />
                  </ReplyVersion>
                </ol>
              </li>
            ))}
          </ol>
        </div>
      </div>

      <Newest pinned={scroll.pinned} jumpToLatest={scroll.jumpToLatest} />
    </div>
  )
}

/** Words arriving in the list don't change the scroll control or its entrance and exit. */
const Newest = memo(function Newest({ pinned, jumpToLatest }: Pick<PinnedScroll, 'pinned' | 'jumpToLatest'>) {
  const still = useStill()
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
      <AnimatePresence>
        {pinned ? null : (
          <motion.button
            type="button"
            onClick={jumpToLatest}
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
  )
})

/** Keep React from reconciling every stored row on each new word. Neither group adds a DOM wrapper. */
function DayRows({ entries, arrivals, dressable }: RowGroup) {
  const [history, tail] = splitRows(entries)
  return (
    <>
      <Rows entries={history} arrivals={arrivals} dressable={dressable} />
      <Rows entries={tail} arrivals={arrivals} dressable={dressable} />
    </>
  )
}

const Rows = memo(function Rows({ entries, arrivals, dressable }: RowGroup) {
  return entries.map(entry => <Row key={entry.key} entry={entry} order={arrivals.get(entry.key) ?? null} ask={dressable.has(entry.key)} />)
}, sameRows)

/**
 * One entry. `order` is its place among the entries arriving now, or null when it was already there. `ask` is true for
 * the conversation's newest words, which may ask for glosses. It draws again only when its own entry changes, so a
 * token draws the reply being written and no other row.
 */
const Row = memo(function Row({ entry, order, ask }: { entry: Entry; order: number | null; ask: boolean }) {
  const writing = entry.kind === 'message' && entry.state === 'writing'
  const arrivedHere = useRef(order !== null)
  const mode = useSettings(state => entry.kind === 'message' && entry.role === 'assistant' && (isLive(entry) || arrivedHere.current) ? state.messageReveal : 'natural')
  const text = useRevealed(entry.text, writing && mode === 'natural')
  const visible = mode === 'natural' || !writing || bufferedBlocksOf(text, true).length > 0
  useFirstWordShown(entry.key, visible && entry.kind === 'message' && entry.role === 'assistant' && /\S/.test(text))
  // As before the first word arrives, nothing is drawn before the first whole word.
  if (writing && (!text || !visible)) return null
  const mine = entry.kind === 'message' && entry.role === 'user'
  const memoryOffer = entry.kind === 'notice' && Boolean(entry.memory?.windowOffer)
  const addressed = memoryOffer || entry.kind==='message'&&entry.role!=='note'&&!entry.state&&!isLive(entry)&&!entry.key.startsWith('outbox:')
  return (
    <li
      data-chat-message-target={addressed?'main:main':undefined}
      data-chat-message-id={addressed?entry.key:undefined}
      data-chat-memory-row={memoryOffer?'':undefined}
      data-notice={entry.kind === 'notice' ? '' : undefined}
      // Extend only the background paint; the scroll pane clips it at its edges without changing row widths.
      className={cn('min-w-0', entry.kind === 'notice' && 'relative isolate [--notice-bg:var(--hb-surface-2)] dark:[--notice-bg:var(--hb-surface)] px-2 py-3 before:pointer-events-none before:absolute before:inset-0 before:-z-10 before:bg-[var(--notice-bg)] before:opacity-[var(--hb-opacity,1)] before:[box-shadow:0_0_0_100vmax_var(--notice-bg)] before:[clip-path:inset(0_-100vmax)]')}
    >
      <div
        className={cn('group/row flex min-w-0', entry.kind !== 'notice' ? 'flex-col gap-1' : 'items-baseline gap-2', mine && 'items-end')}
      >
        {entry.kind === 'shell' ? (
          <ShellTranscript message={{ role: 'bashExecution', ...entry }} at={entry.at} />
        ) : entry.kind === 'message' ? (
          <Message entry={{ ...entry, text }} mine={mine} mode={mode} ask={ask} />
        ) : entry.kind === 'schedule' ? (
          // A run of the main chat's own schedules: a quiet row with its time at its end, as a notice's.
          <ScheduleRuns row={entry} aside={<Clock at={entry.at} />} />
        ) : (
          <Notice entry={entry} />
        )}
      </div>
    </li>
  )
})

/** Current chat and saved History share the same literal native shell presentation. */
export function ShellTranscript({ message, at }: { message: unknown; at?: number | null }) {
  const shell = shellFields(message)
  if (!shell) return null
  const outcome = shell.cancelled ? 'Cancelled' : shell.exitCode === null ? 'Outcome unknown' : shell.exitCode === 0 ? 'Succeeded (exit 0)' : `Failed (exit ${shell.exitCode})`
  return (
    <details aria-label="Shell command" className="group/shell min-w-0 rounded-lg border border-border bg-surface-2 p-3">
      <summary className="eyebrow flex cursor-pointer list-none items-baseline gap-2 group-open/shell:mb-2 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="size-3.5 shrink-0 self-center group-open/shell:rotate-90" aria-hidden="true" />
        <span>Shell · {outcome}</span>
        {at == null ? null : <time dateTime={new Date(at).toISOString()}>{clock.format(at)}</time>}
      </summary>
      <pre className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-[13px]">{shell.command}</pre>
      {shell.commandPreviewCut ? <p className="text-[12px] text-muted-foreground">Command preview cut</p> : null}
      <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-words font-mono text-[13px]">{shell.output || '(no output)'}</pre>
      {shell.truncated ? <p className="text-[12px] text-muted-foreground">Pi truncated the captured output</p> : null}
      {shell.outputPreviewCut ? <p className="text-[12px] text-muted-foreground">Output preview cut</p> : null}
    </details>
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

/** Only messages still in the queue listen for what holds them. */
function QueueStatus({ at, badge = false }: { at: number | null; badge?: boolean }) {
  const held = useHost(state => at === null ? null : heldBy(state.snapshot, at))
  if (badge) return <span className="eyebrow rounded-full bg-surface-2 px-1.5 py-px text-foreground">{held ? 'Waiting' : 'Sending'}</span>
  return held ? <p role="status" className="max-w-[92%] text-[12px] text-muted-foreground">{HELD[held]}</p> : null
}

/** A delta can extend the unfinished word without changing any visible field. Only Row needs to pace it. */
const Message = memo(function Message({ entry, mine, mode, ask }: { entry: MessageEntry; mine: boolean; mode: MessageReveal; ask: boolean }) {
  const queued = entry.state === 'queued'
  const version = useContext(ReplyVersion)
  const copy = copyOf(entry)
  // A finished reply shows with the glosses an integration gives it, and the user's own message with its fixes. Only the
  // newest ask, once near the view; older ones keep what they were told (093-reply-glosses).
  const words = useRef<HTMLDivElement | null>(null)
  const near = useNearView(words, ask)
  const role = entry.role === 'user' ? 'user' : 'assistant'
  const glosses = useGlossesAtVersion(version, entry.role === 'user' || (entry.role === 'assistant' && entry.state !== 'writing') ? entry.text : null, 'main', near && ask, role)
  return (
    <>
      {/* The side a message is on says whose it is, so only an extension's note wears its name. The row keeps the
          height of its one line before the time is known, so a reply does not move when it is stored. */}
      <div className="flex min-h-[1.5em] items-center gap-2 text-[11px]">
        <span className={entry.role === 'note' ? 'eyebrow' : 'sr-only'}>{AUTHOR[entry.role]}</span>
        {queued ? <QueueStatus at={entry.at} badge /> : null}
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
      {entry.screenCaptureFrames ? (
        <div className="mt-0.5 mb-1 flex max-w-[92%] items-center gap-1.5 text-[12px] text-muted-foreground">
          <Monitor aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
          <span>Screen capture · {entry.screenCaptureFrames === 1 ? '1 screenshot' : `${entry.screenCaptureFrames} screenshots`}</span>
        </div>
      ) : null}
      {entry.text || entry.audioNotes?.length ? (
        <div
          ref={entry.text ? words : undefined}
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
          {entry.text ? (glosses ? <GlossedText text={entry.text} glosses={glosses} role={role} />
            : mode !== 'natural' ? <BufferedMarkdown text={entry.text} writing={entry.state === 'writing'} />
            : isLive(entry) ? <GrowingMarkdown text={entry.text} whole={entry.state !== 'writing'} /> : <MessageText text={entry.text} role={entry.role} />) : null}
          {entry.audioNotes?.length ? (
            <div className={entry.text ? 'mt-1.5' : undefined}><MessageRecordings notes={entry.audioNotes} /></div>
          ) : null}
        </div>
      ) : null}
      {queued ? <QueueStatus at={entry.at} /> : null}
      {entry.images ? entry.key.startsWith('outbox:') ? <div className="text-[12px] text-muted-foreground">{entry.images === 1 ? '1 image' : `${entry.images} images`}</div> : <StoredImages messageId={entry.key} count={entry.images} /> : null}
    </>
  )
}, (a, b) => a.mine === b.mine && a.mode === b.mode && a.ask === b.ask && sameFields(a.entry, b.entry))

/**
 * What shows of a reply being written: its finished lines, and the line still being written up to its last whole
 * word, at most one step every CADENCE_MS, so it grows a few words at a time rather than letter by letter
 * (`stream-buffer.ts`). The first step shows at once. A finished reply shows whole at once.
 */
function useRevealed(text: string, writing: boolean): string {
  return usePaced(text, writing, (all, shown) => nextReveal(all, shown, false), revealedNow)
}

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
        {review ? <OpenReview review={review} merged={entry.reviewMerged} /> : null}
        {entry.memory ? <MemoryLine note={entry.memory} message={entry.key} /> : null}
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

function OpenReview({ review, merged }: { review: string; merged?: true }) {
  return (
    <button
      type="button"
      className="ml-2 rounded-md px-1.5 py-0.5 text-[12.5px] font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-2"
      onClick={() => useView.getState().openReviewFor(review)}
    >
      {merged ? 'View merged review' : 'Open review'}
    </button>
  )
}

function DigestNotice({ entry, digest }: { entry: NoticeEntry; digest: Digest }) {
  return (
    <button
      type="button"
      onClick={() => useView.getState().openDigest(entry.key)}
      className="-mx-2 flex min-h-7 min-w-0 flex-1 items-center gap-2 rounded-lg px-2 py-1 text-left text-[13px] hover:bg-tone-1 focus-visible:outline-2"
    >
      <span className={cn('size-1.5 shrink-0 rounded-full', TONE_DOT[entry.tone])} aria-hidden="true" />
      <span className="sr-only">Open digest in canvas: </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate font-medium text-foreground">{digest.point}</span>
        {digest.preview && <span className="truncate text-[12px] text-muted-foreground">{digest.preview}</span>}
      </span>
      {entry.at !== null && <Clock at={entry.at} />}
      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
    </button>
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
