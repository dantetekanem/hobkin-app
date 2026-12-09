import { ChevronDown, ChevronRight, ExternalLink, Waypoints } from 'lucide-react'
import { AnimatePresence, motion, type Variants } from 'motion/react'
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { useStill } from '@/app/still.ts'
import { hostStore } from '@/lib/host/client.ts'
import { useView } from '@/app/view-store.ts'
import { useNow } from '@/features/chat/use-now.ts'
import { Button, buttonVariants } from '@/components/ui/button.tsx'
import { finishedReviewId } from '@/features/review/entry.ts'
import { rowLayout, type Leaving } from '@/features/reports/list-motion.ts'
import { clockTime, dayLabel, timeOf } from '@/features/reports/time.ts'
import { ProofCheckLine, ProofChips } from '@/features/proofs/ProofChips.tsx'
import { usePullRequests } from '@/integration/use-pulls.ts'
import { type FinishedChange } from '@/lib/host/index.ts'
import { openLink } from '@/lib/open-link.ts'
import { cn } from '@/lib/utils.ts'
import type { HobkinChoice } from './actions.ts'
import { factsOf, placeBefore, rowKey, whenWords, type Fact, type Tone } from './change-row.ts'
import { actionOf, gradeBlockOf, linesOf, sentenceOf, tagsOf, type Tag } from './change-list.ts'
import { Grades } from './Grades.tsx'
import { RowMenu } from './RowMenu.tsx'
import { finishedActionRowVersion } from '#shared/protocol/finished-action-navigation.ts'
import { useChangeActions } from './row-actions.ts'
import { ClampedLine, CloseWithoutMerging, REVIEW_AGAIN_TITLE, ReplyBox, UNDER_WAY, prNumber, variantOf } from './change-controls.tsx'
import { endAtWord } from './finished-cards.ts'
import { GradeChip, IssueLink, PullLink, ReviewBadge, SaidLine } from './parts.tsx'
import { saysHigh } from './review-badge.ts'
import { underWay } from './review-follow.ts'
import { clickPressesRow } from './row-press.ts'
import { sampleAssessmentOf } from './sample-reviews.ts'
import { useWorkUi } from './store.ts'
import { useChangeReview } from './use-change-review.ts'

/**
 * A finished change as a short row that opens in place (_specs/061-finished-changes-rows, and 066-work-one-list for
 * what it says). Closed, it has the general rate and the five grades in front, or the words for why it has none, then
 * its title with its priority, its small tags and one sentence, its size, its one action and a chevron. Open, it
 * shows everything a card held in two columns, under the same lines, which do not move.
 */

interface Props {
  change: FinishedChange
  /** The user's lowest rate: the least a change may be rated for its row to offer Merge. */
  lowest: number
  /** "2 of 5", when the change is a layer of a stack whose place the caller knows. A stack's own layers say it themselves. */
  place?: string | null
  /** A stack layer's open row: only what an open row holds, since the layer's line above it says its place and title. */
  bare?: boolean
  /** Opens drawn already open, and with the reply box under the note: for a stack's layers and for pictures. */
  initiallyOpen?: boolean
  live: boolean
  variants: Variants
  order: number
  onLeaving: (leaving: Leaving) => void
}

const TONE: Record<Tone, string> = { ok: 'text-ok-fg', bad: 'text-bad-fg', quiet: '' }

function FactPart({ fact, change }: { fact: Fact; change: FinishedChange }): ReactNode {
  if (fact.kind === 'project') return <span className="font-medium">{fact.text}</span>
  if (fact.kind === 'issue') return <IssueLink issue={change.issue} />
  if (fact.kind === 'pull') return <PullLink url={change.pr} />
  if (fact.kind === 'pull-state') return <span className={cn('whitespace-nowrap', TONE[fact.tone])}>{fact.text}</span>
  if (fact.kind === 'models') return <span className="inline-flex h-5 items-center rounded-full bg-surface-2 px-2 font-heading text-[11px] font-medium whitespace-nowrap">{fact.text}</span>
  return <span className="whitespace-nowrap tabular-nums">{fact.text}</span>
}

