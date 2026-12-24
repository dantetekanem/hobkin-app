import { useEffect, useState } from 'react'
import { useHost } from '@/lib/host/hooks.ts'
import { create, watch } from '../client.ts'
import type { RoomHeader, Screen } from '../contract.ts'
import { Badge, Empty, Icon } from './Elements.tsx'
import { CreateConference } from './CreateRoom.tsx'
import { RoomView } from './RoomView.tsx'
import { displayError, isArchived, matchRooms, roomStatus, roomTone, shortDate, watchScreen } from './model.ts'
import './styles.css'

function Library({ rooms, query, setQuery, open, start, connected }: {
  rooms: RoomHeader[]; query: string; setQuery: (query: string) => void; open: (id: string) => void; start: () => void; connected: boolean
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
      </li>)}</ul>
    </section>
  }
  return <div className="cr-scroll scroll-quiet"><div className="cr-library cr-column">
    <header className="cr-library-hero">
      <div><span className="cr-eyebrow"><i/> Shared workspace</span><h1>Conference Room</h1><p>Bring your agents together to examine evidence, debate proposals, and reach a decision.</p></div>
      <button className="cr-button cr-button--primary" type="button" onClick={start} disabled={!connected}><Icon name="plus"/> New conference</button>
    </header>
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
  return <ConferencePage key={home}/>
}

function ConferencePage() {
  const [page, setPage] = useState<{ kind: 'library' } | { kind: 'create' } | { kind: 'room'; id: string }>({ kind: 'library' })
  const roomId = page.kind === 'room' ? page.id : undefined
  const [attempt, setAttempt] = useState(0)
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<{ screen: Screen; room?: string; attempt: number }>()
  const [failure, setFailure] = useState<{ message: string; room?: string; attempt: number }>()
  useEffect(() => watchScreen(watch, roomId,
    screen => setResult({ screen, room: roomId, attempt }),
    error => setFailure({ message: displayError(error), room: roomId, attempt }),
  ), [roomId, attempt])
  const screen = result?.screen
  const current = result?.room === roomId && result?.attempt === attempt
  const error = failure?.room === roomId && failure?.attempt === attempt ? failure.message : undefined
  const room = screen?.room?.id === roomId ? screen?.room : undefined
  const back = () => setPage({ kind: 'library' })
  const open = (id: string) => setPage({ kind: 'room', id })
  const ready = Boolean(current && !error && !screen?.problem)

  return <div className="cr-app">
    {(error || (current && screen?.problem)) && <div className="cr-problem" role="alert"><span>{error ? `Connection interrupted. ${error}` : screen?.problem}</span>{error && <button className="cr-button cr-button--small" type="button" onClick={() => setAttempt(value => value + 1)}>Reconnect</button>}</div>}
    {page.kind === 'library' ? screen ? <Library rooms={screen.rooms} query={query} setQuery={setQuery} open={open} start={() => setPage({ kind: 'create' })} connected={ready}/>
      : <div className="cr-loading" role="status">{error ? 'Room history is unavailable.' : 'Opening Conference Room…'}</div>
      : page.kind === 'create' ? <CreateConference agents={screen?.agents ?? []} back={back} connected={ready} submit={async input => open(await create(input))}/>
      : room ? <RoomView key={room.id} room={room} back={back} connected={ready}/>
      : <div className="cr-column cr-shell-empty"><button className="cr-button cr-button--plain" type="button" onClick={back}><Icon name="back"/> Room history</button><div className="cr-loading" role="status">{error || current ? 'This conference is unavailable.' : 'Opening conference…'}</div></div>}
  </div>
}
