import type { BackgroundCommand } from '#shared/protocol/background-commands.ts'
import { agoWords, placeKey, spanWords, type SchedulePlace } from '@/features/schedules/schedules.ts'

/**
 * The commands agents run in the background (`109-background-commands`), as the window words them. How a command stands
 * is the host's word alone: nothing here guesses it. Pure, so every word is tested without a window.
 */

export const isLive = ({ state }: BackgroundCommand): boolean => state === 'running' || state === 'stopping'

const none: readonly BackgroundCommand[] = []
const byOwner = new WeakMap<readonly BackgroundCommand[], Map<string, BackgroundCommand[]>>()

/** Each immutable host list is indexed once for all dock faces, split panes and the chat. */
export function commandsIn(list: readonly BackgroundCommand[] | undefined, place: SchedulePlace): readonly BackgroundCommand[] {
  if (!list?.length) return none
  let groups = byOwner.get(list)
  if (!groups) {
    groups = new Map()
    for (const command of list) {
      const key = placeKey(command.owner)
      const group = groups.get(key)
      if (group) group.push(command)
      else groups.set(key, [command])
    }
    byOwner.set(list, groups)
  }
  return groups.get(placeKey(place)) ?? none
}

const timeOf = (iso: string | undefined): number | null => {
  const time = iso ? Date.parse(iso) : NaN
  return Number.isFinite(time) ? time : null
}

/** Live ones first, then those that ended, each the newest first. A running one keeps its place while it stops. */
export function orderCommands(list: readonly BackgroundCommand[]): BackgroundCommand[] {
  const since = (command: BackgroundCommand) => timeOf(isLive(command) ? command.startedAt : (command.endedAt ?? command.startedAt)) ?? 0
  return [...list].sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || since(b) - since(a))
}

/** The line's count: the live ones, "2 commands", or with none live the ones that ended, which it says. Null with none at all. */
export function commandsCount(list: readonly BackgroundCommand[]): string | null {
  if (!list.length) return null
  const live = list.filter(isLive).length
  const count = live || list.length
  const words = count === 1 ? '1 command' : `${count} commands`
  return live ? words : `${words} ended`
}

/** What the open list is headed by, leaving out what there is none of: "1 running · 1 stopping · 2 ended". */
export function listCounts(list: readonly BackgroundCommand[]): string {
  const running = list.filter(({ state }) => state === 'running').length
  const stopping = list.filter(({ state }) => state === 'stopping').length
  const ended = list.length - running - stopping
  return [running && `${running} running`, stopping && `${stopping} stopping`, ended && `${ended} ended`].filter(Boolean).join(' · ')
}

export const nameOf = (command: BackgroundCommand): string => command.name.trim() || 'A command'

/** How long it has run, or how it ended, how long it took and how long ago: "exit 2 · ran 4 min · 3 min ago". */
export function courseWords(command: BackgroundCommand, now: number): string {
  const started = timeOf(command.startedAt)
  if (isLive(command)) return started === null ? '' : `for ${spanWords(Math.max(0, now - started))}`
  const ended = timeOf(command.endedAt)
  return [
    command.exitCode === undefined ? null : `exit ${command.exitCode}`,
    command.signal ?? null,
    started === null || ended === null ? null : `ran ${spanWords(Math.max(0, ended - started))}`,
    ended === null ? null : agoWords(Math.max(0, now - ended)),
  ]
    .filter(Boolean)
    .join(' · ')
}