/** A small label over a part of an open row. Quieter than the text under it. */
function Part({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-[11.5px] leading-none text-muted-foreground">{label}</p>
      {children}
    </div>
  )
}

const TAG_TONE: Record<Tag['tone'], string> = { note: 'text-warn-fg', bad: 'text-bad-fg', quiet: 'text-muted-foreground' }

function TagChip({ tag }: { tag: Tag }) {
  return <span className={cn('mr-1.5 inline-block rounded-full border border-border px-2 align-[1px] text-[11px] leading-[18px] font-medium whitespace-nowrap', TAG_TONE[tag.tone])}>{tag.text}</span>
}

/**
 * When the change was written, the one part of a closed row that follows the clock. Every row reads the window's one
 * half-minute clock (`lib/clock.ts`), so many rows add no timer, and only this line draws again as minutes pass.
 */
function When({ at }: { at: string | undefined }) {
  const written = timeOf(at)
  const now = useNow(written !== null, 30_000)
  if (written === null) return <span className="h-4" />

  return (
    <span title={`${dayLabel(written, now)}, ${clockTime(written)}, when hobkin last wrote it`} className="h-4 whitespace-nowrap">
      {whenWords(at, now)}
    </span>
  )
}

function openingMotion({ still, bare }: { still: boolean; bare: boolean }) {
  if (still) return { initial: bare ? false : { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0, transition: { duration: 0.1 } } }
  const shut = { height: 0, opacity: 0, overflow: 'hidden' }
  return {
    initial: bare ? false : shut,
    animate: { height: 'auto', opacity: 1, transitionEnd: { overflow: 'visible' } },
    exit: { ...shut, transition: { duration: 0.16 } },
  }
}

