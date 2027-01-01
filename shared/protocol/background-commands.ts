import { cut, isRow, oneOf, ownerOf, present, timeOf, type AgentScheduleOwner } from './schedules.ts'

/**
 * The commands agents run in the background (`109-background-commands`): each started once by an agent's own tool and
 * kept by Hobkin's runtime. The snapshot carries them under `backgroundCommands`, without the command line or what it
 * printed. The window asks for one command's recent output by its id, and may stop it, but never starts one.
 */

/** `stopping` was asked to stop and has not ended yet. The last three are ended. */
export type BackgroundCommandState = 'running' | 'stopping' | 'succeeded' | 'failed' | 'stopped'

export const ENDED_BACKGROUND_STATES: readonly BackgroundCommandState[] = ['succeeded', 'failed', 'stopped']

export interface BackgroundCommand {
  /** Sixteen lowercase hex digits. Running the command again makes a new one. */
  id: string
  /** Whose it is, by the same identity as an agent's schedules. */
  owner: AgentScheduleOwner
  /** The agent's own name for it, such as "Build the release". */
  name: string
  state: BackgroundCommandState
  /** When it began, as an ISO time. */
  startedAt: string
  /** When it ended, as an ISO time. Missing until it has. */
  endedAt?: string
  exitCode?: number
  /** The signal that ended it, such as `SIGTERM`. */
  signal?: string
  /** Why it failed, in a few words. */
  error?: string
}

/** What `background.stop` and `background.output` take. Only the window sends them. */
export interface BackgroundCommandTarget {
  id: string
}

/** What one command printed lately. `truncated` when earlier output was left out of either stream. */
export interface BackgroundCommandOutput {
  id: string
  stdout: string
  stderr: string
  truncated: boolean
}

export const BACKGROUND_COMMAND_ID = /^[0-9a-f]{16}$/
/** The most rows the window gets. */
export const BACKGROUND_COMMANDS_MAX = 100
/** The most of each stream the window gets, in UTF-8 bytes. */
export const BACKGROUND_OUTPUT_MAX_BYTES = 16 * 1024

const STATES: readonly BackgroundCommandState[] = ['running', 'stopping', ...ENDED_BACKGROUND_STATES]
const SIGNAL = /^SIG[A-Z0-9]{1,16}$/
const NAME_MAX = 80
const ERROR_MAX = 300

const matching = (pattern: RegExp, value: unknown): string | undefined => (typeof value === 'string' && pattern.test(value) ? value : undefined)

/** One row in the contract's shape, or nothing for a row missing what the window must know to place it. */
function commandOf(value: unknown): BackgroundCommand | undefined {
  if (!isRow(value)) return undefined
  const id = matching(BACKGROUND_COMMAND_ID, value.id)
  const owner = ownerOf(value.owner)
  const name = cut(value.name, NAME_MAX)
  const state = oneOf(STATES, value.state)
  const startedAt = timeOf(value.startedAt)
  if (!id || !owner || (owner.kind !== 'main' && !owner.id) || !name?.trim() || !state || !startedAt) return undefined

  return present<BackgroundCommand>({
    id,
    owner,
    name,
    state,
    startedAt,
    endedAt: timeOf(value.endedAt),
    exitCode: Number.isSafeInteger(value.exitCode) ? (value.exitCode as number) : undefined,
    signal: matching(SIGNAL, value.signal),
    error: cut(value.error, ERROR_MAX),
  })
}

/**
 * The runtime's `backgroundCommands` read without trust: each row checked into the shape above with nothing else on it,
 * a row the window cannot place dropped, and an id given twice kept once. A runtime that has none reads as none.
 */
export function readBackgroundCommands(value: unknown): BackgroundCommand[] | undefined {
  if (!Array.isArray(value)) return undefined
  const commands = new Map<string, BackgroundCommand>()
  for (const row of value) {
    if (commands.size >= BACKGROUND_COMMANDS_MAX) break
    const command = commandOf(row)
    if (command && !commands.has(command.id)) commands.set(command.id, command)
  }
  return [...commands.values()]
}

/** The end of a stream within the limit, starting on a whole character. */
function lastBytes(text: string): string {
  // A UTF-16 unit is at least one byte, so no more of the text than this can fit, however long it is.
  const encoded = new TextEncoder().encode(text.slice(-BACKGROUND_OUTPUT_MAX_BYTES))
  let start = Math.max(0, encoded.length - BACKGROUND_OUTPUT_MAX_BYTES)
  while (start > 0 && start < encoded.length && (encoded[start]! & 0xc0) === 0x80) start++
  return new TextDecoder('utf-8', { ignoreBOM: true }).decode(encoded.subarray(start))
}

/**
 * The runtime's answer with the output of the command `id`, read without trust: both streams kept from the end within
 * the limit. Nothing for an answer about another command or not in the contract's shape.
 */
export function readBackgroundCommandOutput(value: unknown, id: string): BackgroundCommandOutput | undefined {
  if (!isRow(value) || value.id !== id) return undefined
  const { stdout, stderr, truncated } = value
  if (typeof stdout !== 'string' || typeof stderr !== 'string' || typeof truncated !== 'boolean') return undefined

  const kept = { stdout: lastBytes(stdout), stderr: lastBytes(stderr) }
  const cutHere = kept.stdout.length < stdout.length || kept.stderr.length < stderr.length
  return { id, ...kept, truncated: truncated || cutHere }
}
