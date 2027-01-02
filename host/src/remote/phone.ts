import { randomBytes } from 'node:crypto'
import { chatList, listNamed, type ListData } from '#shared/remote/messaging.ts'
import { noticePhone, type NoticePhone } from '#shared/remote/notices.ts'
import type { UploadFile } from '#shared/remote/uploads.ts'
import type { AgentClosing } from './closing.ts'
import type { RemoteLease } from './leases.ts'
import { RemoteFileTransfers, type RemoteFiles } from './files.ts'
import { GONE, RemoteLists, type ListContent } from './lists.ts'
import { RemoteUploads, type PhoneFiles } from './uploads.ts'
import type { RemoteAgentRow } from './principal.ts'

/** Changes each time the host starts, so the phone knows when this Mac forgot which messages it already took. */
export const HOST_BOOT = randomBytes(8).toString('hex')

/** What the host gives the phone's app to follow, and the marks it may set. All of it only looks up what Hobkin lists. */
export interface PhoneSeat {
  read: (list: string) => ListContent | undefined
  /** Looked up on every read, not retained past the active integration's lifetime. */
  readonly conferences?: (id?: string) => ListContent
  rows: (rows: readonly RemoteAgentRow[]) => RemoteAgentRow[]
  markRead: (ids: readonly string[] | 'all') => Promise<void>
  seen: (agent: string) => Promise<void>
  answerAction?: (args: { id: string; by: 'decision' | 'learning' | 'action'; value: string; typed?: string }) => Promise<void>
  enableRoutine?: (id: string, enabled: boolean) => Promise<void>
  runRoutine?: (id: string) => Promise<void>
  /** Authorized local file registry for E2EE downloads. */
  files?: RemoteFiles
  /** Closes an agent, and opens one again from History. Missing on a Mac without a History for the phone. */
  closing?: AgentClosing
  /** Where the files go that the phone brings, and whether the relay would still carry so many bytes today. */
  uploads?: { files: PhoneFiles; hasRoomFor: (bytes: number) => Promise<boolean> }
  /** Where this phone takes notifications from now on, null for nowhere. Missing while this Mac can send none. */
  readonly notices?: (deviceId: string, where: NoticePhone | null) => Promise<void>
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
  const { signal, grants, deviceId } = lease.principal
  const isAllowed = () => !!seat && grants.includes('agents_read') && !signal.aborted
  const lists = seat && grants.includes('agents_read')
    ? new RemoteLists({
        lease: lease.id, signal,
        send: (data: ListData) => send({ type: 'list_data', lease_id: lease.id, ...data }),
        read: (list) => {
          const name = listNamed(list)
          if (name?.kind === 'conferences') return seat.conferences?.() ?? GONE
          if (name?.kind === 'conference') return seat.conferences?.(name.id) ?? GONE
          return seat.read(list)
        },
      })
    : null
  const transfers = seat?.files && grants.includes('agents_read')
    ? new RemoteFileTransfers({ lease: lease.id, signal, files: seat.files, send })
    : null
  const uploads = seat?.uploads && grants.includes('agents_read') && grants.includes('chat')
    ? new RemoteUploads({ lease: lease.id, signal, ...seat.uploads, send })
    : null
  const closing = grants.includes('agents_read') && grants.includes('chat') ? seat?.closing : undefined
  /** Does what the phone asked for with one agent, and says how it went. Nothing is asked twice, so an answer can only be missing. */
  const act = (what: 'agent_close' | 'agent_reopen', { request_id, agent_id }: Record<string, unknown>, done: Promise<{ status: string; error_code?: string }>) =>
    void done
      .catch((error: unknown) => {
        if (!signal.aborted) failed(what, error)
        return { status: 'error', error_code: 'unavailable' }
      })
      .then((answer) => {
        if (!signal.aborted) send({ type: `${what}_result`, lease_id: lease.id, request_id, agent_id, ...answer })
      })
      .catch((error: unknown) => failed(what, error))
  const mark = (what: string, act: (from: PhoneSeat) => Promise<void>) => void act(seat!).catch((error: unknown) => failed(what, error))

