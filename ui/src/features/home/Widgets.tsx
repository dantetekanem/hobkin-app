import { useEffect, useState, type ReactNode } from 'react'
import { ArrowUpRight, Cpu, MessageSquarePlus, RotateCw } from 'lucide-react'
import type { ClockWidget, CommandWidget, ComputerWidget, WidgetBody, WidgetTone } from 'hobkin/src/cli/widget-shapes.mjs'
import type { SystemMetrics } from '#shared/protocol/system.ts'
import type { WidgetValue } from '#shared/protocol/widgets.ts'
import { focusInput } from '@/app/focus.ts'
import { useChat } from '@/features/chat/chat-store.ts'
import { useNow } from '@/features/chat/use-now.ts'
import { useStill } from '@/features/reports/still.ts'
import { subscribeClock } from '@/lib/clock.ts'
import { hostStore, runCommand, useHasHost, useHost } from '@/lib/host/index.ts'
import { cn } from '@/lib/utils.ts'
import { timeOf, waited } from '../reports/time.ts'
import { askAboutWidget, clockFace, computerRows, everyWords, uptimeWords, type MeterRow } from './board.ts'
import { controlKey } from './window.ts'
import { openTarget } from './navigate.ts'
import { WeatherScene } from './WeatherScene.tsx'
import { DOT, Empty, Section, TEXT, ToneDot } from './parts.tsx'

/** How often this Mac is read while its widget is on screen. */
const COMPUTER_MS = 5000
const ASIDE = 'truncate text-[13px] text-muted-foreground'

/**
 * Puts words in the composer for the user to read, change and send, after anything they had already written, and
 * goes there. Nothing is sent.
 */
export function askHobkin(text: string): void {
  const { draft, change } = useChat.getState()
  const written = draft.text.trim() ? `${draft.text.trimEnd()}\n\n${text}` : text
  change({ type: 'typed', text: written })
  focusInput()
}

/** The button that brings a widget's trouble, or the user's own wish, to Hobkin in the composer. */
export function AskButton({ text, homeKey, children = 'Ask Hobkin' }: { text: string; homeKey?:string; children?: ReactNode }) {
  return (
    <button
      type="button"
      data-ui-home-control={homeKey} data-ui-home-draft={homeKey ? text : undefined} onClick={() => askHobkin(text)}
      className="flex shrink-0 items-center gap-1.5 rounded-md text-[13px] font-medium text-muted-foreground hover:text-foreground [&_svg]:size-3.5"
    >
      <MessageSquarePlus aria-hidden="true" />
      {children}
    </button>
  )
}

/** A clock: the time in its zone, ticking, with its date and how far it is from this Mac's time. */
export function Clock({ widget }: { widget: ClockWidget }) {
  const now = useNow(true, 1000)
  const face = clockFace(now, widget)
  const second = new Date(now).getSeconds()
  const digits = (value: number) => String(value).padStart(2, '0')
  const aside = face.offset ? <span className={ASIDE}>{face.offset}</span> : (
    <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 shrink-0 text-muted-foreground" fill="none">
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeDasharray="1 4.236" />
      <path className="home-second-hand" d="M12 5v8" stroke="var(--hb-sun-fg)" strokeWidth="2" strokeLinecap="round" style={{ transform: `rotate(${second * 6}deg)` }} />
      <circle cx="12" cy="12" r="1.5" fill="currentColor" />
    </svg>
  )
  return (
    <Section title={face.place} aside={aside} className={cn('grid grid-rows-[1fr_auto_1fr] [&>header]:self-start', widget.size === 'sixth' && 'home-pocket-clock px-4')}>
      <div className="contents" data-ui-home-reading={JSON.stringify([`${face.time}:${digits(second)} ${face.period}`.trim(), face.date, face.offset ?? "Local time", widget.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone])} data-ui-home-as-of={now}>
        <p className="relative flex items-center justify-self-center font-heading tabular-nums">
          <span className={cn('font-bold leading-none tracking-tight', widget.size === 'sixth' ? 'text-[32px]' : 'text-[44px]')}>{face.time}</span>
          <span className="absolute left-full ml-1.5 flex flex-col items-start gap-0.5 font-mono text-[10px] leading-none">
            <span className="home-seconds" role="timer" aria-live="off" aria-label={`${second} seconds`}>
              <span key={second} aria-hidden="true" className="home-seconds-reel">
                <span>{digits((second + 59) % 60)}</span><span>{digits(second)}</span>
              </span>
            </span>
            {face.period && <span className="text-muted-foreground">{face.period}</span>}
          </span>
        </p>
        <p className="self-end text-center text-[13px] text-muted-foreground">{face.date}</p>
      </div>
    </Section>
  )
}

