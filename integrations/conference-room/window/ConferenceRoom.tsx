import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useHost } from '@/lib/host/hooks.ts'
import { approveSwarm, create, dismissSwarm, erase, watch } from '../client.ts'
import type { DeleteRoom, RoomHeader, Screen, SwarmApproval } from '../contract.ts'
import { Badge, Empty, Icon } from './Elements.tsx'
import { CreateConference } from './CreateRoom.tsx'
import { RoomView } from './RoomView.tsx'
import { SwarmProposalCard } from './SwarmProposalCard.tsx'
import { clockTime, displayError, isArchived, matchRooms, roomStatus, roomTone, shortDate, watchScreen, type Watch } from './model.ts'
import './styles.css'

function Library({ rooms, query, setQuery, open, start, connected, requestDelete, children }: {
  rooms: RoomHeader[]; query: string; setQuery: (query: string) => void; open: (id: string) => void; start: () => void; connected: boolean
  requestDelete?: (room: RoomHeader) => void
  /** What waits for the user, above the history. */
  children?: ReactNode
}) {
  const visible = matchRooms(rooms, query)
  function list(title: string, items: RoomHeader[]) {
    return items.length > 0 && <section className="cr-room-group" aria-label={title}>
      <div className="cr-section-label"><h2>{title}</h2><span>{items.length}</span></div>
      <ul className="cr-room-list">{items.map(room => <li key={room.id}>
        <button className="cr-room-row" type="button" onClick={() => open(room.id)}>
          <Icon className="cr-room-row-icon" name={isArchived(room.status) ? 'archive' : 'chat'}/>
          <span className="cr-room-row-main"><strong>{room.title}</strong><span>{room.project && <>{room.project} <span aria-hidden="true">·</span> </>}{room.goal}</span></span>
          <Badge tone={roomTone(room.status)} dot>{roomStatus[room.status]}</Badge>
          <time className="cr-room-date" dateTime={new Date(room.createdAt).toISOString()}>{shortDate.format(room.createdAt)}</time>
          <Icon className="cr-row-arrow" name="arrow"/>
        </button>
        {isArchived(room.status) && <button type="button" className="cr-button cr-button--plain cr-room-delete"
          aria-label={`Delete room: ${room.title}`} title="Delete room" disabled={!requestDelete}
          onClick={() => requestDelete?.(room)}><Icon name="trash"/></button>}
      </li>)}</ul>
    </section>
  }
  return <div className="cr-scroll scroll-quiet"><div className="cr-library cr-column">
    <header className="cr-library-hero">
      <div><span className="cr-eyebrow"><i/> Shared workspace</span><h1>Conference Room</h1><p>Bring your agents together to examine evidence, debate proposals, and reach a decision.</p></div>
      <button className="cr-button cr-button--primary" type="button" onClick={start} disabled={!connected}><Icon name="plus"/> New conference</button>
    </header>
    {children}
    <div className="cr-history-heading"><h2>Room history</h2><label className="cr-search"><Icon name="search"/><input type="search" placeholder="Search conferences…" aria-label="Search conferences" value={query} onChange={event => setQuery(event.currentTarget.value)}/></label></div>
    {visible.length ? <div className="cr-history">{list('In session', visible.filter(room => !isArchived(room.status)))}{list('Archive', visible.filter(room => isArchived(room.status)))}</div> : <div className="cr-panel">
      <Empty icon={query.trim() ? 'search' : 'room'} title={query.trim() ? 'No matching conferences' : 'No conferences yet'}>
        {query.trim() ? 'Try another title, project, topic, or status.' : 'Start a conference to give your agents a question to work through together.'}
      </Empty>
    </div>}
    <p className="cr-motto">Democracy determines direction. Evidence determines truth.</p>
  </div></div>
}

export default function ConferenceRoom() {
  // A different host home must never inherit a draft, pending action, or room from its predecessor.
  const home = useHost(state => state.home)
  return <ConferencePage key={home} watch={watch} erase={erase}/>
}

type Erase = (request: DeleteRoom) => Promise<void>
interface Swarm { approve: (proposal: string) => Promise<SwarmApproval>; dismiss: (proposal: string) => Promise<void> }
const hostSwarm: Swarm = { approve: approveSwarm, dismiss: dismissSwarm }

