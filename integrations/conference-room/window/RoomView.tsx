import { useCallback, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { control, currentScreen, openAgent } from '../client.ts'
import { counted, proposalLabels, type Entry, type LiveSummary, type Motion, type OwnerAction, type Room } from '../contract.ts'
import { postureLabel, STANCE_LABELS, votingRuleBadge } from '../debate-config.ts'
import { discussion } from '../discussion.ts'
import { missingBallots } from '../deliberation.ts'
import { hasAgenda, hasOwnerReport, topicProgress } from './agenda.ts'
import { LiveSummaryPanel } from './LiveSummary.tsx'
import { OwnerReport } from './OwnerReport.tsx'
import { Report } from './Report.tsx'
import { Topics } from './Topics.tsx'
import { Avatar, Badge, ConfirmStop, Empty, Icon, Reference } from './Elements.tsx'
import { clockTime, displayError, facilitating, interruption, isArchived, isAtLiveEdge, maxDurationMinutes, motionTone, roomStatus, roomTone, shortDate, stopShortcut, validMinutes, workingAgents } from './model.ts'

type Side = 'summary' | 'participants' | 'topics' | 'proposals' | 'notebook' | 'report'
type Target = { id: string }
const sideTabs: { id: Side; label: string }[] = [
  { id: 'summary', label: 'Summary' }, { id: 'participants', label: 'Agents' }, { id: 'proposals', label: 'Proposals' }, { id: 'notebook', label: 'Notebook' }, { id: 'report', label: 'Report' },
]
// A new room leads with its live summary while active, and its report once complete.
const agendaTabs: typeof sideTabs = [
  { id: 'summary', label: 'Summary' }, { id: 'report', label: 'Report' }, { id: 'participants', label: 'Agents' }, { id: 'topics', label: 'Topics' }, { id: 'proposals', label: 'Proposals' }, { id: 'notebook', label: 'Notebook' },
]
const named = (name: string) => name.replaceAll('-', ' ')
const dateTime = (time: number) => new Date(time).toISOString()

function Conversation({ room, messages, labels, person, proposal, topic, jumpRef }: {
  room: Room; messages: Entry[]; labels: ReadonlyMap<string, string>; person: (id: string) => string; proposal: (id: string) => void; topic: (id: string) => void; jumpRef: React.RefObject<((id: string) => void) | null>
}) {
  const scroller = useRef<HTMLDivElement>(null)
  const anchored = useRef(true)
  const [atLive, setAtLive] = useState(true)
  const entries = useMemo(() => new Map(messages.map(entry => [entry.id, entry])), [messages])
  const members = useMemo(() => new Map(room.members.map(member => [member.id, member])), [room.members])
  const last = messages.at(-1)
  useLayoutEffect(() => {
    // Keep the reader's position unless they were already following the live edge.
    if (anchored.current && scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
  }, [last?.id])
  useLayoutEffect(() => {
    const panel = scroller.current
    if (!panel) return
    // Keep the last reply visible when the activity line, window or text size changes.
    const observer = new ResizeObserver(() => {
      if (anchored.current) panel.scrollTop = panel.scrollHeight
    })
    observer.observe(panel)
    return () => observer.disconnect()
  }, [])
  const follow = () => {
    if (scroller.current) scroller.current.scrollTop = scroller.current.scrollHeight
    anchored.current = true
    setAtLive(true)
  }
  const jumpTo = useCallback((id: string) => {
    const row = document.getElementById(`cr-entry-${id}`)
    if (!row) return
    row.focus({ preventScroll: true })
    row.scrollIntoView({ block: 'nearest' })
    if (scroller.current) {
      anchored.current = isAtLiveEdge(scroller.current)
      setAtLive(anchored.current)
    }
  }, [])
  useLayoutEffect(() => {
    jumpRef.current = jumpTo
    return () => { jumpRef.current = null }
  }, [jumpRef, jumpTo])

  function message(entry: Entry, index: number) {
    const parent = entry.replyTo ? entries.get(entry.replyTo) : undefined
    const linked = entry.motion ? room.motions.find(motion => motion.id === entry.motion) : undefined
    // Name the topic where the discussion moves to it, not on every message.
    const about = entry.topic !== messages[index - 1]?.topic ? room.topics?.find(item => item.id === entry.topic) : undefined
    const author = person(entry.by)
    const stanceLabel = entry.correction ? 'Correction' : entry.kind === 'require' ? 'Requested outcome' : entry.kind === 'say'
      ? (entry.stance && entry.stance !== 'support' ? STANCE_LABELS[entry.stance] : entry.objection ? 'Objection' : undefined)
      : entry.kind === 'floor' ? 'Floor' : named(entry.kind)
    return <li key={entry.id} id={`cr-entry-${entry.id}`} className="cr-message" tabIndex={-1}>
      <Avatar name={author} id={members.get(entry.by)?.id}/>
      <div className="cr-message-main">
        <div className="cr-message-meta"><strong>{author}</strong>{stanceLabel && <span className="cr-message-kind" data-stance={entry.stance}>{stanceLabel}</span>}<time title={shortDate.format(entry.at)} dateTime={dateTime(entry.at)}>{clockTime.format(entry.at)}</time></div>
        {about && <button type="button" className="cr-ref cr-message-topic" onClick={() => topic(about.id)}><Icon name="topics"/>{about.title}</button>}
        {parent && <div className="cr-thread"><Icon name="thread"/><button type="button" className="cr-link" onClick={() => jumpTo(parent.id)}><strong>Reply to {person(parent.by)}</strong><span>{parent.text}</span></button></div>}
        <p className="cr-prose">{entry.text}</p>
        {linked && <button type="button" className="cr-ref" onClick={() => proposal(linked.id)}><Icon name="proposal"/>{labels.get(linked.id)}<Badge tone={motionTone(linked.status)}>{linked.status}</Badge><Icon name="arrow"/></button>}
      </div>
    </li>
  }

  return <div className="cr-conversation">
    <div ref={scroller} className="cr-transcript scroll-quiet" role="region" aria-label="Conference transcript" tabIndex={0} onScroll={event => {
      anchored.current = isAtLiveEdge(event.currentTarget)
      setAtLive(anchored.current)
    }}>
      {messages.length ? <ol className="cr-message-list">{messages.map(message)}</ol>
        : room.status === 'inviting' ? <Empty icon="users" title="Waiting for openings">{room.tools ? 'Each opening appears here as soon as its agent joins.' : 'Agents prepare independently. Openings appear together once everyone joins.'}</Empty>
        : <Empty icon="chat" title="No messages">No messages were shared with the room.</Empty>}
    </div>
    {!atLive && <button type="button" className="cr-button cr-jump" onClick={follow}><Icon name="down"/> {isArchived(room.status) ? 'Jump to latest' : 'Jump to live'}</button>}
  </div>
}

function Activity({ room, active, connected }: { room: Room; active: ReadonlyMap<string, string>; connected: boolean }) {
  const { members } = room
  const latest = room.entries.at(-1)
  const facilitator = facilitating(room, connected)
  const next = connected && !active.size && room.status === 'live' && latest?.kind === 'log' && latest.working === false
    ? members.find(member => member.id === latest.agent) : undefined
  return <div className="cr-activity" role="status">
    {next && <span><strong>{next.name}</strong> {latest?.text}</span>}
    {facilitator && <span data-working="true"><strong>Facilitator</strong> {facilitator}…</span>}
    {members.map(member => active.has(member.id) && <span key={member.id} data-working="true">
      <Avatar id={member.id} name={member.name} working size={16}/><strong>{member.name}</strong> {active.get(member.id)}
    </span>)}
  </div>
}

function Participants({ room, active, messages }: { room: Room; active: ReadonlyMap<string, string>; messages: Entry[] }) {
  const ready = room.members.filter(m => m.status === 'joined' || m.status === 'ready').length
  const voting = room.motions.find(motion => motion.status === 'voting')
  return <div className="cr-inspector-section"><div className="cr-inspector-title"><h2>Agents</h2>
    <span>{room.status === 'inviting' ? `${ready}/${room.members.length} ${room.tools ? 'joined' : 'ready'}` : active.size ? `${active.size} working` : `${room.members.length} seats`}</span></div>
    <ul className="cr-member-list">{room.members.map(member => {
      const work = active.get(member.id)
      const voted = voting?.votes.some(vote => vote.by === member.id)
      const sent = messages.filter(message => message.by === member.id).length
      const notes = room.notebook.filter(note => note.room === room.id && note.by === member.id).length
      const done = room.done.includes(member.id)
      const status = work || (done ? 'Finished' : voted ? 'Voted' : member.status === 'preparing' ? 'Notes ready' : named(member.status))
      return <li key={member.id} className="cr-member" data-working={Boolean(work)}>
        <div className="cr-member-heading"><Avatar id={member.id} name={member.name} working={Boolean(work)}/><div>
          <button className="cr-link cr-agent-link" type="button" onClick={event => openAgent(member.id, event.nativeEvent)} aria-label={`Open ${member.name}’s original window`}>{member.name}<Icon name="upRight"/></button>
          <p>{member.role}</p>
          {(sent > 0 || notes > 0) && <p>{sent} {sent === 1 ? 'message' : 'messages'} · {notes} {notes === 1 ? 'note' : 'notes'}</p>}
        </div></div>
        <Badge dot tone={work ? 'accent' : member.status === 'declined' || member.status === 'left' ? 'bad' : member.status === 'ready' || voted || done ? 'ok' : 'quiet'}>{status}</Badge>
      </li>
    })}</ul>
  </div>
}

function Proposals({ room, labels, person, target, inspect, topic, entry, canDefer, defer }: {
  room: Room; labels: ReadonlyMap<string, string>; person: (id: string) => string; target?: Target; inspect: (id: string) => void; topic: (id: string) => void; entry: (id: string) => void; canDefer: boolean; defer: (id: string) => void
}) {
  useLayoutEffect(() => {
    if (!target) return
    const node = document.getElementById(`cr-motion-${target.id}`)
    if (!(node instanceof HTMLDetailsElement)) return
    node.open = true
    node.querySelector('summary')?.focus({ preventScroll: true })
    node.scrollIntoView({ block: 'nearest' })
  }, [target])
  const about = (motion: Motion) => room.topics?.find(item => item.id === motion.topic)
  const parents = (motion: Motion) => room.motions.filter(parent => parent.status !== 'approved' && motion.parents.includes(parent.id))
  return <div className="cr-inspector-section"><div className="cr-inspector-title"><h2>Proposals</h2><span>{room.motions.length} on record</span></div>
    <p className="cr-inspector-note">Democracy determines direction. Evidence determines truth.</p>
    {room.motions.length ? <div className="cr-proposals">{[...room.motions].reverse().map(motion => <details className="cr-motion" key={motion.id} id={`cr-motion-${motion.id}`}>
      <summary><span className="cr-version">{labels.get(motion.id)}</span><Badge tone={motionTone(motion.status)}>{named(motion.status)}</Badge><strong>{motion.text}</strong></summary>
      <div className="cr-motion-detail">
        <p className="cr-field-note">By {person(motion.author)}{motion.challenger && ` · Challenger: ${person(motion.challenger)}`}</p>
        <p className="cr-prose">{motion.rationale}</p>
        {about(motion) && <button type="button" className="cr-ref" onClick={() => topic(about(motion)!.id)}>Topic: {about(motion)!.title} <Icon name="arrow"/></button>}
        {parents(motion).map(parent => <button type="button" key={parent.id} className="cr-ref" onClick={() => inspect(parent.id)}>Revises {labels.get(parent.id)} <Icon name="arrow"/></button>)}
        {motion.evidence.length > 0 && <div className="cr-ref-list"><strong>Evidence</strong><ul>{motion.evidence.map((reference, index) => <li key={index}><Reference value={reference} entries={room.entries} open={entry}/></li>)}</ul></div>}
        <div className="cr-ballots"><h3>Votes <span>{motion.votes.filter(vote => vote.yes).length} yes · {motion.votes.filter(vote => !vote.yes).length} no</span></h3>{motion.votes.length > 0 && <ul>{motion.votes.map(vote => <li key={vote.by}><strong>{person(vote.by)}</strong><Badge tone={vote.yes ? 'ok' : 'bad'}>{vote.yes ? 'Yes' : 'No'}</Badge><p className="cr-prose">{vote.reason}</p></li>)}</ul>}</div>
        {counted(room, motion) && motion.votes.length < room.members.length && <p className="cr-field-note">{missingBallots(room, motion)}</p>}
        {(motion.status === 'open' || motion.status === 'voting') && <button className="cr-button cr-button--small" type="button" disabled={!canDefer} onClick={() => defer(motion.id)}>Defer proposal</button>}
      </div>
    </details>)}</div> : <Empty icon="proposal" title="No proposals yet">Proposals, revisions, and votes will appear here.</Empty>}
  </div>
}

function Notebook({ room, person, entry }: { room: Room; person: (id: string) => string; entry: (id: string) => void }) {
  const current = room.notebook.filter(note => note.room === room.id).length
  return <div className="cr-inspector-section">
    <div className="cr-inspector-title"><h2>Notebook</h2><span>{current} in this room</span></div>
    {room.notebook.length ? <ul className="cr-note-list">{room.notebook.toReversed().map(note => <li key={note.id}>
      <div>
        <Badge tone={note.label === 'verified' ? 'ok' : note.label === 'promising' ? 'accent' : note.label === 'disputed' ? 'warn' : 'quiet'}>{named(note.label)}</Badge>
        <span>{person(note.by)}{note.room !== room.id && ' · Earlier room'}</span>
      </div>
      <p className="cr-prose">{note.text}</p>
      {note.source && <p className="cr-note-source">Source: <Reference value={note.source} entries={room.entries} open={entry}/></p>}
    </li>)}</ul> : <Empty icon="notebook" title="No evidence notes yet">The room’s findings and their sources will appear here.</Empty>}
  </div>
}

export function RoomView({ room, liveSummary, connected, back, requestDelete, proposals = 0, sendControl = control }: {
  sendControl?: typeof control
  room: Room; liveSummary?: LiveSummary; connected: boolean; back: () => void; requestDelete?: () => void
  /** Proposed conferences waiting in the history. */
  proposals?: number
}) {
  const agenda = hasAgenda(room)
  const reported = hasOwnerReport(room)
  // A room opened with its report reads report first. One that finishes in view waits for the user, so nothing moves under them.
  const [lead, setLead] = useState(reported)
  const [side, setSide] = useState<Side>(reported || isArchived(room.status) ? 'report' : 'summary')
  const [target, setTarget] = useState<Target>()
  const [seenNotes, setSeenNotes] = useState(room.notebook.length)
  const newNotes = side === 'notebook' ? 0 : room.notebook.length - seenNotes
  function select(tab: Side, id?: string) {
    if (side === 'notebook') setSeenNotes(room.notebook.length)
    setTarget(id ? { id } : undefined)
    setSide(tab)
  }
  const [showTime, setShowTime] = useState(false)
  const [minutes, setMinutes] = useState('')
  const [guide, setGuide] = useState('')
  const [pending, setPending] = useState<OwnerAction['type']>()
  const [error, setError] = useState<string>()
  const busy = useRef(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const jump = useRef<((id: string) => void) | null>(null)
  const canStop = !isArchived(room.status)
  const expired = room.status === 'expired'
  const canGuide = room.status === 'inviting' || room.status === 'live' || room.status === 'stalled'
  const enable = connected && !pending
  const names = useMemo(() => new Map(room.members.map(member => [member.id, member.name])), [room.members])
  const person = (id: string) => id === 'system' ? 'Conference Room' : id === 'facilitator' ? 'Facilitator' : id === 'user' ? 'You' : names.get(id) || id
  const inspect = (id: string) => select('proposals', id)
  const topic = (id: string) => select('topics', id)
  const tabs = agenda ? agendaTabs : sideTabs
  const progress = topicProgress(room)

  const messages = useMemo(() => discussion(room), [room])
  const active = useMemo(() => workingAgents(room, connected), [room, connected])
  const labels = useMemo(() => proposalLabels(room.motions), [room.motions])
  const issue = interruption(room)
  const entry = (id: string) => {
    if (messages.some(message => message.id === id)) jump.current?.(id)
    else select('report', id)
  }

  async function act(action: OwnerAction) {
    if (!connected || busy.current) return
    busy.current = true
    setPending(action.type)
    setError(undefined)
    try {
      await sendControl(room.id, action)
      if (action.type === 'guide' || action.type === 'require') setGuide('')
      if (action.type === 'time' || action.type === 'extend') setShowTime(false)
    } catch (cause) { setError(displayError(cause)) }
    finally { busy.current = false; setPending(undefined) }
  }
  function confirmStop() {
    if (canStop && enable && currentScreen() && !dialog.current?.open) dialog.current?.showModal()
  }

  // Keep the shortcut on this room, not on the chat, other screens, or a field with a cut selection.
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const editing = event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.matches('input, textarea, select'))
    if (!canStop || !enable || dialog.current?.open || !stopShortcut(event.nativeEvent, editing) || !currentScreen()) return
    event.preventDefault()
    confirmStop()
  }

  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // The history row, creation button or report button the user pressed has just unmounted. Never steal focus from chat.
    if (document.activeElement === document.body && currentScreen()) root.current?.focus({ preventScroll: true })
  }, [lead])

  const conversation = <section key="conversation" className="cr-panel cr-chat-panel" aria-labelledby="cr-chat-title">
    <div className="cr-chat-head"><Icon name="chat"/><h2 id="cr-chat-title">Conversation</h2><span>{messages.length} {messages.length === 1 ? 'message' : 'messages'}</span></div>
    <Conversation room={room} messages={messages} labels={labels} person={person} proposal={inspect} topic={topic} jumpRef={jump}/>
    <Activity room={room} active={active} connected={connected}/>
    {canGuide && <div className="cr-composer">
      <label htmlFor="cr-guide">{room.status === 'stalled' ? 'Send guidance to resume' : room.tools ? 'Guide the discussion or add a separate vote' : 'Guide the discussion (optional)'}</label>
      <div>
        <textarea id="cr-guide" maxLength={2000} rows={2} value={guide} placeholder="Offer a clarification or redirect the room…" onChange={event => setGuide(event.currentTarget.value)} disabled={pending === 'guide' || pending === 'require'}/>
        {room.tools && <button className="cr-button" type="button" disabled={!enable || !guide.trim() || [...guide.trim()].length > 400 || (room.outputs?.length ?? 0) >= 20}
          title="Add a separate decision to this room, including during a vote (400 characters)"
          onClick={() => void act({ type: 'require', text: guide.trim() })}>Add outcome</button>}
        <button className="cr-button cr-button--primary" type="button" disabled={!enable || !guide.trim()} onClick={() => void act({ type: 'guide', text: guide.trim() })}><Icon name="send"/> {pending === 'guide' ? 'Sending…' : room.tools ? 'Guide' : 'Send'}</button>
      </div>
    </div>}
  </section>
  const details = <aside key="details" className="cr-panel cr-inspector" aria-label="Conference details">
    <nav className="cr-segments" aria-label="Conference details">{tabs.map(tab => <button type="button" aria-pressed={tab.id === side} key={tab.id} onClick={() => select(tab.id)}>
      {tab.label}{tab.id === 'notebook' && <span aria-live="polite" aria-atomic="true" className="cr-count" data-new={newNotes > 0} title={newNotes > 0 ? `${newNotes} new` : undefined}>{room.notebook.length}</span>}{tab.id === 'topics' && progress.total > 0 && <span className="cr-count" title={`${progress.settled} of ${progress.total} settled`}>{progress.settled}/{progress.total}</span>}
    </button>)}</nav>
    <div key={side} className="cr-inspector-scroll scroll-quiet" tabIndex={0} role="region" aria-label={tabs.find(tab => tab.id === side)?.label}>
      {side === 'summary' && <LiveSummaryPanel room={room} liveSummary={liveSummary} active={active} connected={connected} labels={labels} person={person} jump={entry} inspectTopic={topic} inspectProposal={inspect}/>}
      {side === 'participants' && <Participants room={room} active={active} messages={messages}/>}
      {side === 'topics' && <Topics room={room} messages={messages} target={target} links={{ person, labels, proposal: inspect, topic, entry }}/>}
      {side === 'proposals' && <Proposals room={room} labels={labels} person={person} target={target} inspect={inspect} topic={topic} entry={entry} canDefer={enable && (room.status === 'live' || room.status === 'stalled')} defer={motion => void act({ type: 'defer', motion })}/>}
      {side === 'notebook' && <Notebook room={room} person={person} entry={entry}/>}
      {side === 'report' && agenda && <OwnerReport room={room} person={person} labels={labels} proposal={inspect} topic={topic} entry={entry}/>}
      {side === 'report' && <Report room={room} person={person} labels={labels} target={target}/>}
    </div>
  </aside>

  return <div className="cr-room cr-column scroll-quiet" ref={root} tabIndex={-1} onKeyDown={onKeyDown}>
    <header className="cr-room-header">
      <div className="cr-room-overline"><button type="button" className="cr-button cr-button--plain" onClick={back}><Icon name="back"/> Room history</button>{proposals > 0 && <Badge tone="accent">{proposals} {proposals === 1 ? 'proposal' : 'proposals'} waiting</Badge>}</div>
      <div className="cr-room-title-line">
        <div className="cr-room-title"><h1>{room.title}</h1><Badge tone={connected ? roomTone(room.status) : 'quiet'} dot>{connected ? roomStatus[room.status] : 'Offline'}</Badge></div>
        {!canStop && requestDelete && <button type="button" className="cr-button cr-button--danger-quiet" onClick={requestDelete}><Icon name="trash"/> Delete room</button>}
        {canStop && <button type="button" className="cr-button cr-button--danger-quiet cr-stop" disabled={!enable} onClick={confirmStop} aria-keyshortcuts="Control+X" title="Stop conference (Ctrl+X)"><Icon name="stop"/> Stop conference <kbd>Ctrl X</kbd></button>}
      </div>
      <div className="cr-room-facts">
        <span><Icon name="clock"/> {room.minutes} min {room.deadline && !isArchived(room.status) && !expired ? <>· ends <time dateTime={dateTime(room.deadline)}>{clockTime.format(room.deadline)}</time></> : null}</span>
        {room.debate && <span><Icon name="chat"/> {postureLabel(room.debate.posture)} · {votingRuleBadge(room.debate.votingThreshold)}</span>}
        {agenda && room.isolated && <span><Icon name="notebook"/> {room.prepared ? 'Completed research' : 'Fresh research'}</span>}
        {agenda && room.reportOnly && <span><Icon name="proposal"/> Report only</span>}
        {isArchived(room.status) && <span><Icon name="archive"/> {shortDate.format(room.createdAt)} · Read only</span>}
        {issue && <button type="button" className="cr-link" onClick={() => select('report', issue.id)}>{room.status === 'cancelled' ? 'Cancellation details' : 'Why paused?'}</button>}
        {(canGuide || expired) && <button type="button" className="cr-link" disabled={!enable} aria-expanded={showTime} onClick={() => { if (showTime) setShowTime(false); else { setMinutes(expired ? '30' : String(room.minutes)); setShowTime(true) } }}>{expired ? 'Extend conference' : 'Change duration'}</button>}
        {agenda && <span role="status">{reported && !lead && <button type="button" className="cr-link" onClick={() => { setLead(true); select('report') }}>Read the report</button>}</span>}
      </div>
      {expired && <p className="cr-status-callout">Time is up. Only you can extend the conference.</p>}
      {showTime && (canGuide || expired) && <div className="cr-time-editor">
        <label className="cr-field">{expired ? 'Extra minutes' : 'Total minutes'}<input type="number" min={1} max={maxDurationMinutes} step={1} value={minutes} disabled={!enable} onChange={event => setMinutes(event.currentTarget.value)}/></label>
        <button className="cr-button cr-button--primary" type="button" disabled={!enable || !validMinutes(Number(minutes))} onClick={() => void act({ type: expired ? 'extend' : 'time', minutes: Number(minutes) })}>{expired ? 'Extend' : 'Set duration'}</button>
        <button className="cr-button cr-button--plain" type="button" onClick={() => setShowTime(false)}>Cancel</button>
      </div>}
      {error && <p className="cr-inline-alert" role="alert">{error}</p>}
    </header>
    <div className="cr-room-grid" data-lead={lead ? 'report' : undefined}>{lead ? [details, conversation] : [conversation, details]}</div>
    {canStop && enable && <ConfirmStop dialog={dialog} title={room.title} confirm={() => void act({ type: 'cancel', confirm: true })}/>}
  </div>
}
