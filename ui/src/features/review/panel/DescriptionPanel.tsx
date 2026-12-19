import { LoaderCircle, RefreshCw, Sparkles, X } from 'lucide-react'
import { motion } from 'motion/react'
import { createElement, memo, useEffect, useRef, useState, type ReactElement } from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { create } from 'zustand'
import type { CommandArgs, CommandResults } from '#shared/commands/registry.ts'
import { describedMarkdown } from '#shared/review/description.ts'
import { targetOfReviewId } from '#shared/review/ids.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { cn } from '@/lib/utils.ts'
import { useReduced, useRig, useSession, useSessionStore } from '../state/context.tsx'
import { useReviewSlide } from '../useReviewSlide.ts'

type DescriptionName = 'review.description-brief' | 'review.description-image'
/** The host's commands for a pull request's description: its brief and its images. */
export type DescriptionCommand = <Name extends DescriptionName>(name: Name, args: CommandArgs<Name>) => Promise<CommandResults[Name]>

/** How wide the description is beside the panel: wide enough to read and to show a picture, never all of the canvas. */
export const descriptionWidth = (canvas: number): number => Math.round(Math.min(760, Math.max(420, canvas * 0.46)))

/** One review's brief, as the window has it: the words, when they were made, which the reader is reading, and how the last ask went. */
interface Brief {
  text: string | null
  at: string | null
  view: 'written' | 'brief'
  busy: boolean
  error: string | null
}

const NO_BRIEF: Brief = { text: null, at: null, view: 'written', busy: false, error: null }

/** The briefs of the reviews opened since the window started, by review. The host keeps each one in the home. */
const useBriefs = create<{ briefs: Readonly<Record<string, Brief>> }>()(() => ({ briefs: {} }))
const changeBrief = (review: string, part: Partial<Brief>) =>
  useBriefs.setState((state) => ({ briefs: { ...state.briefs, [review]: { ...(state.briefs[review] ?? NO_BRIEF), ...part } } }))

/** Asks the host for the brief, made the first time and kept after that, or made anew when `again`. */
async function makeBrief(review: string, command: DescriptionCommand, again = false) {
  changeBrief(review, { busy: true, error: null })
  try {
    const made = await command('review.description-brief', { id: review, ...(again ? { again: true } : {}) })
    changeBrief(review, { text: made.text, at: made.at, view: 'brief', busy: false })
  } catch (error) {
    changeBrief(review, { busy: false, error: error instanceof Error ? error.message : String(error) })
  }
}

/** The images drawn since the window started, by address: a description opened again draws them at once. */
const drawnImages = new Map<string, string>()

/**
 * A pull request's description in a panel of its own (spec 086): it comes out from under the review's panel on its
 * right, the full height of the review, as if the panel grew to read it, and floats over the graph, so nothing under it
 * moves. It draws the description's Markdown with its pictures, tables, lists and code. "Make it brief" asks hobkin for
 * the description rewritten the Presidential Brief way, kept on this Mac, and the reader moves between it and the words
 * as written. Escape, or its close button, puts it away.
 *
 * The user, 2026-12-03: "description should be a whole panel like extending sidebar to the right, where it will render
 * images and more, and with a button option 'Make it brief' ... (like steps to test, just need what i am reading)".
 */
export function DescriptionPanel({ canvas, room, command }: { canvas: number; room: number; command: DescriptionCommand | null }) {
  const rig = useRig()
  const reduced = useReduced()
  const open = useSession((session) => session.description)
  const pull = useSession((session) => targetOfReviewId(session.review.id)?.kind === 'pull')
  const width = Math.min(descriptionWidth(canvas), Math.max(0, room))
  return (
    // At the right edge of the panel as it is on screen, the panel over it: the description slides out from under it.
    <motion.div className="pointer-events-none absolute inset-y-0 left-0 z-[14] overflow-hidden" style={{ x: rig.side, width: width + 40 }}>
      <div className="rv-description-slide absolute inset-y-0 left-0" data-open={open} data-move={!reduced} style={{ width }}>
        {/* Only the surface can linger on close. The content is immediately readable on open and never retained on exit. */}
        <div aria-hidden="true" className="rv-description-panel absolute inset-0" />
        {open ? (
          <aside
            aria-label={pull ? "The pull request's description" : 'Local work item description'}
            data-rv-description
            className="pointer-events-auto absolute inset-0 flex flex-col"
          >
            <DescriptionBody command={pull ? command : null} />
          </aside>
        ) : null}
      </div>
    </motion.div>
  )
}

