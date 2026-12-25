import { HOBKIN_ID, hobkinAgentId } from '#shared/protocol/hobkins.ts'
import type { Candidate, Invite, Motion, Room, RoomHeader, Screen } from '../contract.ts'

export type Watch = (room: string | undefined, version: string | undefined, signal: AbortSignal) => Promise<Screen>

/** One outstanding host long wait; a new selection starts without the previous selection's version. */
export function watchScreen(watch: Watch, room: string | undefined, update: (screen: Screen) => void, failed: (error: unknown) => void) {
  const controller = new AbortController()
  const { signal } = controller
  const follow = async (version?: string): Promise<void> => {
    try {
      const screen = await watch(room, version, signal)
      if (signal.aborted) return
      update(screen)
      if (!signal.aborted) void follow(screen.version)
    } catch (error) {
      if (signal.aborted) return
      controller.abort()
      failed(error)
    }
  }
  void follow()
  return () => controller.abort()
}

export const roomStatus: Record<Room['status'], string> = {
  inviting: 'Inviting', live: 'Live', stalled: 'Stalled', expired: 'Time expired', cancelled: 'Cancelled', completed: 'Completed',
}
export const isArchived = (status: Room['status']) => status === 'completed' || status === 'cancelled'
export const roomTone = (status: Room['status']) => status === 'live' ? 'ok' : status === 'inviting' ? 'accent' : status === 'stalled' || status === 'expired' ? 'warn' : status === 'cancelled' ? 'bad' : 'quiet'

export const motionTone = (status: Motion['status']) => status === 'approved' ? 'ok' : status === 'voting' ? 'accent' : status === 'rejected' ? 'bad' : 'quiet'

export function matchRooms(rooms: readonly RoomHeader[], query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return rooms.filter(room => {
    const text = [room.title, room.project, room.goal, roomStatus[room.status]].join(' ').toLowerCase()
    return terms.every(term => text.includes(term))
  }).sort((a, b) => b.createdAt - a.createdAt)
}

export function buildInvites(agents: readonly Candidate[], invites: readonly Invite[]): Invite[] | undefined {
  if (invites.length < 3 || invites.length > 10) return
  const eligible = new Set(agents.map(agent => agent.id))
  const seen = new Set<string>()
  const result: Invite[] = []
  for (const invite of invites) {
    const role = invite.role.trim(), agenda = invite.agenda.trim()
    if (!eligible.has(invite.id) || seen.has(invite.id) || !role || !agenda) return
    seen.add(invite.id)
    result.push({ id: invite.id, role, agenda })
  }
  return result
}

export const engineName: Record<Candidate['engine'], string> = { pi: 'Pi', claude: 'Claude Code', antigravity: 'Antigravity' }

/** Keep the actual pause or cancellation reason accessible without replaying earlier failures. */
export function interruption(room: Room) {
  if (room.status === 'stalled') return room.entries.findLast(item => item.kind === 'stall' || item.kind === 'decline')
  if (room.status !== 'cancelled') return
  const cancellation = room.entries.at(-1)
  if (cancellation?.kind !== 'cancel') return
  // Preparation failures are journaled immediately before the automatic cancellation.
  const previous = room.entries.at(-2)
  if (previous?.kind === 'log' && previous.by === 'system' && previous.text.startsWith('Could not prepare the group:')) return previous
  return cancellation
}

/** Replay committed work only. A guide during preparation doesn't interrupt the invitations. */
export function workingAgents(room: Room, connected: boolean) {
  const active = new Map<string, string>()
  if (!connected || (room.status !== 'inviting' && room.status !== 'live')) return active
  const members = new Set(room.members.map(member => member.id))
  let joined = false
  for (const entry of room.entries) {
    if (entry.kind === 'join') joined = true
    if (['stall', 'expire', 'cancel', 'decline', 'defer'].includes(entry.kind) || (entry.kind === 'guide' && joined && !room.tools)) {
      active.clear()
    } else if (entry.kind === 'log' && entry.agent && members.has(entry.agent)) {
      if (entry.working === true) active.set(entry.agent, entry.text)
      if (entry.working === false) active.delete(entry.agent)
    } else if (!room.tools) {
      // An agent with tools goes on working after it speaks. Its turn says when it is over.
      active.delete(entry.by)
    }
  }
  return active
}

/** What the Facilitator is doing now. A pause or a deferred proposal ends it without a closing line. */
export function facilitating(room: Room, connected: boolean) {
  if (!connected || !room.tools || room.status !== 'live') return
  const last = room.entries.findLast(entry => (entry.kind === 'log' && !entry.agent) || ['stall', 'expire', 'defer'].includes(entry.kind))
  return last?.working ? last.text : undefined
}

export function isAtLiveEdge({ scrollTop, scrollHeight, clientHeight }: Pick<HTMLElement, 'scrollTop' | 'scrollHeight' | 'clientHeight'>) {
  return scrollHeight - clientHeight - scrollTop <= 28
}

export function agentTarget(id: string, rows: readonly { id: string }[], active: boolean) {
  return active && HOBKIN_ID.test(id) && rows.some(row => row.id === id) ? hobkinAgentId(id) : null
}

type Shortcut = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'repeat' | 'isComposing' | 'defaultPrevented' | 'isTrusted'>

export function stopShortcut(event: Shortcut, editing: boolean) {
  return !editing && event.isTrusted && !event.defaultPrevented && !event.repeat && !event.isComposing &&
    event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'x'
}

export const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
export const clockTime = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
export const displayError = (error: unknown) => error instanceof Error ? error.message : 'The host could not complete this request.'
// Match the host commands' duration bound (one year).
export const maxDurationMinutes = 525_600
export const validMinutes = (minutes: number) => Number.isInteger(minutes) && minutes > 0 && minutes <= maxDurationMinutes
