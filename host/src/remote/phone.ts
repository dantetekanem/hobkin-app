import { randomBytes } from 'node:crypto'
import { chatList, type ListData } from '#shared/remote/messaging.ts'
import type { RemoteLease } from './leases.ts'
import { RemoteLists, type ListContent } from './lists.ts'
import type { RemoteAgentRow } from './principal.ts'

/** Changes each time the host starts, so the phone knows when this Mac forgot which messages it already took. */
export const HOST_BOOT = randomBytes(8).toString('hex')

/** What the host gives the phone's app to follow, and the marks it may set. All of it only looks up what hobkin lists. */
export interface PhoneSeat {
  read: (list: string) => ListContent | undefined
  rows: (rows: readonly RemoteAgentRow[]) => RemoteAgentRow[]
  markRead: (ids: readonly string[] | 'all') => Promise<void>
  seen: (agent: string) => Promise<void>
}

export interface PhoneSession {
  /** Takes one of the phone's list controls. False for any other control. */
  take: (control: Record<string, unknown>) => boolean
  changed: () => void
  /** Keeps a conversation back until the answer to a message has gone out. */
  hold: (agent: string) => () => void
}

/** The lists of one session of the phone. They need the user's agents grant, and end with the lease. */
export function phoneSession({ lease, seat, send, failed }: {
  lease: RemoteLease
  seat: PhoneSeat | undefined
  send: (control: Record<string, unknown>) => void
  failed: (what: string, error: unknown) => void
}): PhoneSession {
  const { signal, grants } = lease.principal
  const isAllowed = () => !!seat && grants.includes('agents_read') && !signal.aborted
  const lists = seat && grants.includes('agents_read')
    ? new RemoteLists({ lease: lease.id, signal, send: (data: ListData) => send({ type: 'list_data', lease_id: lease.id, ...data }), read: (list) => seat.read(list) })
    : null
  const mark = (what: string, act: (from: PhoneSeat) => Promise<void>) => void act(seat!).catch((error: unknown) => failed(what, error))

  return {
    take(control) {
      switch (control.type) {
        case 'list_open': case 'list_close': case 'list_ack': case 'report_read': case 'chat_seen': break
        default: return false
      }
      if (!lists || !isAllowed()) throw Error('Agents scope required')
      // `frames.ts` checked every field before this.
      if (control.type === 'list_open') lists.open(control as unknown as Parameters<RemoteLists['open']>[0])
      else if (control.type === 'list_close') lists.close(control.list as string)
      else if (control.type === 'list_ack') lists.ack(control.n as number)
      else if (control.type === 'report_read') mark('report_read', (from) => from.markRead(control.all === true ? 'all' : (control.ids as string[])))
      else mark('chat_seen', (from) => from.seen(control.agent_id as string))
      return true
    },
    changed: () => lists?.changed(),
    hold: (agent) => lists?.hold(chatList(agent)) ?? (() => {}),
  }
}