function ConfirmDelete({ target, erase, dismiss }: { target: RoomHeader; erase: Erase; dismiss: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const busy = useRef(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  useEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  async function confirm() {
    if (busy.current) return
    busy.current = true
    setPending(true)
    setError(undefined)
    try {
      await erase({ room: target.id, revision: target.revision, confirm: true })
      dismiss()
    } catch (cause) {
      busy.current = false
      setPending(false)
      setError(displayError(cause))
    }
  }
  return <dialog className="cr-dialog" ref={dialog} aria-labelledby="cr-delete-title" aria-describedby="cr-delete-detail"
    onCancel={event => { event.preventDefault(); if (!busy.current) dismiss() }}
    onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); if (!busy.current) dismiss() } }}>
    <span className="cr-emblem cr-emblem--bad"><Icon name="trash"/></span>
    <h2 id="cr-delete-title">Delete “{target.title}”?</h2>
    <p>{shortDate.format(target.createdAt)} · {clockTime.format(target.createdAt)}</p>
    <p id="cr-delete-detail">This permanently removes the transcript, notes, votes, room brief and conference activity. Separate reports and agent chats stay. You can’t undo this.</p>
    {error && <p className="cr-inline-alert" role="alert">{error}</p>}
    <div className="cr-dialog-actions">
      <button type="button" className="cr-button" autoFocus disabled={pending} onClick={dismiss}>Keep room</button>
      <button type="button" className="cr-button cr-button--danger" disabled={pending} onClick={confirm}>{pending ? 'Deleting…' : 'Delete permanently'}</button>
    </div>
  </dialog>
}

export function ConferencePage({ watch, erase, swarm = hostSwarm }: { watch: Watch; erase: Erase; swarm?: Swarm }) {
  const [target, setTarget] = useState<RoomHeader>()
  const [page, setPage] = useState<{ kind: 'library' } | { kind: 'create' } | { kind: 'room'; id: string }>({ kind: 'library' })
  const roomId = page.kind === 'room' ? page.id : undefined
  const [attempt, setAttempt] = useState(0)
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<{ screen: Screen; room?: string; attempt: number }>()
  const [failure, setFailure] = useState<{ message: string; room?: string; attempt: number }>()
  useEffect(() => watchScreen(watch, roomId,
    screen => {
      setResult({ screen, room: roomId, attempt })
      if (roomId && !screen.room) setPage({ kind: 'library' })
      setTarget(old => old && screen.rooms.some(r => r.id === old.id && r.revision === old.revision && isArchived(r.status)) ? old : undefined)
    },
    error => { setTarget(undefined); setFailure({ message: displayError(error), room: roomId, attempt }) },
  ), [watch, roomId, attempt])
  const screen = result?.screen
  const current = result?.room === roomId && result?.attempt === attempt
  const error = failure?.room === roomId && failure?.attempt === attempt ? failure.message : undefined
  const room = screen?.room?.id === roomId ? screen?.room : undefined
  const liveSummary = screen?.room?.id === roomId ? screen?.liveSummary : undefined
  const back = () => setPage({ kind: 'library' })
  const open = (id: string) => setPage({ kind: 'room', id })
  const online = current && !error
  const ready = online && !screen?.problem
  const proposals = screen?.proposals ?? []
  const proposer = (id: string) => id === 'main' ? 'the main chat' : screen?.agents.find(agent => agent.id === id)?.name ?? `agent ${id}`
  async function approve(proposal: string) {
    const { roomId } = await swarm.approve(proposal)
    // Restoring takes a while. Do not pull the user out of another room they opened meanwhile.
    setPage(old => old.kind === 'library' ? { kind: 'room', id: roomId } : old)
  }

  return <div className="cr-app">
    {(error || (current && screen?.problem)) && <div className="cr-problem" role="alert"><span>{error ? `Connection interrupted. ${error}` : screen?.problem}</span>{error && <button className="cr-button cr-button--small" type="button" onClick={() => setAttempt(value => value + 1)}>Reconnect</button>}</div>}
    {page.kind === 'library' ? screen ? <Library rooms={screen.rooms} requestDelete={online ? setTarget : undefined} query={query} setQuery={setQuery} open={open} start={() => setPage({ kind: 'create' })} connected={ready}>
        {proposals.length > 0 && <section className="cr-swarms" aria-label="Conference proposals">{proposals.map(proposal => <SwarmProposalCard key={proposal.id} proposal={proposal}
          by={proposer(proposal.parentId)} connected={online} approve={() => approve(proposal.id)} dismiss={() => swarm.dismiss(proposal.id)}/>)}</section>}
      </Library>
      : <div className="cr-loading" role="status">{error ? 'Room history is unavailable.' : 'Opening Conference Room…'}</div>
      : page.kind === 'create' ? <CreateConference agents={screen?.agents ?? []} defaults={screen?.settings} back={back} connected={ready} submit={async input => open(await create(input))}/>
      : room ? <RoomView key={room.id} room={room} liveSummary={liveSummary} proposals={proposals.length} back={back} connected={ready} requestDelete={online ? () => setTarget(room) : undefined}/>
      : <div className="cr-column cr-shell-empty"><button className="cr-button cr-button--plain" type="button" onClick={back}><Icon name="back"/> Room history</button><div className="cr-loading" role="status">{error || current ? 'This conference is unavailable.' : 'Opening conference…'}</div></div>}
    {target && online && <ConfirmDelete key={'delete:' + target.id} target={target} erase={erase} dismiss={() => setTarget(old => old === target ? undefined : old)}/>}
  </div>
}
