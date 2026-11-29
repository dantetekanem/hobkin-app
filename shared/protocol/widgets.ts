import type { BoardWidget, WidgetBody } from 'hobkin/src/cli/widget-shapes.mjs'

export type { BoardWidget, ClockWidget, CommandWidget, ComputerWidget, OwnKind, OwnWidget, WidgetBody, WidgetSize, WidgetTone } from 'hobkin/src/cli/widget-shapes.mjs'

/**
 * A command widget's last run, as the host keeps it in `widgets/values/<id>.json` (078-home-widgets). `body` is what
 * it shows: from this run, or from the last good run under this run's `error`.
 */
export interface WidgetValue {
  id: string
  /** When the last run started, ISO 8601. */
  at: string
  ms: number
  error: string | null
  body: WidgetBody | null
  /** When `body` was made, ISO 8601, or null with no body. */
  bodyAt: string | null
}

/** Home's board as the host tells the window: the widgets in order, each command widget's last run, and which run now. */
export interface WidgetsState {
  widgets: BoardWidget[]
  /** By widget id, only for the command each widget has now. */
  values: Record<string, WidgetValue>
  /** The ids of the command widgets running now. */
  running: string[]
  /** What is wrong with the board file, in a sentence, or null. */
  problem: string | null
}
