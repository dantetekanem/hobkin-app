import { motion, type Variants } from 'motion/react'
import { memo, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react'
import type { BoardWidget } from 'hobkin/src/cli/widget-shapes.mjs'
import type { WidgetsState } from '#shared/protocol/widgets.ts'
import { Rise } from '@/app/Reveal.tsx'
import { SCREEN_COLUMN, SCREEN_SCROLLER } from '@/app/screen-layout.ts'
import { stagger, staggerDelay, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { ASK_FOR_WIDGET, askAboutBoard, SPAN } from './board.ts'
import { dismiss } from './dismissals.ts'
import { Needs, Problems, Projects, Today, Week, Yolo } from './Sections.tsx'
import { Stack } from './Stack.tsx'
import { bandsOf } from './stacks.ts'
import { Stage, StatusChips } from './Stage.tsx'
import type { HomeModel } from './types.ts'
import { commitHome, controlKey, projectHome } from './window.ts'
import { AskButton, Clock, Command, Computer } from './Widgets.tsx'

/** Home's pieces land one after another once the screen has arrived, the stage first. */
const pieces: Variants = {
  enter: {},
  center: { transition: { staggerChildren: stagger, delayChildren: staggerDelay } },
}

const CELL = 'flex min-w-0 flex-none flex-col px-2'

// Each section draws again only when its own part of the model changes. The agents at work change up to five times a
// second, and only the stage shows them.
const StageSection = memo(Stage)
const ChipsSection = memo(StatusChips)
const TodaySection = memo(Today)
const NeedsSection = memo(Needs)
const YoloSection = memo(Yolo)
const ProblemsSection = memo(Problems)
const WeekSection = memo(Week)
const ProjectsSection = memo(Projects)
const ClockSection = memo(Clock)
const ComputerSection = memo(Computer)
const CommandSection = memo(Command)

/** One widget, drawn by its kind: one of hobkin's own sections from the model, or a widget of the user's. */
function WidgetView({ widget, model, board, unavailable }: { widget: BoardWidget; model: HomeModel; board: WidgetsState; unavailable: boolean }) {
  switch (widget.kind) {
    case 'stage':
      // The chips ride in the stage's piece, under it and never over it.
      return (
        <div className="flex flex-col gap-3">
          <StageSection model={model} unavailable={unavailable} onDismiss={dismiss} />
          <ChipsSection header={model.header} />
        </div>
      )
    case 'today': return <TodaySection upcoming={model.upcoming} unavailable={unavailable} />
    case 'needs': return <NeedsSection needs={model.needs} unavailable={unavailable} />
    case 'yolo': return <YoloSection yolo={model.yolo} />
    case 'problems': return <ProblemsSection problems={model.problems} unavailable={unavailable} />
    case 'week': return <WeekSection week={model.week} unavailable={unavailable} />
    case 'projects': return <ProjectsSection projects={model.projects} connections={model.connections} unavailable={unavailable} />
    case 'clock': return <ClockSection widget={widget} />
    case 'computer': return <ComputerSection widget={widget} />
    case 'command': return <CommandSection widget={widget} value={board.values[widget.id]} running={board.running.includes(widget.id)} />
  }
}

/**
 * A widget's place on the board. One that was there when Home arrived rides its entrance; one added later, by hobkin
 * while Home is open, fades in on its own, as a piece that waited for an entrance already over would stay hidden.
 */
function Piece({ arrived, size, className: width = SPAN[size], order, children }: { arrived: boolean; size: BoardWidget['size']; className?: string; order?: number; children: ReactNode }) {
  const className = cn(CELL, width)
  const style = size.endsWith('%') ? { width: size } : order === undefined ? undefined : { order }
  if (arrived) return <Rise className={className} style={style}>{children}</Rise>
  return <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1, transition: tween.enter }} className={className} style={style}>{children}</motion.div>
}

/**
 * Home, drawn from its model and its board: the widgets in the board's order, each at its size, hobkin's own sections
 * among them. hobkin changes the board on the user's word, so the end of Home says how to ask for a widget.
 */
export const HomeView = memo(function HomeView({ model, board }: { model: HomeModel; board: WidgetsState }) {
  // An available model always supplies seven days, including when there are no runs.
  const unavailable = model.week.days.length === 0
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => root.current ? commitHome(root.current, projectHome(model, board)) : undefined, [model, board])
  const arrived = useRef<ReadonlySet<string> | null>(null)
  arrived.current ??= new Set(board.widgets.map((widget) => widget.id))
  const bands = useMemo(() => bandsOf(board.widgets), [board.widgets])
  const view = (widget: BoardWidget) => <div data-ui-home-widget={widget.id} className="contents"><WidgetView widget={widget} model={model} board={board} unavailable={unavailable} /></div>
  return (
    <div ref={root} data-ui-home-board className={`${SCREEN_SCROLLER} pb-14`}>
      <motion.div variants={pieces} className={`${SCREEN_COLUMN} @container flex flex-col gap-5`}>
        {board.problem ? (
          <div role="status" data-ui-home-widget="board-problem" className="flex min-w-0 items-center justify-between gap-3 rounded-[14px] border border-warn/40 bg-warn/10 px-4 py-2.5">
            <p className="min-w-0 text-[13px] text-warn-fg">{board.problem}</p>
            <AskButton text={askAboutBoard(board.problem)} homeKey={controlKey("board-problem", "draft:unsent")} />
          </div>
        ) : null}
        <div className="-mx-2 flex flex-col gap-y-4">
          {bands.map((band, index) => band.kind === 'row' ? (
            <div key={index} className="flex flex-wrap gap-y-4">
              {band.widgets.map((widget) => <Piece key={widget.id} arrived={arrived.current!.has(widget.id)} size={widget.size}>{view(widget)}</Piece>)}
            </div>
          ) : (
            <Stack
              key={index}
              band={band}
              ready={!unavailable}
              parts={[model.upcoming, model.needs, model.yolo, model.problems, model.week, model.projects, board]}
              // A card that changed column was drawn anew, after the entrance, so it fades in on its own.
              piece={(widget, className, order, moved) => (
                <Piece key={widget.id} arrived={!moved && arrived.current!.has(widget.id)} size={widget.size} className={className} order={order}>{view(widget)}</Piece>
              )}
            />
          ))}
        </div>
        {unavailable ? null : (
          <footer data-ui-home-widget="ask-for-widget" className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-center text-[13px] text-muted-foreground">
            <span>Home is made of widgets. Ask hobkin for one: a clock, this Mac, the weather, or anything hobkin keeps.</span>
            <AskButton text={ASK_FOR_WIDGET} homeKey={controlKey("ask-for-widget", "draft:unsent")}>Ask for a widget</AskButton>
          </footer>
        )}
      </motion.div>
    </div>
  )
})
