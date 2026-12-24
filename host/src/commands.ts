import { checkArguments, commandDefinition, type CommandArgs, type CommandName, type CommandResults } from '#shared/commands/registry.ts'
import type { CommandFailure } from '#shared/protocol/messages.ts'
import type { CommandDone, CommandSource } from './integration-contract.ts'

/** A command that cannot run right now, with the reason for the person who asked. */
export class Unavailable extends Error {}

export type HostHandlers = {
  [Name in CommandName]?: (args: CommandArgs<Name>) => Promise<CommandResults[Name]> | CommandResults[Name]
}

/** Handlers by command name: the core's, typed, and an integration's, which the registry checks at run time. */
export type HandlerSet = { readonly [name: string]: ((args: never) => unknown) | undefined }

/** What integrations hear of a command (`beforeCommand`, `afterCommand`), and who ran it. */
export interface CommandHooks {
  from: CommandSource
  /** The reason a part refused the command before it ran, or null. */
  before(call: { name: string; args: unknown; from: CommandSource }): Promise<string | null>
  after(done: CommandDone): void
}

export type CommandOutcome = { ok: true; value: unknown } | { ok: false; error: { code: CommandFailure; message: string } }

const failed = (code: CommandFailure, message: string): CommandOutcome => ({ ok: false, error: { code, message } })

/**
 * Runs one command by name. The arguments are checked against the command's schema first, so a handler is
 * never called with anything else, and hobkin never sees a request the registry does not describe.
 */
export async function runCommand(handlers: HandlerSet, name: string, args: unknown, hooks?: CommandHooks, log?: (line: string) => void): Promise<CommandOutcome> {
  // A command that takes nothing may come with no arguments at all.
  const given = args ?? {}
  const check = checkArguments(name, given)
  if (!check.ok) return failed(check.code, check.message)
  if (commandDefinition(name)?.privateWindow) {
    if (hooks?.from !== 'window') return failed('unavailable', 'Only the window may request this operation.')
    return perform(handlers, name, given, log)
  }
  // The approval and its private task never enter integration hooks. Only the native window dispatches these.
  if (name === 'hobkin.start' && (given as CommandArgs<'hobkin.start'>).autoresearchProject && hooks?.from !== 'window') return failed('unavailable', 'Only the native window can start the prepared Autoresearch project.')
  if (name === 'hobkin.startExperiment' || name === 'hobkin.prepareExperiment' || name === 'hobkin.prepareAutoresearch') {
    if (hooks?.from !== 'window') return failed('unavailable', 'Only the conversation window may request a project handoff.')
    return perform(handlers, name, given, log)
  }
  if (name === 'hobkin.handoffAntigravity') {
    if (hooks?.from !== 'window') return failed('unavailable', 'Only the conversation window may hand off to Antigravity.')
    return perform(handlers, name, given, log)
  }
  // Workflow hooks can persist a whole command, including private recordings and replay bytes.
  if (name === 'voice.saveRecording' || name === 'voice.audioClip' || name === 'voice.playRecording' || name === 'voice.stopPlayback' ||
    name === 'voice.appendRecording' || name === 'voice.finishRecording' || name === 'voice.discardRecording') {
    if (hooks?.from !== 'window') return failed('unavailable', 'Only the conversation window can send or play audio notes.')
    return perform(handlers, name, given, log)
  }
  // The recovery request is a user action, and a manual answer may contain a one-time callback code.
  // Neither the command arguments nor their receipts belong in integration hooks.
  const slash = name === 'slash.run' ? given as CommandArgs<'slash.run'> : undefined
  const chatLogin = slash?.name === '/login' && slash.run === undefined && slash.hobkin === undefined
  if (name === 'signin.recover' || name === 'signin.answer' || chatLogin) {
    if (hooks?.from !== 'window') return failed('unavailable', 'Only the conversation window can request or answer this sign-in.')
    return perform(handlers, name, given, log)
  }
  // Directions contents and restore consent are private to the Settings window.
  // In particular, neither the request nor receipt may become workflow input.
  if (name === 'directions.read' || name === 'directions.save' || name === 'backup.restore') {
    if (hooks?.from !== 'window') return failed('unavailable', 'Only the native Settings window may request this operation.')
    return perform(handlers, name, given, log)
  }
  if (!hooks) return perform(handlers, name, given, log)

  // Integrations can persist the whole call as workflow input. They may veto a destination, but the code is only for the worker.
  let publicArgs = given
  if (name === 'pool.pair') {
    const { name, destination } = given as CommandArgs<'pool.pair'>
    publicArgs = { name, destination }
  } else if (name === 'hobkin.start' || name === 'hobkin.say' || name === 'execution.stop' || name === 'work.ludicrous.go') {
    // Hooks can observe or veto a launch; only the window chooses its destination and child permissions.
    publicArgs = structuredClone(given)
  }
  const call = { name, args: publicArgs, from: hooks.from }
  const refusal = await hooks.before(call)
  const outcome = refusal === null
    ? await perform(handlers, name, given, log)
    : failed('unavailable', name === 'pool.pair' ? 'Pairing was declined by an integration.' : refusal)
  hooks.after({ ...call, outcome })
  return outcome
}

async function perform(handlers: HandlerSet, name: string, given: unknown, log?: (line: string) => void): Promise<CommandOutcome> {
  const handler = handlers[name] as ((args: unknown) => unknown) | undefined
  if (commandDefinition(name)?.runs !== 'host' || !handler) return failed('unavailable', `${name} does not run in the host.`)

  const startedAt = log ? performance.now() : 0
  let result: CommandOutcome
  try {
    result = { ok: true, value: await handler(given) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    result = failed(error instanceof Unavailable ? 'unavailable' : 'failed', message)
  }

  if (log) {
    try {
      // No request data or error text belongs in the diagnostic record.
      log(JSON.stringify({
        event: 'host.command',
        at: new Date().toISOString(),
        command: name,
        durationMs: performance.now() - startedAt,
        outcome: result.ok ? 'ok' : result.error.code,
      }))
    } catch {
      // Losing a diagnostic must not change the command's result.
    }
  }
  return result
}