  return {
    take(control) {
      switch (control.type) {
        case 'list_open': case 'list_close': case 'list_ack': case 'report_read': case 'chat_seen':
        case 'action_answer': case 'routine_enable': case 'routine_run':
        case 'file_request': case 'file_cancel': case 'file_ack':
        case 'notice_register': case 'notice_stop':
        case 'upload_open': case 'upload_piece': case 'upload_cancel':
        case 'agent_close': case 'agent_reopen':
          break
        default: return false
      }
      if (!lists || !isAllowed()) throw Error('Agents scope required')
      // `frames.ts` checked every field before this.
      if (control.type === 'list_open') lists.open(control as unknown as Parameters<RemoteLists['open']>[0])
      else if (control.type === 'list_close') lists.close(control.list as string)
      else if (control.type === 'list_ack') lists.ack(control.n as number)
      else if (control.type === 'report_read') mark('report_read', (from) => from.markRead(control.all === true ? 'all' : (control.ids as string[])))
      else if (control.type === 'chat_seen') mark('chat_seen', (from) => from.seen(control.agent_id as string))
      else if (control.type === 'action_answer') {
        if (!grants.includes('chat') || !grants.includes('approvals')) throw Error('Approvals scope required')
        mark('action_answer', (from) => from.answerAction ? from.answerAction({
          id: control.id as string,
          by: control.by as 'decision' | 'learning' | 'action',
          value: control.value as string,
          ...(typeof control.typed === 'string' ? { typed: control.typed } : {}),
        }) : Promise.resolve())
      } else if (control.type === 'routine_enable') {
        if (!grants.includes('chat') || !grants.includes('approvals')) throw Error('Approvals scope required')
        mark('routine_enable', (from) => from.enableRoutine ? from.enableRoutine(control.routine_id as string, control.enabled as boolean) : Promise.resolve())
      } else if (control.type === 'routine_run') {
        if (!grants.includes('chat') || !grants.includes('approvals')) throw Error('Approvals scope required')
        mark('routine_run', (from) => from.runRoutine ? from.runRoutine(control.routine_id as string) : Promise.resolve())
      } else if (control.type === 'file_request') {
        if (!transfers) {
          send({ type: 'file_error', lease_id: lease.id, transfer_id: control.transfer_id, file_id: control.file_id, error_code: 'unavailable' })
        } else {
          transfers.request(control.transfer_id as string, control.file_id as string, control.width as number | undefined)
        }
      } else if (control.type === 'file_cancel') transfers?.cancel(control.transfer_id as string)
      else if (control.type === 'upload_open' || control.type === 'upload_piece' || control.type === 'upload_cancel') {
        if (!uploads) throw Error('Chat scope required')
        const id = control.upload_id as string
        if (control.type === 'upload_open') uploads.open(id, control as unknown as UploadFile)
        else if (control.type === 'upload_piece') uploads.take(id, control.index as number, Buffer.from(control.data_b64 as string, 'base64'))
        else uploads.cancel(id)
      } else if (control.type === 'agent_close' || control.type === 'agent_reopen') {
        if (!closing) throw Error('Chat scope required')
        const id = control.agent_id as string
        act(control.type, control, control.type === 'agent_close' ? closing.close(id, { stop: control.stop === true, signal }) : closing.reopen(id))
      } else if (control.type === 'notice_register') mark('notice_register', async (from) => from.notices?.(deviceId, noticePhone(control)))
      else if (control.type === 'notice_stop') mark('notice_stop', async (from) => from.notices?.(deviceId, null))
      else transfers?.ack(control.transfer_id as string, control.index as number)
      return true
    },
    changed: () => lists?.changed(),
    hold: (agent) => lists?.hold(chatList(agent)) ?? (() => {}),
  }
}