function DescriptionBody({ command }: { command: DescriptionCommand | null }) {
  const store = useSessionStore()
  const review = useSession((session) => session.review)
  const pull = targetOfReviewId(review.id)?.kind === 'pull'
  const brief = useBriefs((state) => (pull ? state.briefs[review.id] : null) ?? NO_BRIEF)
  const written = review.change.description
  const reading = brief.view === 'brief' && brief.text ? brief.text : null
  const shown = reading ?? (written ? describedMarkdown(written) : '')
  const view = reading ? 'brief' : 'written'
  const body = useRef<HTMLDivElement>(null)
  const reduced = useReduced()
  useReviewSlide(body, view, reading ? -1 : 1, reduced)

  return (
    <>
      <header className="flex shrink-0 items-center gap-2 border-b border-border px-5 pt-4 pb-3">
        <h2 className="min-w-0 flex-1 truncate font-heading text-[15px] font-semibold">Description</h2>
        {brief.text ? <ViewSwitch review={review.id} view={brief.view} /> : written && command ? <MakeBrief review={review.id} busy={brief.busy} command={command} /> : null}
        <button
          type="button"
          aria-label="Close the description"
          title="Close the description (esc)"
          onClick={() => {
            store.getState().closeDescription()
            document.querySelector<HTMLElement>('[data-rv-root]')?.focus({ preventScroll: true })
          }}
          className="grid size-8 shrink-0 place-items-center rounded-full text-muted-foreground transition-[background-color,color] duration-[160ms] hover:bg-secondary hover:text-foreground [&_svg]:size-4"
        >
          <X />
        </button>
      </header>
      {brief.error ? (
        <p role="alert" className="shrink-0 px-5 pt-3 text-[13px] text-bad-fg">
          It could not be made brief. {brief.error}
        </p>
      ) : null}
      <div className="rv-scroll min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-6" tabIndex={-1}>
        <h3 className="mb-3 font-heading text-xl font-semibold [overflow-wrap:anywhere]">{review.change.title}</h3>
        {!pull ? <p className="mb-3 text-sm text-muted-foreground">From the local Work item.</p> : null}
        <div ref={body}>
          {shown ? (
            <DescriptionText key={view} markdown={shown} review={review.id} command={command} />
          ) : (
            <p className="text-[14px] text-muted-foreground">
              {pull && written === '' ? 'This pull request has no description.' : 'No description was saved with this review.'}
            </p>
          )}
        </div>
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-border px-5 py-2.5 text-[12.5px] text-muted-foreground">
        {reading && command ? (
          <>
            <span className="min-w-0 flex-1 truncate">Made brief by hobkin and kept on this Mac. Nothing is posted.</span>
            <button type="button" disabled={brief.busy} onClick={() => void makeBrief(review.id, command, true)} className="pressable flex items-center gap-1 rounded-full px-2 py-1 font-medium disabled:opacity-60 [&_svg]:size-3.5">
              <RefreshCw aria-hidden="true" className={cn(brief.busy && 'animate-spin')} />
              Make it again
            </button>
          </>
        ) : (
          <span className="flex items-center gap-1">
            <Kbd>esc</Kbd> back to the review
          </span>
        )}
      </footer>
    </>
  )
}

/** Moves between the brief and the words as written, once there is a brief. */
function ViewSwitch({ review, view }: { review: string; view: Brief['view'] }) {
  return (
    <div role="group" aria-label="Which words to read" className="flex h-8 items-center rounded-full bg-surface-2 p-0.5">
      {(['brief', 'written'] as const).map((choice) => (
        <button
          key={choice}
          type="button"
          aria-pressed={view === choice}
          onClick={() => changeBrief(review, { view: choice })}
          className={cn(
            'h-7 rounded-full px-3 font-heading text-[13px] font-medium transition-[background-color,color] duration-[140ms] ease-out',
            view === choice ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {choice === 'brief' ? 'Brief' : 'As written'}
        </button>
      ))}
    </div>
  )
}

/** "Make it brief": asks hobkin for the brief, and says so while it is being made. */
function MakeBrief({ review, busy, command }: { review: string; busy: boolean; command: DescriptionCommand }) {
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void makeBrief(review, command)}
      className="pressable flex h-8 items-center gap-1.5 rounded-full bg-secondary px-3 font-heading text-[13px] font-semibold disabled:opacity-60 [&_svg]:size-3.5"
      title="Rewrite it the Presidential Brief way: what it does first, the steps to test and the boilerplate left out. Kept on this Mac only."
    >
      {busy ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : <Sparkles aria-hidden="true" />}
      {busy ? 'Making it brief…' : 'Make it brief'}
    </button>
  )
}

/**
 * The description's Markdown, drawn as GitHub draws it as far as the window can: headings, lists with their boxes,
 * tables, code, links that open in the browser, and pictures, which the host fetches, since the window loads nothing
 * from the web itself. A picture that cannot be fetched is a link to it.
 */
const DescriptionText = memo(function DescriptionText({ markdown, review, command }: { markdown: string; review: string; command: DescriptionCommand | null }): ReactElement {
  const components: Components = {
    a: ({ node: _node, ...props }) => createElement('a', { ...props, target: '_blank', rel: 'noopener noreferrer' }),
    img: ({ src, alt }) => (typeof src === 'string' ? <DescriptionImage src={src} alt={alt ?? ''} review={review} command={command} /> : null),
  }
  return <div className="rv-description">{ReactMarkdown({ remarkPlugins: [remarkGfm], components, urlTransform: defaultUrlTransform, children: markdown })}</div>
})

function DescriptionImage({ src, alt, review, command }: { src: string; alt: string; review: string; command: DescriptionCommand | null }) {
  const [data, setData] = useState<string | null>(() => drawnImages.get(src) ?? null)
  const [failed, setFailed] = useState<string | null>(null)
  useEffect(() => {
    if (data || !command) return
    let gone = false
    command('review.description-image', { id: review, url: src }).then(
      (fetched) => {
        drawnImages.set(src, fetched.data)
        if (!gone) setData(fetched.data)
      },
      (error: unknown) => {
        if (!gone) setFailed(error instanceof Error ? error.message : String(error))
      },
    )
    return () => {
      gone = true
    }
  }, [command, data, review, src])

  if (data) return <img src={data} alt={alt} className="rv-description-image" />
  if (failed || !command) {
    return (
      <a href={src} target="_blank" rel="noopener noreferrer" className="rv-description-missing" title={failed ?? 'Open the picture in the browser'}>
        {alt || 'A picture'} · open it
      </a>
    )
  }
  return <span className="rv-description-wait" aria-label={`Loading the picture ${alt}`}>{alt || 'A picture'}</span>
}
