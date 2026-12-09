import { useTipOccasion } from '@/features/discovery/local-occasions.ts'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { JobActivity } from '#shared/protocol/activity.ts'
import type { AutoresearchView } from '#shared/protocol/autoresearch.ts'
import type { HobkinSummary, HobkinTurn } from '#shared/protocol/hobkins.ts'
import { dashboardOf, type DashboardTable } from '#shared/autoresearch/dashboard.ts'
import { span, type Line } from '#shared/autoresearch/format.ts'
import type { SessionLog } from '#shared/autoresearch/log.ts'
import { Button } from '@/components/ui/button.tsx'
import { useWidth } from '@/features/routines/hooks.ts'
import { runCommand } from '@/lib/host/client.ts'
import { useHost, useHostEqual } from '@/lib/host/index.ts'
import type { HostState } from '@/lib/host/state.ts'
import { cn } from '@/lib/utils.ts'
import { StartExperiment } from './StartExperiment.tsx'
import { LineText } from './Spans.tsx'
import { useAutoresearchPanel } from './store.ts'
import { mountedAutoresearch, projectAutoresearch } from './operator-dashboard.ts'
import { useAutoresearch } from './use-autoresearch.ts'
import { experimentsDone, rowsFor, runningExperiment, runningLine, widgetFace, widgetLine, type RunningExperiment, type WidgetFace } from './widget.ts'

/** What the page reads of the turn in flight: the experiment running now and how many calls have finished. */
interface LiveTurn {
  running: RunningExperiment | null
  done: number
}

const NO_TURN: LiveTurn = { running: null, done: 0 }

function sameTurn(left: LiveTurn, right: LiveTurn): boolean {
  if (left.done !== right.done) return false
  const [was, now] = [left.running, right.running]
  return was?.command === now?.command && was?.elapsed === now?.elapsed && was?.at === now?.at
}

function liveTurnOf(state: HostState, liveRun: string | null): LiveTurn {
  const entries = liveRun ? (state.snapshot.jobActivity as JobActivity | undefined)?.[liveRun] : undefined
  return entries ? { running: runningExperiment(entries), done: experimentsDone(entries) } : NO_TURN
}

/** The widget for this hobkin: none on Claude Code or Antigravity, which run no Pi extension, and a running experiment only while it works. */
function faceOf(view: AutoresearchView | null, turn: LiveTurn, hobkin: HobkinSummary | undefined): WidgetFace {
  if (!hobkin || hobkin.engine.kind === 'claude' || hobkin.engine.kind === 'antigravity') return { kind: 'none' }
  return widgetFace(view, hobkin.state === 'working' ? turn.running : null, hobkin)
}

/**
 * pi-autoresearch's dashboard on a durable hobkin's page, just above its talk box, as pi-autoresearch keeps its widget above
 * Pi's editor (_specs/080-autoresearch). It reads the session in the hobkin's folder (`use-autoresearch.ts`): paused, it
 * says so with Resume, which sends `/autoresearch resume`; on, it shows the runs, baseline, progress and the last runs, or
 * that it waits for its first run; off, it shows nothing. All runs opens every run in place, as `/autoresearch dashboard`
 * opens the fullscreen view in Pi's terminal, and Escape or Fewer runs closes it.
 */
export function AutoresearchDashboard({ id, hobkin, connected, liveRun, turns }: { id: string; hobkin: HobkinSummary | undefined; connected: boolean; liveRun: string | null; turns: readonly HobkinTurn[] }) {
  const turn = useHostEqual((state) => liveTurnOf(state, liveRun), sameTurn)
  const { view, ready, error } = useAutoresearch(id, hobkin, connected, turn.done)
  const marker = useRef<HTMLSpanElement>(null)
  const [width, setWidth] = useState(0)
  const face = faceOf(view, turn, hobkin)
  const projects = useHost(state => (state.snapshot.work as { projects?: unknown[] } | undefined)?.projects)
  const opened = useAutoresearchPanel((state) => state.opened === id)
  const setShowing = useAutoresearchPanel((state) => state.setShowing)
  // `/autoresearch dashboard` typed on the page opens the table while one shows (HobkinScreen's talk box).
  const log = face.kind === 'dashboard' || face.kind === 'paused' ? face.log : null
  const showsTable = log !== null
  useTipOccasion('compare-runs', connected && log !== null && log.runs.length >= 2 && id)
  useEffect(() => {
    setShowing(id, showsTable)
    return () => setShowing(id, false)
  }, [id, showsTable, setShowing])

  useLayoutEffect(() => {
    const node = marker.current
    const receipt = ready && hobkin ? projectAutoresearch(hobkin, view, error, opened, width, hobkin.state === 'working' ? turn.running : null) : undefined
    if (!node || !receipt) return
    mountedAutoresearch.set(node, receipt)
    return () => { mountedAutoresearch.delete(node) }
  }, [ready, hobkin, view, error, opened, width, turn.running])

  if (view?.homeDiscussion) return connected && hobkin ? <StartExperiment hobkin={hobkin} turns={turns} projects={projects} /> : null
  if (face.kind === 'none') return <span hidden ref={marker} data-autoresearch-source={id} />
  return (
    <section
      aria-label="Autoresearch"
      className="mx-[var(--page-gutter,10%)] mb-2 shrink-0 rounded-2xl border border-border bg-surface px-4 py-2.5 font-mono text-[12px] leading-[1.6]"
    >
      <span hidden ref={marker} data-autoresearch-source={id} />
      {face.kind === 'paused' && <Paused id={id} />}
      {(face.kind === 'awaiting' || face.kind === 'starting') && <LineText line={widgetLine(face)} className="block truncate" />}
      {log && <Dashboard id={id} log={log} running={face.kind === 'dashboard' ? face.running : null} opened={opened} onWidth={setWidth} />}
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
      <Button type="button" size="xs" variant="outline" data-autoresearch-resume className="font-sans" disabled={busy} onClick={() => void resume()}>
        Resume
      </Button>
      {problem ? <span className="basis-full font-sans text-bad-fg">{problem}</span> : null}
    </div>
  )
}

function Dashboard({ id, log, running, opened, onWidth }: { id: string; log: SessionLog; running: RunningExperiment | null; opened: boolean; onWidth: (width: number) => void }) {
  const frame = useRef<HTMLDivElement>(null)
  const width = useWidth(frame)
  useLayoutEffect(() => onWidth(width), [onWidth, width])
  // Until it is measured, the widget shows its six runs.
  const rows = rowsFor(width || Infinity, opened)
  const dashboard = useMemo(() => dashboardOf(log, { rows }), [log, rows])
  const open = useAutoresearchPanel((state) => state.open)
  const close = useAutoresearchPanel((state) => state.close)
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
          aria-expanded={opened}
          data-autoresearch-toggle
          onClick={() => (opened ? close() : open(id))}
          data-tip-use="compare-runs"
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
        {running ? <LineText line={runningLine(log.earlier + log.runs.length + 1, running)} className="block" /> : null}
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
