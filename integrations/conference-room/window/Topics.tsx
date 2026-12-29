import { useLayoutEffect } from 'react'
import type { Entry, Room, Topic } from '../contract.ts'
import { motionSupersededReason, topicChannelField, type ArtifactGap } from '../report-synthesis.ts'
import { Avatar, Badge, Empty, Icon, Reference } from './Elements.tsx'
import { agendaConcerns, agendaRevealed, coveringTopics, reportAudit, topicOutcome, topicProgress, topicQuestions, topicStatus, topicTone, type Submission } from './agenda.ts'
import { motionTone } from './model.ts'

interface Links {
  person: (id: string) => string
  labels: ReadonlyMap<string, string>
  proposal: (id: string) => void
  topic: (id: string) => void
  entry: (id: string) => void
}

function TopicCard({ room, topic, messages, gaps, links }: { room: Room; topic: Topic; messages: readonly Entry[]; gaps: readonly ArtifactGap[]; links: Links }) {
  const motions = room.motions.filter(motion => motion.topic === topic.id)
  const said = messages.filter(message => message.topic === topic.id)
  const questions = topicQuestions(room, topic)
  const evidence = topic.evidence ?? []
  const channel = topicChannelField(topic)
  const artifactGaps = gaps.filter(gap => gap.kind !== 'no_approved_decision')
  return <li className="cr-topic" id={`cr-topic-${topic.id}`} tabIndex={-1}>
    <div className="cr-topic-head">
      <h4>{topic.title}</h4>
      <div className="cr-topic-links">
        {channel && <Badge tone="quiet">{channel}</Badge>}
        {artifactGaps.length > 0 && <Badge tone="warn">{artifactGaps.some(g => g.unanimous) ? 'Unanimous · artifact gap' : 'Artifact gap'}</Badge>}
        <Badge tone={topicTone(topic.status)}>{topicStatus[topic.status]}</Badge>
      </div>
    </div>
    <p className="cr-field-note">Led by {links.person(topic.owner)}</p>
    {topic.summary && !topic.outcome && <p className="cr-prose">{topic.summary}</p>}
    {artifactGaps.map((gap, index) => <p key={`${gap.kind}-${index}`} role="status" className="cr-status-callout cr-prose">{gap.detail}</p>)}
    {topic.outcome && <p className="cr-prose cr-outcome">{topicOutcome(topic)}</p>}
    {(motions.length > 0 || said.length > 0) && <div className="cr-topic-links">
      {motions.map(motion => {
        const supersededAfterGuidance = motion.status === 'superseded' && Boolean(motionSupersededReason(motion))
        return <button type="button" key={motion.id} className="cr-ref" onClick={() => links.proposal(motion.id)}>
          <Icon name="proposal"/>{links.labels.get(motion.id)}
          <Badge tone={supersededAfterGuidance ? 'warn' : motionTone(motion.status)}>{supersededAfterGuidance ? 'superseded after guidance' : motion.status}</Badge>
        </button>
      })}
      {said[0] && <button type="button" className="cr-ref" onClick={() => links.entry(said[0]!.id)}><Icon name="chat"/>{said.length} {said.length === 1 ? 'message' : 'messages'}</button>}
    </div>}
    {(questions.length > 0 || evidence.length > 0) && <details><summary>Questions and evidence</summary>
      {questions.length > 0 && <ul>{questions.map(question => <li key={question.id}><strong>{links.person(question.by)}: </strong>{question.question}</li>)}</ul>}
      {evidence.length > 0 && <div className="cr-ref-list"><strong>Evidence</strong><ul>{evidence.map((value, index) => <li key={index}><Reference value={value} entries={room.entries} open={links.entry}/></li>)}</ul></div>}
    </details>}
  </li>
}

function ConcernItem({ room, concern, added = false, links }: { room: Room; concern: Submission; added?: boolean; links: Links }) {
  const covered = coveringTopics(room, concern.id)
  return <li>
    <h4>{concern.question}</h4>
    {added && <p className="cr-field-note">Added by {links.person(concern.by)}</p>}
    <div className="cr-topic-links">{covered.length ? covered.map(topic => <button type="button" key={topic.id} className="cr-ref" onClick={() => links.topic(topic.id)}>Covered by {topic.title}<Icon name="arrow"/></button>) : <Badge tone="warn">Not on the agenda</Badge>}</div>
    {concern.position && <dl>
      <dt>Position</dt><dd className="cr-prose">{concern.position}</dd>
      <dt>Objection</dt><dd className="cr-prose">{concern.challenge}</dd>
      <dt>Would change it</dt><dd className="cr-prose">{concern.change}</dd>
      {concern.evidence.length > 0 && <><dt>Evidence</dt><dd><ul>{concern.evidence.map((value, index) => <li key={index}><Reference value={value} entries={room.entries} open={links.entry}/></li>)}</ul></dd></>}
    </dl>}
  </li>
}

