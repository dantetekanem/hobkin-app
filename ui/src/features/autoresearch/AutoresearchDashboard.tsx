import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { ActivityEntry, JobActivity } from '#shared/protocol/activity.ts'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import { dashboardOf, type DashboardTable } from '#shared/autoresearch/dashboard.ts'
import { span, type Line } from '#shared/autoresearch/format.ts'
import type { SessionLog } from '#shared/autoresearch/log.ts'
import { Button } from '@/components/ui/button.tsx'
import { useWidth } from '@/features/routines/hooks.ts'
import { runCommand } from '@/lib/host/client.ts'
import { useHostEqual } from '@/lib/host/index.ts'
import { cn } from '@/lib/utils.ts'
import { LineText } from './Spans.tsx'
import { useAutoresearchPanel } from './store.ts'
import { useAutoresearch } from './use-autoresearch.ts'
import { experimentsDone, rowsFor, runningExperiment, widgetFace, widgetLine, type RunningExperiment } from './widget.ts'

/** What the page reads of the turn in flight: the experiment running now and how many calls have finished. */
interface LiveTurn {
  running: RunningExperiment | null
  done: number
}

const NO_TURN: LiveTurn = { running: null, done: 0 }
const sameTurn = (left: LiveTurn, right: LiveTurn) =>
  left.done === right.done && left.running?.command === right.running?.command && left.running?.elapsed === right.running?.elapsed && left.running?.at === right.running?.at

function liveTurn(entries: readonly ActivityEntry[] | undefined): LiveTurn {
  return entries ? { running: runningExperiment(entries), done: experimentsDone(entries) } : NO_TURN
}

/**
 * pi-autoresearch's dashboard on a durable hobkin's page, just above its talk box, as pi-autoresearch keeps its widget above
 * Pi's editor (_specs/080-autoresearch). It reads the session in the hobkin's folder (`use-autoresearch.ts`): paused, it
 * says so with Resume, which sends `/autoresearch resume`; on, it shows the runs, baseline, progress and the last runs, or
 * that it waits for its first run; off, it shows nothing. All runs opens every run in place, as `/autoresearch dashboard`
 * opens the fullscreen view in Pi's terminal, and Escape or Fewer runs closes it.
 */
export function AutoresearchDashboard({ id, hobkin, connected, liveRun }: { id: string; hobkin: HobkinSummary | undefined; connected: boolean; liveRun: string | null }) {
  const turn = useHostEqual((state) => liveTurn(liveRun ? (state.snapshot.jobActivity as JobActivity | undefined)?.[liveRun] : undefined), sameTurn)
  const view = useAutoresearch(id, hobkin, connected, turn.done)
  const face = hobkin && hobkin.engine.kind !== 'claude' ? widgetFace(view, hobkin.state === 'working' ? turn.running : null, hobkin) : ({ kind: 'none' } as const)
  const opened = useAutoresearchPanel((state) => state.opened === id)
  const setShowing = useAutoresearchPanel((state) => state.setShowing)
  const showsTable = face.kind === 'dashboard'
  useEffect(() => {
    setShowing(id, showsTable)
    return () => setShowing(id, false)
  }, [id, showsTable, setShowing])

  if (face.kind === 'none') return null
  return (
    <section
      aria-label="Autoresearch"
      className="mx-[var(--page-gutter,10%)] mb-2 shrink-0 rounded-2xl border border-border bg-surface px-4 py-2.5 font-mono text-[12px] leading-[1.6]"
    >
      {face.kind === 'dashboard' && view?.log ? (
        <Dashboard id={id} log={view.log} running={face.running} opened={opened} />
      ) : face.kind === 'paused' ? (
        <Paused id={id} />
      ) : face.kind === 'dashboard' ? null : (
        <LineText line={widgetLine(face)} className="block truncate" />
      )}
      {view?.problem ? <p className="mt-1 text-bad-fg">{view.problem}</p> : null}
    </section>
  )
}

function Paused({ id }: { id: string }) {
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const resume = async () => {
    setBusy(true)
    setProblem(null)
    try {
      await runCommand('hobkin.say', { id, text: '/autoresearch resume' })
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
    setBusy(false)
  }
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <LineText line={widgetLine({ kind: 'paused' })} className="min-w-0 truncate" />
      <Button type="button" size="xs" variant="outline" className="font-sans" disabled={busy} onClick={() => void resume()}>
        Resume
      </Button>
      {problem ? <span className="basis-full font-sans text-bad-fg">{problem}</span> : null}
    </div>
  )
}

function Dashboard({ id, log, running, opened }: { id: string; log: SessionLog; running: RunningExperiment | null; opened: boolean }) {
  const frame = useRef<HTMLDivElement | null>(null)
  const width = useWidth(frame)
  const rows = rowsFor(width || Infinity, opened)
  const dashboard = useMemo(() => dashboardOf(log, { rows }), [log, rows])
  const { open, close } = useAutoresearchPanel.getState()
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || !opened) return
    event.stopPropagation()
    close()
  }

  return (
    <div ref={frame} onKeyDown={onKeyDown} className="flex min-w-0 flex-col">
      <header className="flex min-w-0 items-center gap-2">
        <span aria-hidden="true" className="text-border-strong">
          ───
        </span>
        <LineText line={[span('accent', dashboard.title)]} className="min-w-0 truncate" />
        <span aria-hidden="true" className="h-px min-w-4 flex-1 bg-border-strong/70" />
        <button
          type="button"
          title="/autoresearch dashboard"
          onClick={() => (opened ? close() : open(id))}
          className="shrink-0 rounded-full px-2 font-sans text-[11.5px] text-muted-foreground transition-colors duration-[160ms] ease-[ease] hover:bg-tone-1 hover:text-foreground"
        >
          {opened ? 'Fewer runs' : 'All runs'}
        </button>
      </header>
      {dashboard.summary.map((line, index) => (
        <LineText key={index} line={line} className="block min-w-0 break-words whitespace-pre-wrap" />
      ))}
      <div className={cn('mt-2 min-w-0', opened && 'max-h-[55vh] overflow-y-auto')}>
        <Table table={dashboard.table} />
        {running ? (
          <LineText
            line={[span('dim', `${log.earlier + log.runs.length + 1}  `), span('warning', `⏳ running…${running.elapsed ? ` ${running.elapsed}` : ''}`)]}
            className="block"
          />
        ) : null}
      </div>
    </div>
  )
}

/** The table of runs, its columns as pi-autoresearch's, laid out in a grid instead of padded with spaces. */
function Table({ table }: { table: DashboardTable }) {
  const last = table.columns.length - 1
  const earlier: Line = [span('dim', `… ${table.earlier} earlier run${table.earlier === 1 ? '' : 's'}`)]
  return (
    <div className="grid min-w-0 gap-x-3 overflow-x-auto" style={{ gridTemplateColumns: `repeat(${last}, max-content) minmax(12ch, 1fr)` }}>
      {table.columns.map((label, column) => (
        <LineText key={column} line={label} className="whitespace-nowrap" />
      ))}
      <span aria-hidden="true" className="col-span-full my-0.5 h-px bg-border-strong/60" />
      {table.earlier ? <LineText line={earlier} className="col-span-full" /> : null}
      {table.rows.map((row, index) =>
        row.map((cell, column) => (
          <LineText
            key={`${index}:${column}`}
            line={cell}
            className={column === last ? 'min-w-0 truncate' : 'whitespace-nowrap'}
          />
        )),
      )}
    </div>
  )
}
