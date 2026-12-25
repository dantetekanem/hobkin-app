import { useMemo } from 'react'
import type { LiveSummary, Room } from '../contract.ts'
import { buildSummaryFeed, itemSummaryText, resolveRightNow } from '../live-summary-model.ts'
import { Avatar, Badge, Empty, Icon } from './Elements.tsx'
import { clockTime, facilitating, interruption, isArchived, shortDate } from './model.ts'

const dateTime = (time: number) => new Date(time).toISOString()

export function LiveSummaryPanel({ room, liveSummary, active, connected, labels, person, jump, inspectTopic, inspectProposal }: {
  room: Room
  liveSummary?: LiveSummary
  active: ReadonlyMap<string, string>
  connected: boolean
  labels: ReadonlyMap<string, string>
  person: (id: string) => string
  jump: (entryId: string) => void
  inspectTopic: (topicId: string) => void
  inspectProposal: (motionId: string) => void
}) {
  const issue = interruption(room)
  const facilitator = facilitating(room, connected)
  const rightNow = useMemo(
    () => resolveRightNow(room, liveSummary, labels, issue?.text),
    [room, liveSummary, labels, issue?.text],
  )
  // Top to bottom starting from the latest message.
  const latestFirst = useMemo(() => buildSummaryFeed(room, labels).reverse(), [room, labels])
  const live = connected && !isArchived(room.status) && room.status !== 'expired'
  const workingMembers = useMemo(
    () => room.members.filter(member => active.has(member.id)),
    [room.members, active],
  )
  const working = Boolean(facilitator) || workingMembers.length > 0

  return <div className="cr-inspector-section cr-live">
    <section className="cr-live-now" data-live={live} aria-labelledby="cr-live-now-title">
      <div className="cr-live-now-head">
        <span className="cr-eyebrow" id="cr-live-now-title">{live && <i aria-hidden="true"/>}Right now</span>
        <div className="cr-live-now-meta">
          {liveSummary?.updating && <span className="cr-live-updating" role="status">Updating…</span>}
          <Badge tone={rightNow.stageTone} dot={live && working}>{rightNow.stage}</Badge>
        </div>
      </div>

      {(rightNow.topic || rightNow.motion) && <div className="cr-live-focus">
        {rightNow.topic && <button type="button" className="cr-link cr-live-topic" onClick={() => inspectTopic(rightNow.topic!.id)}>
          {rightNow.topic.title}
        </button>}
        {rightNow.motion && <button type="button" className="cr-ref" onClick={() => inspectProposal(rightNow.motion!.id)}>
          <Icon name="proposal"/>{rightNow.motion.label}
          {rightNow.motion.status === 'voting' ? ` · ${rightNow.motion.votes}/${rightNow.motion.total}` : ''}
        </button>}
      </div>}

      <p className="cr-live-now-text">{rightNow.text}</p>

      {working && <div className="cr-live-working" role="status">
        {facilitator && <span data-working="true"><strong>Facilitator</strong> {facilitator}…</span>}
        {workingMembers.map(member => <span key={member.id} data-working="true">
          <Avatar id={member.id} name={member.name} working size={16}/>
          <strong>{member.name}</strong> {active.get(member.id)}
        </span>)}
      </div>}

      {rightNow.totalTopics > 0 && <div className="cr-live-progress">
        <progress className="cr-progress" aria-label="Topics settled" max={rightNow.totalTopics} value={rightNow.settled}/>
        <span>{rightNow.settled} of {rightNow.totalTopics} topics settled</span>
      </div>}
    </section>

    <section className="cr-live-feed" aria-labelledby="cr-live-feed-title">
      <div className="cr-inspector-title cr-live-feed-head">
        <h2 id="cr-live-feed-title">Latest first</h2>
        <span>{latestFirst.length} {latestFirst.length === 1 ? 'update' : 'updates'}</span>
      </div>

      {latestFirst.length > 0 ? <ol className="cr-live-list">
        {latestFirst.map((item, index) => {
          const speaker = person(item.by)
          const text = itemSummaryText(item, liveSummary)
          return <li key={item.id}>
            <button
              type="button"
              className="cr-live-item"
              data-latest={index === 0 && !isArchived(room.status) ? 'true' : undefined}
              onClick={() => jump(item.id)}
            >
              <span className="cr-live-item-meta">
                <strong>{speaker}</strong>
                {item.tag && <Badge tone={item.tagTone}>{item.tag}</Badge>}
                {item.topic && <span className="cr-live-item-topic">{item.topic}</span>}
                <time title={shortDate.format(item.at)} dateTime={dateTime(item.at)}>{clockTime.format(item.at)}</time>
              </span>
              <span className="cr-live-item-text">{text}</span>
            </button>
          </li>
        })}
      </ol> : <Empty icon="chat" title="No updates yet">
        Short summaries of each turn will appear here, newest at the top.
      </Empty>}
    </section>
  </div>
}
