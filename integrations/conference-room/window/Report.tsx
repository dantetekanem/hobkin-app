import { useLayoutEffect, useRef } from 'react'
import type { Room } from '../contract.ts'
import { hasAgenda, latestReviews } from './agenda.ts'
import { Badge } from './Elements.tsx'
import { clockTime, engineName, interruption, roomStatus, roomTone, shortDate } from './model.ts'

/** A historical archive's whole report, or the audit under a new room's owner report. */
export function Report({ room, person, labels, target }: {
  room: Room; person: (id: string) => string; labels: ReadonlyMap<string, string>; target?: { id: string }
}) {
  const agenda = hasAgenda(room)
  const issue = agenda ? undefined : interruption(room)
  const reviews = agenda ? latestReviews(room) : []
  // The report's own words appear above. Keep a different last draft with the record.
  const draft = agenda && room.report && room.draft?.trim() !== room.report.trim() ? room.draft : undefined
  const audit = useRef<HTMLDetailsElement>(null)
  useLayoutEffect(() => {
    if (!target || !audit.current) return
    audit.current.open = true
    const row = document.getElementById(`cr-audit-${target.id}`)
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }, [target])

  return <div className="cr-inspector-section cr-report">
    <div className="cr-inspector-title"><h2>{agenda ? 'Audit and history' : 'Conference report'}</h2>{!agenda && <Badge tone={roomTone(room.status)}>{roomStatus[room.status]}</Badge>}</div>
    {issue && <p role="status" className="cr-status-callout cr-prose">{issue.kind === 'decline' && `${person(issue.by)}: `}{issue.text}</p>}
    <h3>Goal</h3><p className="cr-prose">{room.goal}</p>
    <dl>
      <dt>Project</dt><dd>{room.project || 'Discussion only'}</dd>
      <dt>Web research</dt><dd>{room.tools ? 'As each agent normally has it' : room.web ? 'Allowed' : 'Not requested for this conference'}</dd>
      {agenda && <><dt>Starting point</dt><dd>{room.tools ? 'Agents kept their chats, context and tools' : room.prepared ? 'Each agent brought its own completed research. Records were available for specific checks.' : room.isolated ? 'Fresh research, without earlier conversations or notes' : 'Agents kept their earlier context'}</dd>
      <dt>Afterwards</dt><dd>{room.reportOnly ? 'Report only, no follow-up turns' : room.tools ? 'Nothing starts until you ask an agent to do it' : 'Agents may resume approved work'}</dd></>}
      <dt>Created</dt><dd>{shortDate.format(room.createdAt)} · {clockTime.format(room.createdAt)}</dd>
    </dl>
    {!agenda && room.report && <details><summary>Saved report</summary><p className="cr-prose">{room.report}</p></details>}
    {reviews.length > 0 && <details><summary>Report reviews · {reviews.length}</summary>
      <ul>{reviews.map(review => <li key={review.by}><strong>{person(review.by)}</strong> <Badge tone={review.approved ? 'ok' : 'warn'}>{review.approved ? 'Approved' : 'Not approved'}</Badge><p className="cr-prose">{review.text}</p></li>)}</ul>
    </details>}
    {draft && <details><summary>Last draft (not final)</summary><p className="cr-prose">{draft}</p></details>}
    <details><summary>Agent details</summary>
      <ul>{room.members.map(member => <li key={member.id}>
        <strong>{member.name}</strong>
        <p className="cr-field-note">{engineName[member.engine]} · {member.model} {member.effort}{member.compacted && ' · Compacted'}</p>
        <p className="cr-prose">{member.agenda}</p>
        {!agenda && room.deadline !== undefined && member.notes && <p className="cr-prose">Preparation: {member.notes}</p>}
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
