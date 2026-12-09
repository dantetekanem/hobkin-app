import { useVirtualizer } from '@tanstack/react-virtual'
import { Check, ChevronDown, ChevronRight, Circle, ListTree, Search } from 'lucide-react'
import { animate, motion, useMotionValue, useMotionValueEvent, useTransform, type Transition } from 'motion/react'
import { useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { Kbd } from '@/components/ui/kbd.tsx'
import { OpenArrow } from '@/components/ui/open-arrow.tsx'
import { spring } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { useReduced, useRig, useSession, useSessionStore } from '../state/context.tsx'
import { drawnAs } from '../state/session.ts'
import { bindOutline, type MountedOutline } from './outline-drive.ts'
import { useAskedFocus } from './asked-focus.ts'
import { filterOutline, outlineItems, outlineOf, type OutlineItem, type OutlineRow, type OutlineSection } from './outline.ts'
import { OUTLINE, peekNext, peekReach, peekTimer, TUCKED, type PeekAt } from './peek.ts'

/**
 * The room the outline took beside the steps panel while it was open, before spec 086. It takes none now: it floats
 * over the graph, and `session.outline`, which said when to count this room, never does.
 */
export const OUTLINE_ROOM = OUTLINE.width + OUTLINE.gap * 2
/** The height of each line of the list: rows are drawn only while they are in view, at these heights. */
const LINE = { heading: 34, group: 32, row: 30 } as const
/** The card answers the pointer quickly, comes out on the spring the panel moves on, and goes back quicker than it came. */
const SLIDE: Record<PeekAt, Transition> = { tucked: spring.screenExit, hinted: spring.follow, out: spring.screen }

const count = (value: number) => value.toLocaleString('en-US')

/**
 * The outline (spec 053): a list of every unit and file of the review under Needs you, Worth a look and Safe, in rank
 * order, the safe ones in the groups the graph folds them into, each row with its lines and whether it is seen. It has
 * one list and no tabs: zones are how the graph draws the change, never a second way to list it. Typing filters it,
 * the arrows choose, and Enter moves the graph to the row, opening its group when the graph folded it. Its rows are
 * drawn only while they are in view, as the code is.
 *
 * It is a card tucked behind the steps panel (spec 086, `peek.ts`), the user, 2026-12-03: "this is not very useful to
 * show". Tucked, only its edge shows past the panel, at the outline's own height, and none of its words. The pointer on
 * the edge brings it out a little at once, and resting there, or a click, brings it out whole; the pointer off it a
 * moment tucks it again. L brings it out with the keyboard in its filter, and Escape or a row chosen tucks it. Out, it
 * floats over the graph: the camera's room never changes for it, so nothing moves when it comes or goes. It sits beside
 * whatever part of the panel is on screen, the strip of a hidden one too.
 *
 * Purpose of the motion: spatial consistency. It slides out from under the panel and back the same way. Under reduced
 * motion it is in place at once.
 */
export function Outline({ panelHeight }: { panelHeight: number }) {
  const store = useSessionStore()
  const rig = useRig()
  const reduced = useReduced()
  const asked = useSession((session) => session.outlineAsked)
  const [peek, send] = useReducer(peekNext, TUCKED)
  const card = useRef<HTMLElement>(null)
  const body = useRef<Pick<MountedOutline, 'read' | 'filter' | 'select'> | null>(null)

  // Each L brings it out. The asks made before it was drawn, as before the code view, are answered: it comes back tucked.
  const [askedBefore] = useState(asked)
  const answered = useRef(askedBefore)
  useEffect(() => {
    if (asked !== askedBefore) send('key')
  }, [asked, askedBefore])

  // The wait the card is in: the pointer resting on the hint, or off a card that is out.
  const wait = peekTimer(peek)
  useEffect(() => {
    if (wait == null) return
    const timer = setTimeout(() => send('timer'), wait)
    return () => clearTimeout(timer)
  }, [peek, wait])

  // How far the card stands past the panel's edge. Its words are drawn while it is out, and while it slides back in.
  const reach = useMotionValue(peekReach(TUCKED.at))
  useEffect(() => {
    if (reduced) {
      reach.jump(peekReach(peek.at))
      return
    }
    const playing = animate(reach, peekReach(peek.at), SLIDE[peek.at])
    return () => playing.stop()
  }, [peek.at, reach, reduced])
  const [beyondHint, setBeyondHint] = useState(false)
  useMotionValueEvent(reach, 'change', (value) => {
    const beyond = value > peekReach('hinted') + 0.5
    if (beyond !== beyondHint) setBeyondHint(beyond)
  })
  const place = useTransform(() => `translateX(${rig.side.get() + reach.get() - OUTLINE.width}px)`)
  const out = peek.at === 'out'

  // The keyboard goes back to the review when it was in the card, which is about to tuck.
  const back = () => {
    const element = card.current
    if (element?.contains(document.activeElement)) element.closest<HTMLElement>('[data-rv-root]')?.focus({ preventScroll: true })
  }
  const choose = (id: string) => {
    store.getState().reach(id)
    back()
    send('choose')
  }

  useLayoutEffect(() => {
    const element = card.current
    if (!element) return
    return bindOutline(store, {
      card: element,
      read: () => {
        if (!element.isConnected || element.getAttribute('aria-hidden') !== String(!out)) return
        return out ? body.current?.read() : { status: 'observed', open: false, query: null, rows: [], focused: false }
      },
      open: () => store.getState().toggleOutline(),
      close: () => { back(); send('escape') },
      filter: query => out && body.current?.filter(query) === true,
      select: id => out && body.current?.select(id) === true,
    })
  })

  return (
    <motion.aside
      ref={card}
      aria-label="Outline"
      aria-hidden={!out}
      data-rv-outline
      data-peek={peek.at}
      className={cn('rv-float rv-outline absolute top-3 left-0 z-[14] flex flex-col overflow-hidden rounded-[18px]', !out && 'cursor-pointer')}
      style={{ width: OUTLINE.width, bottom: OUTLINE.gap + panelHeight, transform: place }}
      onPointerEnter={() => send('enter')}
      onPointerLeave={() => send('leave')}
      onClick={() => {
        if (!out) send('click')
      }}
      onFocus={() => send('focus')}
      onBlur={(event) => {
        // The window losing the keyboard to another app leaves the card as it is.
        if (!event.currentTarget.contains(event.relatedTarget) && document.hasFocus()) send('blur')
      }}
      // Escape, in the filter or on a row, gives the keyboard back to the review and tucks the card. It goes no further:
      // the review would close what it is on.
      onKeyDownCapture={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        back()
        send('escape')
      }}
    >
      {out || beyondHint ? <OutlineBody binding={body} asked={asked} answered={answered} onChoose={choose} /> : null}
      {/* On the edge the pointer brought out, its name, turned as the panel's strip writes "Review" (the user, 2026-12-03:
          "hovering the outline should have it vertically (90deg) written outline"). */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-4 right-2 font-heading text-[12.5px] font-semibold tracking-[0.08em] text-muted-foreground uppercase transition-opacity duration-[160ms] ease-out [writing-mode:vertical-rl]"
        style={{ opacity: peek.at === 'hinted' && !beyondHint ? 1 : 0 }}
      >
        Outline
      </span>
    </motion.aside>
  )
}

function OutlineBody({ asked, answered, onChoose, binding }: {
  binding: {current: Pick<MountedOutline, 'read' | 'filter' | 'select'> | null}
  /** How many times L asked for the outline, and how many of those asks the filter took the keyboard for. */
  asked: number
  answered: { current: number }
  /** A row chosen: the graph goes to it, and the card tucks. */
  onChoose: (id: string) => void
}) {
  const store = useSessionStore()
  const review = useSession((session) => session.review)
  const view = useSession((session) => session.view)
  const seen = useSession((session) => session.seen)
  const focus = useSession((session) => session.focus)
  const [query, setQuery] = useState('')
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [active, setActive] = useState(0)
  const field = useRef<HTMLInputElement>(null)
  const scroller = useRef<HTMLDivElement>(null)

  const sections = useMemo(() => outlineOf(review, view), [review, view])
  const shown = useMemo(() => filterOutline(sections, query), [query, sections])
  const items = useMemo(() => outlineItems(shown, expanded, query.trim() !== ''), [expanded, query, shown])
  const choosable = useMemo(() => items.flatMap((item, index) => (item.kind === 'heading' ? [] : [index])), [items])
  const chosen = choosable[Math.min(active, choosable.length - 1)]
  const current = useMemo(() => new Set(focus), [focus])

  // Before it is measured, the list is taken to be a screen tall, so its first rows are there on the first paint.
  const virtual = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroller.current,
    estimateSize: (index) => LINE[items[index]!.kind],
    overscan: 8,
    initialRect: { width: OUTLINE.width, height: 720 },
  })
  useEffect(() => setActive(0), [query])
  useEffect(() => {
    if (chosen != null) virtual.scrollToIndex(chosen, { align: 'auto' })
  }, [chosen, virtual])
  // Brought out with L, the keyboard goes to the filter, so typing filters at once and no letter reaches the review's keys.
  useAskedFocus(asked, () => field.current, answered)

  const toggle = (id: string) =>
    setExpanded((before) => {
      const next = new Set(before)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const choose = (item: OutlineItem | undefined) => {
    if (!item || item.kind === 'heading') return
    if (item.kind === 'group') return toggle(item.group.id)
    onChoose(item.row.id)
  }

  useLayoutEffect(() => {
    const element = field.current
    if (!element) return
    // These are the exact rows of the committed list model, including its virtualized off-screen rows.
    // A command cannot select a row hidden by a collapsed group or excluded by the committed filter.
    const rows = items.flatMap(item => item.kind === 'row' ? [item.row.id] : [])
    const read = () => element.isConnected && element.value === query && store.getState().review === review && store.getState().view === view
      ? { status: 'observed' as const, open: true, query, rows, focused: element.ownerDocument.activeElement === element }
      : undefined
    const handle = {
      read,
      filter: (value: string) => { if (!read()) return false; setQuery(value); return true },
      select: (id: string) => {
        if (!read() || rows.filter(row => row === id).length !== 1) return false
        onChoose(id)
        return true
      },
    }
    binding.current = handle
    return () => { if (binding.current === handle) binding.current = null }
  })

  return (
    <>
      <header className="flex h-11 shrink-0 items-center gap-2 pr-3 pl-4">
        <ListTree className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <h2 className="min-w-0 flex-1 truncate font-heading text-[14px] font-semibold">Outline</h2>
        <Kbd>L</Kbd>
      </header>
      <label className="mx-2.5 mb-2 flex h-9 shrink-0 items-center gap-2 rounded-xl bg-secondary px-3">
        <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          ref={field}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Filter by name or path"
          aria-label="Filter the outline by name or path"
          spellCheck={false}
          autoComplete="off"
          onKeyDown={(event) => {
            // The words belong to the field: no key typed here walks the story. Escape is the card's.
            event.stopPropagation()
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              const delta = event.key === 'ArrowDown' ? 1 : -1
              setActive((at) => Math.max(0, Math.min(choosable.length - 1, at + delta)))
            } else if (event.key === 'Enter') {
              event.preventDefault()
              choose(chosen == null ? undefined : items[chosen])
            }
          }}
          className="min-w-0 flex-1 bg-transparent font-sans text-[13.5px] outline-none placeholder:text-muted-foreground"
        />
      </label>
      <div ref={scroller} className="rv-scroll min-h-0 flex-1 overflow-y-auto px-1.5 pb-2" role="list" aria-label="Every unit and file">
        {items.length === 0 ? <p className="px-3 py-3 text-[13px] text-muted-foreground">Nothing matches.</p> : null}
        <div style={{ height: virtual.getTotalSize(), position: 'relative' }}>
          {virtual.getVirtualItems().map((line) => {
            const item = items[line.index]!
            return (
              <div key={line.key} role="listitem" className="absolute inset-x-0 top-0" style={{ height: line.size, transform: `translateY(${line.start}px)` }}>
                {item.kind === 'heading' ? (
                  <Heading section={item.section} seen={seen} />
                ) : item.kind === 'group' ? (
                  <GroupLine
                    name={item.group.label}
                    rows={item.group.rows}
                    open={item.open}
                    seen={seen}
                    active={line.index === chosen}
                    onChoose={() => toggle(item.group.id)}
                  />
                ) : (
                  <RowLine
                    row={item.row}
                    nested={item.group != null}
                    seen={seen.has(item.row.id)}
                    current={current.has(drawnAs(view, item.row.id))}
                    active={line.index === chosen}
                    onChoose={() => onChoose(item.row.id)}
                  />
                )}
              </div>
            )
          })}
        </div>
      </div>
    </>
  )
}

