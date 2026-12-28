/**
 * Hobkin's Home widgets (`src/cli/widgets.mjs`), typed here because Hobkin ships plain JavaScript. The `hobkin widgets`
 * command writes the same files from other processes, so what these read can change at any time. See
 * _specs/078-home-widgets.
 */

declare module 'hobkin/src/cli/widgets.mjs' {
  import type { BoardWidget, CommandWidget, WidgetBody } from 'hobkin/src/cli/widget-shapes.mjs'

  /** A command widget's run, as `runWidget` gives it and `keepResult` keeps it. */
  export interface WidgetRun {
    id: string
    /** The command it ran, as a stamp: a result belongs to the command that made it. */
    key: string
    at: string
    ms: number
    error: string | null
    body: WidgetBody | null
  }
  export interface KeptWidgetRun extends WidgetRun {
    bodyAt: string | null
  }
  export interface Board {
    widgets: BoardWidget[]
    problem: string | null
    /** The file itself can't be read. */
    broken: boolean
    file: string
  }
  export const BOARD: string
  export const VALUES: string
  export const RUN_TIMEOUT_MS: number
  export function readBoard(root: string, options?: { defaultCommands?: boolean }): Board
  export function readValues(root: string): Record<string, KeptWidgetRun>
  export function readValue(root: string, id: string): KeptWidgetRun | null
  /** When each kept result's file last changed, by id. */
  export function valueStamps(root: string): Record<string, string>
  export function runWidget(root: string, widget: CommandWidget, options?: { env?: NodeJS.ProcessEnv; timeoutMs?: number; now?: () => number; fresh?: boolean }): Promise<WidgetRun>
  export function keepResult(root: string, run: WidgetRun): KeptWidgetRun
}
