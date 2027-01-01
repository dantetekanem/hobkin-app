import {
  ENDED_BACKGROUND_STATES,
  readBackgroundCommandOutput,
  readBackgroundCommands,
  type BackgroundCommand,
} from '#shared/protocol/background-commands.ts'
import { Unavailable, type HostHandlers } from './commands.ts'

/**
 * The commands agents run in the background (109-background-commands), on their way from Hobkin's runtime to the window
 * and the window's two commands back. Hobkin's runtime starts and supervises them; the host reads its list without
 * trust, and passes on the user's Stop and the look at one command's output, each as one call.
 */

/** The runtime's two operations on one command, by its id. Each answers with `ok`, read without trust. */
export interface BackgroundCommandOperations {
  stop(id: string): Promise<unknown> | unknown
  output(id: string): Promise<unknown> | unknown
}

type Method = (id: string) => unknown

const isMethod = (value: unknown): value is Method => typeof value === 'function'

/** The application's own methods as the handlers call them, or nothing when it lacks either. */
export function backgroundCommandOperationsOf(app: object): BackgroundCommandOperations | null {
  const { stopBackgroundCommand: stop, backgroundCommandOutput: output } = app as { stopBackgroundCommand?: unknown; backgroundCommandOutput?: unknown }
  if (!isMethod(stop) || !isMethod(output)) return null
  return { stop: (id) => stop.call(app, id), output: (id) => output.call(app, id) }
}

export interface BackgroundCommandSeat {
  /** The runtime's operations, or nothing from a runtime that has none. Throws `Unavailable` while Hobkin is not open. */
  operations: () => BackgroundCommandOperations | null
  /** The commands as the window has them now, or nothing from a runtime that sends none. */
  commands: () => readonly BackgroundCommand[] | undefined
}

const NOT_AVAILABLE = 'Background commands are not available in this Hobkin yet. Restart the app to load them.'
const UNKNOWN = 'Hobkin has no such background command.'
const NOT_STOPPED = 'Hobkin did not say it was stopped, so the command may still be running.'
const NO_OUTPUT = "Hobkin did not give this command's output in a form the window can read."
/** As long as a refusal the window shows may be. */
const REASON_MAX = 300

/** Throws unless the runtime said yes: with its own words when it gave any, otherwise with `unclear`. */
function accepted(answer: unknown, unclear: string): void {
  const { ok, reason } = (answer ?? {}) as { ok?: unknown; reason?: unknown }
  if (ok === true) return
  const saidWhy = ok === false && typeof reason === 'string' && reason.trim() !== ''
  throw new Unavailable(saidWhy ? reason.slice(0, REASON_MAX) : unclear)
}

export function backgroundCommandHandlers({ operations, commands }: BackgroundCommandSeat): Pick<HostHandlers, 'background.stop' | 'background.output'> {
  /** The runtime and the command as the window has it. One the window was never sent is refused without asking the runtime. */
  const find = (id: string) => {
    const runtime = operations()
    if (!runtime) throw new Unavailable(NOT_AVAILABLE)
    const command = commands()?.find((each) => each.id === id)
    if (!command) throw new Unavailable(UNKNOWN)
    return { runtime, command }
  }

  return {
    'background.stop': async ({ id }) => {
      const { runtime, command } = find(id)
      if (ENDED_BACKGROUND_STATES.includes(command.state)) throw new Unavailable(`"${command.name}" has already ended, so there is nothing to stop.`)
      accepted(await runtime.stop(id), NOT_STOPPED)
      return {}
    },
    'background.output': async ({ id }) => {
      const answer = await find(id).runtime.output(id)
      accepted(answer, NO_OUTPUT)
      const output = readBackgroundCommandOutput(answer, id)
      if (!output) throw new Unavailable(NO_OUTPUT)
      return output
    },
  }
}

/** The snapshot's `backgroundCommands` as the window gets them. The same list from the runtime gives the same list, so it is not sent again. */
export class BackgroundCommandReader {
  private made: { from: unknown; list: BackgroundCommand[] | undefined } | null = null

  /** The commands of this snapshot, or nothing when it has none or they cannot be read. */
  read(snapshot: object | null | undefined): BackgroundCommand[] | undefined {
    if (!snapshot || !('backgroundCommands' in snapshot)) return undefined
    try {
      const from = snapshot.backgroundCommands
      if (this.made?.from !== from) this.made = { from, list: readBackgroundCommands(from) }
      return this.made?.list
    } catch {
      return undefined
    }
  }

  /** The snapshot as it came from a runtime with none; otherwise with its commands read, or without them when they cannot be. */
  wire<Snapshot extends object>(snapshot: Snapshot): Snapshot {
    if (!('backgroundCommands' in snapshot)) return snapshot
    const backgroundCommands = this.read(snapshot)
    if (backgroundCommands) return { ...snapshot, backgroundCommands }
    // On the failure path, omit the runtime's own list without touching a getter that threw.
    const fields = snapshot as Record<string, unknown>
    return Object.fromEntries(Object.keys(fields).filter((key) => key !== 'backgroundCommands').map((key) => [key, fields[key]])) as Snapshot
  }
}