/**
 * A heading with how much under it is seen: "Needs you · 2 of 7 seen", "Safe · 186 in 5 groups". A zone's says what it
 * holds: "Helpers · Posts · 1 needs you · 7 tests".
 */
function Heading({ section, seen }: { section: OutlineSection; seen: ReadonlySet<string> }) {
  if (section.note != null) {
    return (
      <h3 className="flex h-full min-w-0 items-end gap-2 px-2.5 pb-1.5" title={`${section.title}: ${section.note}`}>
        <span className="min-w-0 truncate font-heading text-[12.5px] font-semibold text-foreground">{section.title}</span>
        <span className="max-w-[55%] shrink-0 truncate font-heading text-[12px] font-medium text-muted-foreground tabular-nums">{section.note}</span>
      </h3>
    )
  }
  const rows = [...section.rows, ...section.groups.flatMap((group) => group.rows)]
  const done = rows.filter((row) => seen.has(row.id)).length
  const groups = section.groups.length
  const inGroups = section.id === 'safe' && groups > 0
  const said = inGroups ? `${count(rows.length)} in ${groups} ${groups === 1 ? 'group' : 'groups'}` : `${count(done)} of ${count(rows.length)} seen`
  return (
    <h3 className="flex h-full items-end gap-2 px-2.5 pb-1.5">
      <span className="font-heading text-[12px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">{section.title}</span>
      <span className="font-heading text-[12px] font-medium text-muted-foreground tabular-nums" data-rv-seen-count={section.id}>
        {said}
      </span>
    </h3>
  )
}