/** One bar of a whole, with its label and note above it. */
function Meter({ row }: { row: MeterRow }) {
  const share = Math.max(0, Math.min(1, row.value / row.max))
  return (
    <li className="flex min-w-0 flex-col gap-1.5">
      <span className="flex min-w-0 items-baseline justify-between gap-3 text-[13px]">
        <span className="min-w-0 truncate font-medium">{row.label}</span>
        {row.note ? <span className={cn('shrink-0 text-muted-foreground tabular-nums', row.tone && TEXT[row.tone])}>{row.note}</span> : null}
      </span>
      <span
        role="meter"
        aria-label={row.label}
        aria-valuemin={0}
        aria-valuemax={row.max}
        aria-valuenow={row.value}
        aria-valuetext={row.note}
        className="h-1.5 overflow-hidden rounded-full bg-tone-1"
      >
        <span style={{ width: `${share * 100}%` }} className={cn('block h-full rounded-full transition-[width] duration-500', row.tone ? DOT[row.tone] : 'bg-border-strong')} />
      </span>
    </li>
  )
}

function Meters({ rows }: { rows: readonly MeterRow[] }) {
  return <ul className="flex flex-col gap-3">{rows.map((row) => <Meter key={row.label} row={row} />)}</ul>
}

type Gauges = Extract<WidgetBody, { view: 'gauges' }>
type GaugeRow = Gauges['rows'][number]
type Gauge = NonNullable<Extract<GaugeRow, { cells: unknown }>['cells'][number]>

const percentOf = (value: number, max: number) => `${Math.max(0, Math.min(1, value / max)) * 100}%`

/** The words of a gauge in one breath: "5% left, resets in 40m". */
const gaugeWords = (gauge: Gauge, column: Gauges['columns'][number]) =>
  [[gauge.text ?? String(gauge.value), column.text], [gauge.note && column.note, gauge.note]]
    .map((words) => words.filter(Boolean).join(' ')).filter(Boolean).join(', ')

/** A gauge's bar for each tone, and the number beside it. A number that is fine stays plain, so a low one stands out. */
const GAUGE: Record<WidgetTone, string> = { ...DOT, ok: 'bg-gauge-ok', warn: 'bg-gauge-warn', bad: 'bg-gauge-bad' }
const GAUGE_TEXT: Record<WidgetTone, string> = { ...TEXT, ok: '', bad: 'text-gauge-bad' }
/** A status row carries words instead of bars, so `quiet` stays muted rather than bright like a value. */
const GAUGE_STATUS_TEXT: Record<WidgetTone, string> = { ...GAUGE_TEXT, quiet: 'text-muted-foreground' }

/** One bar, filled from the left by its value. */
function GaugeBar({ gauge, label, words }: { gauge: Gauge; label: string; words: string }) {
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={gauge.max}
      aria-valuenow={gauge.value}
      aria-valuetext={words}
      className="h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-foreground/15"
    >
      <span style={{ width: percentOf(gauge.value, gauge.max) }} className={cn('block h-full rounded-full transition-[width] duration-500', GAUGE[gauge.tone ?? 'quiet'])} />
    </span>
  )
}

