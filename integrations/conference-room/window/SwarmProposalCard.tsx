import { useId, useRef, useState } from 'react'
import { notInvited, type SwarmExcludedAgent, type SwarmProposal, type SwarmProposalParticipant } from '../contract.ts'
import { Avatar, Badge, Icon } from './Elements.tsx'
import { displayError } from './model.ts'

const sessionName = { pi: 'Pi session', claude: 'Claude session' } as const
const count = (total: number, one: string) => `${total} ${one}${total === 1 ? '' : 's'}`
/** About three lines of a card. Longer work opens in place. */
const brief = 260

function Work({ text }: { text: string }) {
  const words = text.trim()
  if (!words) return <p className="cr-field-note">It left no summary of its work.</p>
  if (words.length <= brief) return <p className="cr-prose">{words}</p>
  return <details className="cr-swarm-work"><summary><span className="cr-prose">{words}</span></summary></details>
}

function Participant({ agent }: { agent: SwarmProposalParticipant }) {
  const files = agent.changedPaths ?? []
  return <li className="cr-swarm-agent">
    <Avatar name={agent.name}/>
    <div>
      <div className="cr-swarm-agent-head"><strong>{agent.name}</strong><span>{[agent.model, agent.effort].filter(Boolean).join(' · ')}</span><Badge tone="ok">{sessionName[agent.sessionKind]}</Badge></div>
      <dl>
        <div><dt>Did</dt><dd><Work text={agent.summary}/>
          {files.length > 0 && <details className="cr-swarm-files"><summary>{count(files.length, 'file')} changed</summary><ul>{files.map(path => <li key={path}>{path}</li>)}</ul></details>}
        </dd></div>
        <div><dt>Role</dt><dd>{agent.role}</dd></div>
        <div><dt>Agenda</dt><dd className="cr-prose">{agent.agenda}</dd></div>
      </dl>
    </div>
  </li>
}

function Excluded({ title, agents }: { title: string; agents: SwarmExcludedAgent[] }) {
  return agents.length > 0 && <details className="cr-swarm-excluded">
    <summary>{title} <span className="cr-count">{agents.length}</span></summary>
    <ul>{agents.map(agent => <li key={agent.key}><strong>{agent.name}</strong> {agent.reason}</li>)}</ul>
  </details>
}

/** One conference an agent asked for. Only the user's press here brings its agents back. */
export function SwarmProposalCard({ proposal, by, connected, approve, dismiss }: {
  proposal: SwarmProposal; by: string; connected: boolean; approve: () => Promise<void>; dismiss: () => Promise<void>
}) {
  const heading = useId()
  const busy = useRef(false)
  const [pending, setPending] = useState<'approve' | 'dismiss'>()
  const [error, setError] = useState<string>()
  async function run(kind: 'approve' | 'dismiss') {
    if (busy.current || !connected) return
    busy.current = true
    setPending(kind)
    setError(undefined)
    try { await (kind === 'approve' ? approve() : dismiss()) }
    catch (cause) { setError(displayError(cause)) }
    finally { busy.current = false; setPending(undefined) }
  }
  const { participants, excluded, outputs } = proposal
  return <article className="cr-panel cr-swarm" aria-labelledby={heading}>
    <header>
      <span className="cr-eyebrow"><i/> Proposed by {by}</span>
      <h2 id={heading}>{proposal.title}</h2>
      <p className="cr-prose">{proposal.goal}</p>
      <div className="cr-room-facts">
        <span><Icon name="users"/>{count(participants.length, 'agent')}</span>
        <span><Icon name="clock"/>{count(proposal.minutes, 'minute')}</span>
        {proposal.reportOnly && <span><Icon name="proposal"/>Report only</span>}
        {proposal.project && <span>{proposal.project}</span>}
      </div>
    </header>
    {outputs.length > 0 && <section className="cr-swarm-outputs"><h3>Required outputs</h3><ul>{outputs.map(output => <li key={output}>{output}</li>)}</ul></section>}
    <section><h3>Restorable agents and their work</h3><ul className="cr-swarm-agents">{participants.map(agent => <Participant key={agent.key} agent={agent}/>)}</ul></section>
    <Excluded title="Not restorable (excluded)" agents={excluded.filter(agent => agent.reason !== notInvited)}/>
    <Excluded title="Restorable, not invited" agents={excluded.filter(agent => agent.reason === notInvited)}/>
    <footer>
      <button type="button" className="cr-button cr-button--primary" disabled={!connected || Boolean(pending)} onClick={() => void run('approve')}>{pending === 'approve' ? 'Restoring sessions…' : 'Approve & start conference'}</button>
      <button type="button" className="cr-button" disabled={!connected || Boolean(pending)} onClick={() => void run('dismiss')}>Dismiss</button>
    </footer>
    {error && <p className="cr-inline-alert" role="alert">{error}</p>}
  </article>
}
