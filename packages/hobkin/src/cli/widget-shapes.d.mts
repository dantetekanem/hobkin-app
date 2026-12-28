// The shapes in widget-shapes.mjs, for the host and the window (078-home-widgets).

export type OwnKind = 'stage' | 'today' | 'needs' | 'yolo' | 'problems' | 'week' | 'projects'
export type WidgetKind = OwnKind | 'clock' | 'computer' | 'command'
export type WidgetSize = 'full' | 'half' | 'third' | 'sixth' | `${number}%`
export type WidgetTone = 'ok' | 'warn' | 'bad' | 'info' | 'accent' | 'quiet'
export type WidgetFreshness = 'partial' | 'stale' | 'unavailable'
export type WidgetView = 'stat' | 'facts' | 'list' | 'meters' | 'gauges' | 'bars' | 'text'

/** One of Hobkin's own sections, placed on the board. Its id is its kind. */
export interface OwnWidget { id: OwnKind; kind: OwnKind; size: WidgetSize }
/** The time and date, here or in `zone`. */
export interface ClockWidget { id: string; kind: 'clock'; size: WidgetSize; title?: string; zone?: string }
/** This Mac's CPU, memory, disk and battery. */
export interface ComputerWidget { id: string; kind: 'computer'; size: WidgetSize; title?: string }
/** What `run` prints, run every `every` in Hobkin's home or in `cwd`. */
export interface CommandWidget { id: string; kind: 'command'; size: WidgetSize; title: string; run: string; every: string; cwd?: string }
export type BoardWidget = OwnWidget | ClockWidget | ComputerWidget | CommandWidget

/** One bar of a gauges row. `text` and `note` are the words after it. */
export interface GaugeCell { value: number; max: number; text?: string; note?: string; tone?: WidgetTone }
export interface GaugeColumn { label: string; text?: string; note?: string }
/** A gauges row holds either one cell per column or a status line across the columns when no numeric reading exists. */
export type GaugeRow =
  | { label: string; cells: (GaugeCell | null)[]; stale?: string }
  | { label: string; status: string; tone?: WidgetTone }
interface Rows<View extends WidgetView, Row> { view: View; rows: Row[]; more?: number; freshness?: WidgetFreshness; note?: string }
/** What a command widget draws: one of the views its output may ask for. */
export type WidgetBody =
  | { view: 'stat'; value: string; label?: string; detail?: string; tone?: WidgetTone; freshness?: WidgetFreshness; note?: string }
  | { view: 'text'; text: string; freshness?: WidgetFreshness; note?: string }
  | Rows<'facts', { label: string; value: string; tone?: WidgetTone }>
  | Rows<'list', { title: string; detail?: string; aside?: string; url?: string; tone?: WidgetTone }>
  | Rows<'meters', { label: string; value: number; max: number; note?: string; tone?: WidgetTone }>
  | Rows<'gauges', GaugeRow> & { columns: GaugeColumn[] }
  | Rows<'bars', { label: string; value: number; note?: string }>

export const OWN_KINDS: readonly OwnKind[]
export const KINDS: readonly WidgetKind[]
export const SIZES: readonly WidgetSize[]
export const VIEWS: readonly WidgetView[]
export const TONES: readonly WidgetTone[]
export const FRESHNESS: readonly WidgetFreshness[]
export const OWN_BOARD: readonly BoardWidget[]
export const SECTIONS_ONLY: readonly OwnWidget[]
export const MOST_WIDGETS: number
export const ID: RegExp
export const EVERY_DEFAULT: string
export function everyMs(every: string): number
export function commandKey(run: string, cwd?: string): string
export function checkWidget(asked: unknown): BoardWidget
export function checkBoard(widgets: unknown): { widgets: BoardWidget[]; problem: string | null }
export function bodyOf(output: string): WidgetBody
