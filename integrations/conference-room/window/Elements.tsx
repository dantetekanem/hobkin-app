import { Archive, ArrowDown, ArrowLeft, ArrowRight, ArrowUpRight, Clock, CornerDownRight, FileText, Globe, ListChecks, MessageSquare, Notebook, Plus, Search, Send, Square, Trash2, UsersRound } from 'lucide-react'
import { memo, type KeyboardEvent, type ReactNode } from 'react'
import { HOBKIN_ID } from '#shared/protocol/hobkins.ts'
import { AgentHood } from '@/components/Mark.tsx'
import { hueOf } from '@/lib/host/frame.ts'
import type { Entry } from '../contract.ts'

const icons = {
  room: UsersRound, plus: Plus, back: ArrowLeft, arrow: ArrowRight, upRight: ArrowUpRight, down: ArrowDown,
  search: Search, users: UsersRound, chat: MessageSquare, proposal: FileText, notebook: Notebook, clock: Clock,
  stop: Square, topics: ListChecks, globe: Globe, archive: Archive, trash: Trash2, send: Send, thread: CornerDownRight,
}

export function Icon({ name, className }: { name: keyof typeof icons; className?: string }) {
  const Glyph = icons[name]
  return <Glyph aria-hidden="true" size={16} className={className}/>
}

export function Badge({ children, tone = 'quiet', dot = false }: { children: ReactNode; tone?: 'quiet' | 'ok' | 'warn' | 'bad' | 'accent'; dot?: boolean }) {
  return <span className="cr-badge" data-tone={tone}>{dot && <i aria-hidden="true"/>}{children}</span>
}

export function Empty({ icon, title, children }: { icon: keyof typeof icons; title: string; children: ReactNode }) {
  return <div className="cr-empty"><span className="cr-emblem"><Icon name={icon}/></span><strong>{title}</strong><p>{children}</p></div>
}

/** A cited source: a message of this room, a web address, or a file and line as written. */
export function Reference({ value, entries, open }: { value: string; entries: readonly Entry[]; open: (id: string) => void }) {
  if (entries.some(entry => entry.id === value)) return <button type="button" className="cr-link" title={value} onClick={() => open(value)}>View entry <Icon name="arrow"/></button>
  // Only a whole http(s) address becomes a link. The app opens it outside this window.
  if (/^https?:\/\/\S+$/i.test(value) && URL.canParse(value)) return <a className="cr-link" href={value} target="_blank" rel="noopener noreferrer" data-ui-native-address="">{value}</a>
  return value
}

export const Avatar = memo(function Avatar({ name, id, working = false, size = 24 }: { name: string; id?: string; working?: boolean; size?: number }) {
  return <span className="cr-avatar" aria-hidden="true">{id && HOBKIN_ID.test(id)
    ? <AgentHood hue={hueOf(id)} size={size} mood={working ? 'working' : 'idle'} working={working}/>
    : name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase() || '?'}</span>
})

export function ConfirmStop({ dialog, title, confirm }: {
  dialog: React.RefObject<HTMLDialogElement | null>; title: string; confirm: () => void
}) {
  const enter = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape') { event.preventDefault(); dialog.current?.close() }
  }
  return <dialog ref={dialog} className="cr-dialog" aria-labelledby="cr-stop-title" aria-describedby="cr-stop-detail" onKeyDown={enter}>
    <span className="cr-emblem cr-emblem--bad"><Icon name="stop"/></span>
    <h2 id="cr-stop-title">Stop this conference?</h2>
    <p id="cr-stop-detail">“{title}” will end for everyone. Its conversation and record will remain in the archive.</p>
    <div className="cr-dialog-actions">
      <button type="button" className="cr-button" autoFocus onClick={() => dialog.current?.close()}>Keep conference</button>
      <button type="button" className="cr-button cr-button--danger" onClick={() => { dialog.current?.close(); confirm() }}>Stop conference</button>
    </div>
  </dialog>
}