export function ChangeRow({ change, lowest, place = null, bare = false, initiallyOpen = false, live, variants, order, onLeaving }: Props) {
  const still = useStill()
  const said = useWorkUi((state) => state.said[change.key])
  const pulls = usePullRequests()
  const [noteTarget, setNoteTarget] = useState<string | null>(null)
  const noteAuthority = useRef<string | null>(null)
  const closeNote = () => { noteAuthority.current = null; setNoteTarget(null) }
  const [opened, setOpened] = useState(initiallyOpen)
  const open = bare || opened
  const pull = change.pr ? pulls.find(({ url }) => url === change.pr) : undefined
  const reviewId = finishedReviewId(change, live)
  // A sample row's change review is the sample's, so nothing is asked for it.
  const followed = useChangeReview(live ? reviewId : null, change.head)
  const assessment = live ? followed.assessment : sampleAssessmentOf(change)
  const actions = useChangeActions({ change, live, onLeaving, again: followed.again, onDone: closeNote })
  const { busy, chosen, choose, reviewAgain, confirmationKey } = actions
  const noting = noteTarget === confirmationKey
  const openNote = () => { noteAuthority.current = confirmationKey; setNoteTarget(confirmationKey) }
  useLayoutEffect(() => {
    if (noteAuthority.current !== confirmationKey) closeNote()
    return () => { noteAuthority.current = null }
  }, [confirmationKey])
  const replyVersion = finishedActionRowVersion(change)
  const replySource = hostStore.getState()
  const sendReply = (note: string) => {
    // AnimatePresence keeps a dismissed editor mounted for its exit. It cannot send.
    if (noteAuthority.current !== confirmationKey) return
    if (live) {
      const current = hostStore.getState()
      const matches = current.work?.finished.flatMap(group => group.changes).filter(row => row.key === change.key)
      if (current.epoch !== replySource.epoch || current.home !== replySource.home || current.link !== 'open' || matches?.length !== 1 || finishedActionRowVersion(matches[0]!) !== replyVersion) { closeNote(); return }
    }
    void choose('changes', note)
  }
  const risky = saysHigh(assessment)
  // The project is the list's heading and what stands in the way is a tag, so the open row keeps the rest.
  const facts = factsOf(change, pull).filter(({ kind }) => kind !== 'project' && kind !== 'behind')
  const sentence = sentenceOf(change)
  const tags = tagsOf(change, pull)
  const block = gradeBlockOf(change, assessment?.state)
  const action = actionOf(change, lowest)
  const placed = place ?? placeBefore(change.stack)

  const review = () => {
    if (reviewId) useView.getState().openReviewFor(reviewId)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const key = rowKey({ key: event.key, onRow: event.target === event.currentTarget })
    if (key === null) return
    // Space would scroll the page, so the row takes it.
    event.preventDefault()
    if (key === 'review') review()
    else if (!bare) setOpened((was) => !was)
  }
  // A click on the row does what Enter does (053). One on its controls, links and chips is theirs.
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if (clickPressesRow(event)) review()
  }

  // A choice under way keeps the keyboard where it is: a plain disabled button would drop it.
  const control = { tabIndex: -1, 'data-row-control': '', size: 'sm' as const, disabled: busy, focusableWhenDisabled: true }
  const Chevron = open ? ChevronDown : ChevronRight

  const closedAction = () => {
    if (action.kind === 'review') {
      return (
        <Button {...control} disabled={false} variant="outline" onClick={review}>
          Review
        </Button>
      )
    }
    const choice = action.choice as Exclude<HobkinChoice, 'review'>
    const label = busy && chosen === choice ? (UNDER_WAY[choice] ?? `${action.label}…`) : action.label
    const variant = action.kind === 'merge' ? variantOf(choice, risky) : 'outline'
    return (
      <Button {...control} variant={variant} title={change.yes} onClick={() => void choose(choice)} className="max-w-[16rem] min-w-0">
        <span className="truncate">{label}</span>
      </Button>
    )
  }

  // A row opens with a short height and opacity change, and under Still with opacity alone.
  const opening = openingMotion({ still, bare })

  const body = (
    <div className={cn('flex flex-col gap-3 pb-1', !bare && 'border-t border-border/60 pt-3')}>
      <div className="flex min-h-5 flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-muted-foreground">
        {facts.map((fact, index) => (
          <span key={fact.kind + index} className="flex items-center gap-1.5">
            {index > 0 ? <span aria-hidden="true">·</span> : null}
            <FactPart fact={fact} change={change} />
          </span>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-x-8 gap-y-3 @[900px]:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-3 empty:hidden">
          {change.about ? (
            <Part label="What it did">
              <p className="text-[13px] leading-relaxed break-words">{change.about}</p>
            </Part>
          ) : null}
          {change.left ? (
            <Part label="Its note to you">
              <p className="text-[13px] leading-relaxed break-words">{change.left}</p>
            </Part>
          ) : null}
          <AnimatePresence>{noting ? <ReplyBox key={`noting:${confirmationKey}`} busy={busy} onSend={sendReply} onCancel={closeNote} /> : null}</AnimatePresence>
        </div>
        <div className="flex min-w-0 flex-col gap-3">
          <Part label="Proof">
            <ClampedLine lines={4} text={change.proof ? endAtWord(change.proof) : 'No proof: nothing recorded shows it works.'} />
          </Part>
          <Part label="Quality grades (not scheduling priority)">
            {change.head ? <p className="text-[12px] break-all">Current head: {change.head}</p> : <p>Head not sampled.</p>}
            {change.scoring && !change.scoring.stale ? <QualityEvidence scoring={change.scoring} /> : <p className="text-[12.5px]">No current quality rating.</p>}
            {change.historicalScoring ?? (change.scoring?.stale ? change.scoring : null) ? (
              <div className="rounded-lg border border-border p-2 text-muted-foreground">
                <p>Historical rating — not current evidence.</p>
                <QualityEvidence scoring={(change.historicalScoring ?? change.scoring)!} />
              </div>
            ) : null}
          </Part>
          {change.proofCheck ? <ProofCheckLine check={change.proofCheck} /> : null}
          {change.models?.length ? (
            <Part label="Model checks">
              <ProofChips project={change.slug} item={change.item} head={change.head} models={change.models} />
            </Part>
          ) : null}
        </div>
      </div>
      <p className="text-[12px] leading-snug break-words text-muted-foreground">
        {change.yes}
      </p>
      <div className="flex flex-wrap items-center gap-1.5">
        {change.choices.map(({ value, label }) => {
          if (value === 'diff') {
            return (
              <Button key={value} variant="outline" {...control} disabled={false} data-work-evidence-review={live && reviewId ? `review:${reviewId}` : undefined} onClick={review}>
                <Waypoints aria-hidden="true" />
                Review
              </Button>
            )
          }
          if (value === 'open') {
            return change.pr ? (
              <a
                key={value}
                href={change.pr}
                target="_blank"
                rel="noopener noreferrer"
                tabIndex={-1}
                data-row-control=""
                data-work-evidence-pr={live ? change.pr : undefined}
                onClick={(event) => openLink(event, change.pr!)}
                className={buttonVariants({ variant: 'ghost', size: 'sm' })}
              >
                Open PR #{prNumber(change.pr)}
                <ExternalLink aria-hidden="true" />
              </a>
            ) : null
          }
          if (value === 'review') {
            return (
              <Button key={value} {...control} disabled={busy || underWay(assessment)} variant="ghost" title={REVIEW_AGAIN_TITLE} onClick={() => void reviewAgain()}>
                Review again
              </Button>
            )
          }
          if (value === 'done') return <CloseWithoutMerging key={`${value}:${confirmationKey}`} label={label} busy={busy} onClose={() => choose('done')} />
          return (
            <Button key={value} {...control} variant={variantOf(value, risky)} title={change.yes} className={cn(value === 'decline' && 'text-bad-fg')} onClick={() => void choose(value)}>
              {busy && chosen === value ? (UNDER_WAY[value] ?? `${label}…`) : label}
            </Button>
          )
        })}
        <Button {...control} variant="ghost" data-work-action-inline={live ? (change.left ? 'reply' : 'ask-changes') : undefined} aria-expanded={noting} onClick={noting ? closeNote : openNote}>
          {change.left ? 'Reply to its note' : 'Ask for changes'}
        </Button>
      </div>
      {said?.tone === 'refused' ? <SaidLine tone="refused">{said.text}</SaidLine> : null}
    </div>
  )

  return (
    <motion.li layout={still ? false : 'position'} variants={variants} custom={order} initial="enter" animate="center" exit="gone" transition={rowLayout} className="relative">
      <div
        data-work-item=""
        data-work-main=""
        data-stop=""
        data-change={change.key}
        data-work-action-row={live && !bare ? change.key : undefined}
        data-work-action-inline-row={live && bare ? change.key : undefined}
        data-work-action-project={change.slug}
        data-work-action-version={finishedActionRowVersion(change)}
        data-work-head={change.head ?? ''}
        data-work-expanded={String(open)}
        tabIndex={-1}
        role="group"
        aria-label={`${change.project}: ${change.title}. ${sentence?.text ?? ''} A click or Enter opens it in Review. Space opens or closes it.`}
        onKeyDown={onKeyDown}
        onClick={onClick}
        className={cn('@container flex scroll-mt-[124px] scroll-mb-6 flex-col rounded-2xl bg-background px-4 outline-offset-[-2px] transition-colors duration-[160ms] ease-[ease] focus-visible:bg-tone-2', 'py-3', reviewId && 'pressable')}
      >
        {bare ? null : (
          <div className="grid grid-cols-[auto_minmax(0,1fr)_auto_auto_auto] items-center gap-x-2 gap-y-2 @[860px]:grid-cols-[6.5rem_minmax(0,1fr)_6.5rem_8.5rem_auto_auto]">
            <Grades block={block} lowest={lowest} />
            <div className="col-span-5 row-start-2 flex min-w-0 flex-col gap-1 @[860px]:col-span-1 @[860px]:col-start-2 @[860px]:row-start-1 @[860px]:mr-1">
              <div className="flex h-6 min-w-0 items-center gap-2">
                <GradeChip grade={change.grade} />
                {placed ? <span className="shrink-0 text-[12px] font-medium text-muted-foreground tabular-nums">{placed}</span> : null}
                <h4 title={change.title} className="min-w-0 truncate font-heading text-[15px] leading-6 font-semibold tracking-[-0.01em]">
                  {change.title}
                </h4>
                <ReviewBadge status={assessment} />
              </div>
              {sentence || tags.length ? (
                <p className="line-clamp-2 text-[13.5px] leading-[22px] break-words">
                  {tags.map((tag) => (
                    <TagChip key={tag.text} tag={tag} />
                  ))}
                  {sentence?.kind === 'note' ? <span className="sr-only">Its note to you: </span> : null}
                  {sentence?.text}
                </p>
              ) : null}
            </div>
            {/* Its size over when it was written, each line always there, so neither moves when the other changes. */}
            <div className="col-start-2 row-start-1 flex flex-col items-end text-right text-[12px] leading-4 text-muted-foreground tabular-nums @[860px]:col-start-3">
              <span className="hidden h-4 whitespace-nowrap @[860px]:block">{change.size ? linesOf(change.size.lines) : ''}</span>
              <When at={change.at} />
            </div>
            <div className="col-start-3 row-start-1 flex min-w-0 items-center justify-end @[860px]:col-start-4">{closedAction()}</div>
            <div className="col-start-4 row-start-1 @[860px]:col-start-5">
              <RowMenu key={confirmationKey} change={change} live={live} actions={actions} reviewing={underWay(assessment)} onReply={() => { setOpened(true); openNote() }} />
            </div>
            <Button
              {...control}
              disabled={false}
              variant="ghost"
              size="icon-sm"
              aria-expanded={open}
              data-work-detail-toggle=""
              aria-label={open ? 'Close the details' : 'Open the details'}
              title={open ? 'Close the details (Space)' : 'Open the details (Space)'}
              onClick={() => setOpened((was) => !was)}
              className="col-start-5 row-start-1 shrink-0 text-muted-foreground @[860px]:col-start-6"
            >
              <Chevron aria-hidden="true" />
            </Button>
          </div>
        )}
        <AnimatePresence initial={false}>
          {open ? (
            <motion.div
              key="open"
              initial={opening.initial}
              animate={opening.animate}
              exit={opening.exit}
              transition={{ type: 'spring', duration: 0.32, bounce: 0 }}
              className={bare ? '' : 'pt-3'}
            >
              {body}
            </motion.div>
          ) : null}
        </AnimatePresence>
      </div>
    </motion.li>
  )
}

function QualityEvidence({scoring}: {scoring: NonNullable<import('#shared/protocol/work.ts').FinishedChange['scoring']>}) {
  return <div data-work-quality="" className="text-[12.5px] leading-snug break-words">
    <p>Automatic rate: {scoring.rate.toFixed(1)} ({scoring.kind})</p>
    {scoring.head && <p className="break-all">Rated head: {scoring.head}</p>}
    {scoring.base && <p className="break-all">Rated base: {scoring.base}</p>}
    <dl>{scoring.scores.map(({name,score,evidence}) => <div key={name}><dt className="font-medium">{name}: {score ?? 'not given'}</dt><dd>{evidence || 'No evidence recorded.'}</dd></div>)}</dl>
  </div>
}
