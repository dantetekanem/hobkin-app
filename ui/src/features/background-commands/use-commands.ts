import type { BackgroundCommand } from '#shared/protocol/background-commands.ts'
import type { SchedulePlace } from '@/features/schedules/schedules.ts'
import { keepEachEqual, sameFields } from '@/lib/host/frame.ts'
import { runCommand, useHostKept, useListHost } from '@/lib/host/index.ts'
import type { CommandSend } from './actions.ts'
import { commandsIn, isLive } from './commands.ts'

const sameCommand = (a: BackgroundCommand, b: BackgroundCommand) => sameFields(a, b)
const keepCommands = (held: readonly BackgroundCommand[], next: readonly BackgroundCommand[]) => keepEachEqual(held, next, sameCommand)

/** A dock face only needs to know when the first command starts or the last one ends. */
export function useHasLiveCommand(place: SchedulePlace): boolean {
  return useListHost((state) => commandsIn(state.snapshot.backgroundCommands, place).some(isLive))
}

/** The background commands of a place's own agent, in the host's order. Drawn again only when one of them changes. */
export function useBackgroundCommands(place: SchedulePlace): readonly BackgroundCommand[] {
  return useHostKept((state) => commandsIn(state.snapshot.backgroundCommands, place), keepCommands)
}

export const sendCommand: CommandSend = {
  stop: (id) => runCommand('background.stop', { id }),
  output: (id) => runCommand('background.output', { id }),
}
