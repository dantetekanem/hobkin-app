import { ReportMarkdown } from '@/features/reports/ReportMarkdown.tsx'
import type { Room } from '../contract.ts'
import { Badge, Icon, Reference } from './Elements.tsx'
import { decisions, latestReviews, sources, unresolved, type RecordItem } from './agenda.ts'
import { interruption, isArchived, roomStatus, roomTone } from './model.ts'

/** The app's own report renderer: raw HTML stays text, unsafe addresses are dropped and web pictures never load. */
const Markdown = ({ text }: { text: string }) => <div className="cr-owner-prose"><ReportMarkdown text={text}/></div>

export function OwnerReport({ room, person, labels, proposal, topic, entry }: {
  room: Room; person: (id: string) => string; labels: ReadonlyMap<string, string>
  proposal: (id: string) => void; topic: (id: string) => void; entry: (id: string) => void
}) {
  const issue = interruption(room)
  const reviews = latestReviews(room)
  const approved = reviews.filter(review => review.approved).length
  const reviewed = `${approved} of ${room.members.length} agents approved this ${room.report ? 'report' : 'draft'}`
  // A completed report already holds this record in its own words. Any other one may not, so open it.
  const complete = room.status === 'completed' && Boolean(room.report) && (room.tools || approved === room.members.length)
  const settled = decisions(room), remaining = unresolved(room), cited = sources(room)

  function record(item: RecordItem) {
    const { motion, topic: about } = item
    return <li key={item.key}>
      {item.title && <strong>{item.title}</strong>}
      <p className="cr-prose">{item.text}</p>
      <div className="cr-topic-links">
        {item.status && <Badge tone={item.tone}>{item.status}</Badge>}
        {motion && <button type="button" className="cr-ref" onClick={() => proposal(motion)}><Icon name="proposal"/>{labels.get(motion)}<Icon name="arrow"/></button>}
        {about && <button type="button" className="cr-ref" onClick={() => topic(about)}><Icon name="topics"/>View topic<Icon name="arrow"/></button>}
      </div>
    </li>
  }

  return <article className="cr-inspector-section cr-owner" aria-labelledby="cr-owner-title">
    <div className="cr-inspector-title"><h2 id="cr-owner-title">Owner report</h2><Badge tone={roomTone(room.status)}>{roomStatus[room.status]}</Badge></div>
    {issue && <p role="status" className="cr-status-callout cr-prose">{issue.kind === 'decline' && `${person(issue.by)}: `}{issue.text}</p>}
    {room.report ? <Markdown text={room.report}/> : <>
      <p className="cr-field-note">{isArchived(room.status) ? 'No final report was saved for this conference.' : room.tools ? 'No final report yet. The Facilitator writes it once every topic is settled.' : 'No final report yet. It appears here once the agents have reviewed it.'}</p>
      {room.draft && <details><summary>Draft, not final</summary><Markdown text={room.draft}/></details>}
    </>}
    {(room.report || room.draft) && <p className="cr-field-note">{room.tools ? 'Written by the Facilitator. The decisions, votes and sources come from the record.' : reviews.length ? `${reviewed}.` : 'No agent reviews are on record.'}</p>}
    {settled.length + remaining.length + cited.length > 0 && <details className="cr-owner-record" open={!complete}>
      <summary>{complete ? 'Exact decisions and sources, linked' : 'Decisions, open issues and sources'}</summary>
      {settled.length > 0 && <section aria-labelledby="cr-owner-decisions"><h3 id="cr-owner-decisions">Decisions</h3><ul className="cr-record">{settled.map(record)}</ul></section>}
      {remaining.length > 0 && <section aria-labelledby="cr-owner-unresolved"><h3 id="cr-owner-unresolved">Unresolved</h3><ul className="cr-record">{remaining.map(item => record(item.by ? { ...item, title: `${person(item.by)} did not approve the ${room.report ? 'report' : 'draft'}` } : item))}</ul></section>}
      {cited.length > 0 && <section aria-labelledby="cr-owner-sources"><h3 id="cr-owner-sources">Sources</h3><ul className="cr-sources">{cited.map(value => <li key={value}><Reference value={value} entries={room.entries} open={entry}/></li>)}</ul></section>}
    </details>}
  </article>
}