function Dossiers({ room, links }: { room: Room; links: Links }) {
  const { own, added } = agendaConcerns(room)
  return <>
    <h3>{room.tools ? 'Openings and concerns' : 'Independent agendas'}</h3>
    <p className="cr-inspector-note">{room.tools ? 'What each agent brought to the room.' : 'Written before the agents saw each other’s work.'}</p>
    <ul className="cr-dossiers">{room.members.map(member => {
      const concerns = own.filter(item => item.by === member.id)
      const covered = concerns.filter(item => coveringTopics(room, item.id).length > 0).length
      return <li key={member.id}><details className="cr-dossier">
        <summary><span className="cr-dossier-head"><Avatar id={member.id} name={member.name}/><span><strong>{member.name}</strong><small>{member.dossier ? `${concerns.length} ${concerns.length === 1 ? 'concern' : 'concerns'} · ${covered} on the agenda` : room.tools ? 'Not joined yet' : 'No agenda on record'}</small></span></span></summary>
        {member.dossier && <>
          {member.dossier.inspected !== undefined && <p className="cr-field-note">{member.dossier.inspected} source records reviewed</p>}
          <p className="cr-prose">{member.dossier.findings}</p>
          <ol>{concerns.map(item => <ConcernItem key={item.id} room={room} concern={item} links={links}/>)}</ol>
        </>}
      </details></li>
    })}</ul>
    {added.length > 0 && <details className="cr-dossier"><summary><span className="cr-dossier-head"><span><strong>Added later</strong><small>{added.length} {added.length === 1 ? 'concern' : 'concerns'} raised after the agendas opened</small></span></span></summary>
      <ol>{added.map(item => <ConcernItem key={item.id} room={room} concern={item} added links={links}/>)}</ol>
    </details>}
  </>
}

/** The room's shared topics, then the agendas each agent wrote alone. Only a room without tools keeps both sealed until everyone has joined. */
export function Topics({ room, messages, target, links }: { room: Room; messages: readonly Entry[]; target?: { id: string }; links: Links }) {
  useLayoutEffect(() => {
    if (!target) return
    const row = document.getElementById(`cr-topic-${target.id}`)
    row?.focus({ preventScroll: true })
    row?.scrollIntoView({ block: 'nearest' })
  }, [target])
  const topics = room.topics ?? []
  if (!agendaRevealed(room)) return <div className="cr-inspector-section">
    <div className="cr-inspector-title"><h2>Topics</h2></div>
    {room.tools ? <Empty icon="topics" title="No openings yet">Each agent’s opening and concerns appear here as soon as it joins.</Empty>
      : <Empty icon="topics" title="Agendas are sealed">Each agent writes an agenda alone. They open together once everyone joins.</Empty>}
  </div>
  const { settled, total, blocked, deferred } = topicProgress(room)
  const audit = reportAudit(room)
  const gapsByTopic = new Map(audit.topics.map(ts => [ts.topic.id, ts.gaps]))
  return <div className="cr-inspector-section cr-topics">
    <div className="cr-inspector-title"><h2>Topics</h2>{total > 0 && <span>{settled} of {total} settled{blocked > 0 && ` · ${blocked} blocked`}{deferred > 0 && ` · ${deferred} deferred`}</span>}</div>
    {total > 0 ? <>
      <progress className="cr-progress" aria-label="Topics settled" max={total} value={settled}/>
      <ul className="cr-topic-list">{topics.map(topic => <TopicCard key={topic.id} room={room} topic={topic} messages={messages} gaps={gapsByTopic.get(topic.id) ?? []} links={links}/>)}</ul>
    </> : <Empty icon="topics" title="No topics yet">{room.tools ? 'The Facilitator sets the topics once everyone has joined.' : 'The room’s shared topics appear here once the agents combine their agendas.'}</Empty>}
    <Dossiers room={room} links={links}/>
  </div>
}