const LINE_CLASS = 'pressable flex h-full w-full min-w-0 items-center gap-2 rounded-lg px-2.5 text-left'

interface GroupLineProps {
  name: string
  rows: readonly OutlineRow[]
  open: boolean
  seen: ReadonlySet<string>
  /** The arrows chose it. */
  active: boolean
  onChoose: () => void
}

function GroupLine({ name, rows, open, seen, active, onChoose }: GroupLineProps) {
  const done = rows.filter((row) => seen.has(row.id)).length
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <button type="button" aria-expanded={open} onMouseDown={(event) => event.preventDefault()} onClick={onChoose} className={cn(LINE_CLASS, active && 'bg-secondary')}>
      <Chevron className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate font-heading text-[13px] font-semibold">{name}</span>
      <span className="shrink-0 font-heading text-[12px] text-muted-foreground tabular-nums">
        {done > 0 ? `${count(done)} of ` : ''}
        {count(rows.length)}
      </span>
    </button>
  )
}

interface RowLineProps {
  row: OutlineRow
  /** Listed inside an open group. */
  nested: boolean
  seen: boolean
  /** The graph's focus is on it now. */
  current: boolean
  /** The arrows chose it. */
  active: boolean
  onChoose: () => void
}

function RowLine({ row, nested, seen, current, active, onChoose }: RowLineProps) {
  return (
    <button
      type="button"
      title={row.path ? `${row.title}\n${row.path}` : row.title}
      data-current={current}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onChoose}
      className={cn(LINE_CLASS, nested && 'pl-7', active && 'bg-secondary', current && 'font-semibold')}
    >
      {seen ? <Check className="size-3.5 shrink-0 text-ok-fg" aria-label="Seen" /> : <Circle className="size-3 shrink-0 text-muted-foreground/60" aria-label="Not seen yet" />}
      <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]">{row.title}</span>
      <span className="shrink-0 font-mono text-[11.5px] tabular-nums">
        <span className="text-ok-fg">+{count(row.additions)}</span> <span className="text-bad-fg">−{count(row.deletions)}</span>
      </span>
      <OpenArrow className="size-3.5" />
    </button>
  )
}
