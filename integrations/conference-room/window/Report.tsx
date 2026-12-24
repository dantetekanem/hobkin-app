import { useLayoutEffect, useRef } from 'react'
import type { Room } from '../contract.ts'
import { Badge } from './Elements.tsx'
import { clockTime, interruption, roomStatus, roomTone, shortDate } from './model.ts'

export function Report({ room, person, labels, target }: {
  room: Room; person: (id: string) => string; labels: ReadonlyMap<string, string>; target?: { id: string }
}) {
  const issue = interruption(room)
  const audit = useRef<HTMLDetailsElement>(null)
  useLayoutEffect(() => {
    if (!target || !audit.current) return
    audit.current.open = true
    const row = document.getElementById(`cr-audit-${target.id}`)
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }, [target])

  return <div className="cr-inspector-section cr-report">
    <div className="cr-inspector-title"><h2>Conference report</h2><Badge tone={roomTone(room.status)}>{roomStatus[room.status]}</Badge></div>
    {issue && <p role="status" className="cr-status-callout cr-prose">{issue.kind === 'decline' && `${person(issue.by)}: `}{issue.text}</p>}
    <h3>Goal</h3><p className="cr-prose">{room.goal}</p>
    <dl>
      <dt>Project</dt><dd>{room.project || 'Discussion only'}</dd>
      <dt>Web research</dt><dd>{room.web ? 'Allowed' : 'Not requested for this conference'}</dd>
      <dt>Created</dt><dd>{shortDate.format(room.createdAt)} · {clockTime.format(room.createdAt)}</dd>
    </dl>
    {room.report && <details><summary>Saved report</summary><p className="cr-prose">{room.report}</p></details>}
    <details><summary>Agent details</summary>
      <ul>{room.members.map(member => <li key={member.id}>
        <strong>{member.name}</strong>
        <p className="cr-field-note">{member.engine === 'pi' ? 'Pi' : 'Claude Code'} · {member.model} {member.effort}{member.compacted && ' · Compacted'}</p>
        <p className="cr-prose">{member.agenda}</p>
        {room.deadline !== undefined && member.notes && <p className="cr-prose">Preparation: {member.notes}</p>}
      </li>)}</ul>
    </details>
    <details ref={audit}><summary>Activity log · {room.entries.length}</summary>
      <ol>{room.entries.map(item => <li key={item.id} id={`cr-audit-${item.id}`} tabIndex={-1}>
        <div className="cr-message-meta">
          <strong>{person(item.by)}</strong>
          <span className="cr-message-kind">{item.kind}</span>
          <time title={shortDate.format(item.at)} dateTime={new Date(item.at).toISOString()}>{clockTime.format(item.at)}</time>
        </div>
        {item.agent && <strong>{person(item.agent)}</strong>}
        <p className="cr-prose">{item.text}</p>
        {item.motion && <span className="cr-field-note">{labels.get(item.motion) ?? item.motion}</span>}
      </li>)}</ol>
    </details>
  </div>
}