/** One line a row, with a bar for each column. The columns share the width evenly, and words line up under their heads. */
function GaugeTable({ columns, rows }: Pick<Gauges, 'columns' | 'rows'>) {
  const cells = rows.flatMap((row) => ('cells' in row ? row.cells : []))
  const longest = (key: 'text' | 'note') => Math.max(0, ...columns.map((column) => column[key]?.length ?? 0), ...cells.map((cell) => cell?.[key]?.length ?? 0))
  const texts = longest('text')
  const notes = longest('note')
  const text = (words: ReactNode, className?: string) => (texts ? <span style={{ width: `${texts}ch` }} className={cn('shrink-0 text-right', className)}>{words}</span> : null)
  // What comes after the number gives way first when the widget is narrow. It stays in the bar's title.
  const note = (words: ReactNode) => (notes ? <span style={{ width: `${notes}ch` }} className="hidden shrink-0 truncate text-muted-foreground @lg:block">{words}</span> : null)
  const line = 'col-span-full grid grid-cols-subgrid items-center'
  const half = 'flex min-w-0 items-center gap-2.5 tabular-nums'
  return (
    <div className="@container">
      <ul style={{ gridTemplateColumns: `max-content repeat(${columns.length}, minmax(0, 1fr))` }} className="grid gap-x-5 gap-y-3 text-[13px] @lg:gap-x-7">
        <li aria-hidden="true" className={cn(line, 'text-muted-foreground')}>
          <span />
          {columns.map((column) => (
            <span key={column.label} className={cn(half, 'items-baseline')}>
              <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">{column.label}</span>
              {text(<span className="text-xs">{column.text}</span>)}
              {note(<span className="text-xs">{column.note}</span>)}
            </span>
          ))}
        </li>
        {rows.map((row, at) => {
          const stale = 'stale' in row ? row.stale : undefined
          return (
            <li key={`${row.label}:${at}`} className={line}>
              <span className={cn('max-w-32 truncate font-medium', 'status' in row && (row.tone ?? 'quiet') === 'quiet' && 'text-muted-foreground')}>
                {row.label}
                {stale ? <span title={`Stale reading (${stale})`} className="block truncate text-[11px] font-normal text-muted-foreground">{stale}</span> : null}
              </span>
              {'status' in row ? (
                <span
                  style={{ gridColumn: '2 / -1' }}
                  title={row.status}
                  className={cn('min-w-0 truncate', GAUGE_STATUS_TEXT[row.tone ?? 'quiet'])}
                >
                  {row.status}
                </span>
              ) : row.cells.map((cell, index) => {
                const column = columns[index]!
                if (!cell) return <span key={column.label} title={`${column.label}: none reported`} className={cn(half, 'text-muted-foreground')}>–</span>
                const words = stale ? `${gaugeWords(cell, column)} (${stale})` : gaugeWords(cell, column)
                return (
                  <span key={column.label} title={`${column.label}: ${words}`} className={cn(half, stale && 'opacity-70')}>
                    <GaugeBar gauge={cell} label={`${row.label}, ${column.label}`} words={words} />
                    {text(cell.text, cn('font-medium', cell.tone && GAUGE_TEXT[cell.tone]))}
                    {note(cell.note)}
                  </span>
                )
              })}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

/** The last reading of this Mac, so Home shows it at once when it opens again, while it reads again. */
let lastReading: { metrics: SystemMetrics; asOf:number } | null = null

/** This Mac's figures from the host, read now and every five seconds while the widget is on screen and connected. */
function useMetrics(): { metrics: SystemMetrics | null; asOf:number|null; unreadable: boolean } {
  const hasHost = useHasHost()
  const connected = useHost((state) => state.link === 'open')
  const [reading, setReading] = useState(lastReading)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    if (!hasHost || !connected) return
    let live = true
    let pending = false
    const read = () => {
      if (!live || pending || hostStore.getState().link !== 'open') return
      pending = true
      void runCommand('system.metrics')
        .then(
          (next) => {
            lastReading = {metrics:next,asOf:Date.now()}
            if (!live) return
            setReading(lastReading)
            setFailed(false)
          },
          () => {
            if (live) setFailed(true)
          },
        )
        .finally(() => { pending = false })
    }
    read()
    const stop = subscribeClock(COMPUTER_MS, read)
    return () => {
      live = false
      stop()
    }
  }, [hasHost, connected])
  return { metrics:reading?.metrics ?? null, asOf:reading?.asOf ?? null, unreadable: failed || !hasHost || !connected }
}

/** This Mac: CPU, memory, disk and battery. */
export function Computer({ widget }: { widget: ComputerWidget }) {
  const { metrics, asOf, unreadable } = useMetrics()
  const rows = metrics ? computerRows(metrics) : []
  const aside = metrics ? <span className={ASIDE}>{uptimeWords(metrics.uptimeSeconds)}</span> : null
  return (
    <Section title={widget.title ?? 'This Mac'} aside={aside}>
      {rows.length ? <div className="contents" data-ui-home-as-of={asOf ?? undefined} data-ui-home-reading={JSON.stringify([...rows.map(row => `${row.label}: ${row.note ?? ''}`), ...(metrics ? [`Uptime: ${metrics.uptimeSeconds} seconds`] : []), ...(unreadable ? ['Last reading; current metrics unavailable'] : [])])}><Meters rows={rows} /></div> : <Empty icon={<Cpu />}>{unreadable ? "This Mac can't be read right now." : 'Reading this Mac.'}</Empty>}
    </Section>
  )
}

/** The tallest bar, in pixels. */
const BAR = 88

function Bars({ rows }: { rows: Extract<WidgetBody, { view: 'bars' }>['rows'] }) {
  const most = Math.max(1, ...rows.map((row) => row.value))
  return (
    <ul className="flex h-[120px] items-end gap-1.5">
      {rows.map((row, at) => (
        <li
          key={`${row.label}:${at}`}
          title={row.note ?? `${row.label}: ${row.value}`}
          className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1.5"
        >
          <span
            aria-label={`${row.label}: ${row.note ?? row.value}`}
            style={{ height: Math.max(4, (row.value / most) * BAR) }}
            className="w-full max-w-[34px] rounded-t-lg rounded-b-sm bg-border-strong"
          />
          <span aria-hidden="true" className="max-w-full truncate font-mono text-[11px] text-muted-foreground">{row.label}</span>
        </li>
      ))}
    </ul>
  )
}

type ListRow = Extract<WidgetBody, { view: 'list' }>['rows'][number]

const LIST_ROW = '-mx-2 flex w-[calc(100%+1rem)] min-w-0 items-center gap-2.5 rounded-xl px-2 py-1.5 text-left'

/** A list row's words; a row with a web page opens it in the browser. */
function ListItem({ row, id }: { row: ListRow; id?:string }) {
  const meta = [row.detail, row.aside].filter(Boolean).join(' · ')
  const words = (
    <>
      {row.tone ? <ToneDot tone={row.tone} className="mt-[7px] self-start" /> : null}
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 break-words text-sm font-medium">{row.title}</span>
        {meta ? <span className="mt-0.5 block truncate text-xs text-muted-foreground">{meta}</span> : null}
      </span>
    </>
  )
  if (!row.url) return <div className={LIST_ROW}>{words}</div>
  const url = row.url
  return (
    <button type="button" data-ui-home-control={id ? controlKey(id,"external:human") : undefined} data-ui-home-external={id ? url : undefined} onClick={() => openTarget({ to: 'url', url })} className={cn(LIST_ROW, 'group transition-colors hover:bg-surface-2')}>
      {words}
      <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground" />
    </button>
  )
}

const toneText = (tone?: WidgetTone) => (tone ? TEXT[tone] : '')

const NOTHING = <p className="text-sm text-muted-foreground">Nothing here right now.</p>

/** The view a command's output asked for. One with rows and none to show says so. */
function View({ body, widgetId }: { body: WidgetBody; widgetId?:string }) {
  if ('rows' in body && !body.rows.length) return NOTHING
  switch (body.view) {
    case 'stat':
      return (
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <p className={cn('min-w-0 truncate font-heading text-[40px] leading-none font-light tabular-nums', toneText(body.tone))}>{body.value}</p>
            {body.label ? <p className="max-w-full truncate rounded-full bg-tone-1 px-2 py-0.5 text-xs font-medium">{body.label}</p> : null}
            {body.note === 'Open-Meteo' && body.label && <WeatherScene condition={body.label} />}
          </div>
          {body.detail ? <p className="line-clamp-2 text-[13px] text-muted-foreground">{body.detail}</p> : null}
        </div>
      )
    case 'text':
      return <p className="line-clamp-[12] break-words whitespace-pre-line text-sm leading-relaxed text-muted-foreground">{body.text}</p>
    case 'facts':
      return (
        <dl className="flex flex-col gap-1.5">
          {body.rows.map((row, at) => (
            <div key={`${row.label}:${at}`} className="flex min-w-0 items-baseline justify-between gap-3 text-sm">
              <dt className="min-w-0 truncate text-muted-foreground">{row.label}</dt>
              <dd className={cn('shrink-0 font-medium tabular-nums', toneText(row.tone))}>{row.value}</dd>
            </div>
          ))}
        </dl>
      )
    case 'list':
      return (
        <ul className="flex flex-col gap-0.5">
          {body.rows.map((row, at) => <li key={`${row.title}:${at}`}><ListItem row={row} id={widgetId ? `${widgetId}:${at}` : undefined} /></li>)}
        </ul>
      )
    case 'meters':
      return <Meters rows={body.rows} />
    case 'gauges':
      return <GaugeTable columns={body.columns} rows={body.rows} />
    case 'bars':
      return <Bars rows={body.rows} />
  }
}

/** What a command printed: its view, how many rows it left out, and its note. */
export function Body({ body, widgetId }: { body: WidgetBody; widgetId?:string }) {
  const more = 'more' in body && body.more ? body.more : 0
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <View body={body} widgetId={widgetId} />
      {more ? <p className="text-xs font-medium text-muted-foreground">+{more} more</p> : null}
      {body.note ? <p className={cn('text-xs text-muted-foreground', body.view === 'gauges' ? 'line-clamp-2' : 'truncate')}>{body.note}</p> : null}
    </div>
  )
}

/** The widget's Refresh: it runs the command now, and turns while it runs. */
function Refresh({ id, title, running }: { id: string; title: string; running: boolean }) {
  const still = useStill()
  const [asked, setAsked] = useState(false)
  const turning = running || asked
  const refresh = () => {
    setAsked(true)
    // A run that fails says so in the widget, from its result; the press only waits for it.
    void runCommand('widgets.refresh', { id })
      .catch(() => {})
      .finally(() => setAsked(false))
  }
  return (
    <button
      type="button"
      data-tip-use="refresh-widget"
      aria-label={`Refresh ${title}`}
      title="Refresh"
      disabled={turning}
      onClick={refresh}
      className="-my-1 grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground disabled:opacity-60 [&_svg]:size-3.5"
    >
      <RotateCw aria-hidden="true" className={cn(turning && !still && 'animate-spin')} />
    </button>
  )
}

/** "updated 3 minutes ago", "partial · 3 minutes ago", "stale · 3 minutes ago", "updating", or "not run yet". */
function updatedWords(value: WidgetValue | undefined, running: boolean, now: number): string {
  if (running) return 'updating'
  const made = timeOf(value?.bodyAt)
  if (made === null) return 'not run yet'
  const ago = `${waited(made, now)} ago`
  const freshness = value?.body?.freshness
  if (freshness === 'partial') return `partial · ${ago}`
  if (freshness === 'stale') return `stale · ${ago}`
  if (freshness === 'unavailable') return `unavailable · ${ago}`
  return `updated ${ago}`
}

/** A command widget: what it last printed, when, its Refresh, and why it failed with a way to ask Hobkin. */
export function Command({ widget, value, running }: { widget: CommandWidget; value: WidgetValue | undefined; running: boolean }) {
  const now = useNow(true, 30_000)
  const aside = (
    <span className="flex min-w-0 items-center gap-1.5">
      <span title={`Runs ${everyWords(widget.every)}: ${widget.run}`} className={cn('min-w-0', ASIDE)}>{updatedWords(value, running, now)}</span>
      <Refresh id={widget.id} title={widget.title} running={running} />
    </span>
  )
  const nothingYet = !value?.body && !value?.error
  return (
    <Section title={widget.title} aside={aside}>
      {value?.body ? <Body body={value.body} widgetId={widget.id} /> : null}
      {nothingYet ? <Empty icon={<RotateCw />}>{running ? 'Running it for the first time.' : 'It runs in a moment.'}</Empty> : null}
      {value?.error ? (
        <div className="mt-auto flex min-w-0 items-start justify-between gap-3 rounded-xl bg-bad/10 px-3 py-2">
          <p role="status" className="line-clamp-3 min-w-0 break-words text-[13px] text-bad-fg">{value.body ? `The last run failed: ${value.error}` : value.error}</p>
          <AskButton text={askAboutWidget(widget.title, widget.id, value.error)} homeKey={controlKey(`${widget.id}:repair`, "draft:unsent")} />
        </div>
      ) : null}
    </Section>
  )
}
