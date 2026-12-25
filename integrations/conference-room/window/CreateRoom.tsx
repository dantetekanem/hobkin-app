import { useRef, useState } from 'react'
import type { Candidate, CreateRoom, Invite } from '../contract.ts'
import { Avatar, Badge, Empty, Icon } from './Elements.tsx'
import { buildInvites, displayError, maxDurationMinutes, validMinutes } from './model.ts'

export function CreateConference({ agents, back, connected, submit }: {
  agents: readonly Candidate[]; back: () => void; connected: boolean; submit: (input: CreateRoom) => Promise<void>
}) {
  const [title, setTitle] = useState('')
  const [goal, setGoal] = useState('')
  const [outcomes, setOutcomes] = useState('')
  const [requireSources, setRequireSources] = useState(false)
  const outputs = Array.from(new Set(outcomes.split('\n').map(line => line.trim()).filter(Boolean)))
  const validOutputs = outputs.length <= 20 && outputs.every(line => [...line].length <= 400)
  const projects = Array.from(new Set(agents.map(agent => agent.project).filter(Boolean))).sort()
  const [project, setProject] = useState('')
  const [minutes, setMinutes] = useState('180')
  const [web, setWeb] = useState(false)
  const [isolated, setIsolated] = useState(false)
  const [reportOnly, setReportOnly] = useState(false)
  const [selected, setSelected] = useState<Invite[]>([])
  const [pending, setPending] = useState(false)
  const running = useRef(false)
  const [error, setError] = useState<string>()
  const invites = buildInvites(agents, selected)
  const valid = Boolean(validOutputs && (!requireSources || project.trim()) && title.trim() && goal.trim() && invites && validMinutes(Number(minutes)) && (!project.trim() || project.trim().startsWith('/')))
  const draft = (id: string, field: 'role' | 'agenda', value: string) => setSelected(existing => existing.map(invite => invite.id === id ? { ...invite, [field]: value } : invite))

  async function start() {
    if (!connected || !valid || !invites || running.current) return
    running.current = true
    setPending(true)
    setError(undefined)
    try { await submit({ title: title.trim(), goal: goal.trim(), project: project.trim(), minutes: Number(minutes), invites, web,
      ...((isolated || requireSources) && { isolated: true }), ...(reportOnly && { reportOnly }),
      ...(requireSources && { requireSources }), ...(outputs.length > 0 && { outputs }) }) }
    catch (cause) { setError(displayError(cause)) }
    finally { running.current = false; setPending(false) }
  }

  return <div className="cr-scroll scroll-quiet"><div className="cr-column cr-workshop">
    <button className="cr-button cr-button--plain" type="button" onClick={back} disabled={pending}><Icon name="back"/> Room history</button>
    <header className="cr-workshop-head"><span className="cr-eyebrow"><i/> Set up a room</span><h1>New conference</h1><p>Give the room one goal and seat agents with different roles.</p></header>
    <fieldset className="cr-workshop-grid" disabled={pending}>
      <section className="cr-panel cr-workshop-panel" aria-labelledby="cr-brief-heading">
        <div className="cr-panel-title"><span className="cr-part-number">01</span><h2 id="cr-brief-heading">Conference brief</h2></div>
        <label className="cr-field">Title <input maxLength={160} value={title} onChange={event => setTitle(event.currentTarget.value)} placeholder="e.g. Q3 release readiness" required/></label>
        <label className="cr-field">Goal <textarea maxLength={2000} value={goal} onChange={event => setGoal(event.currentTarget.value)} placeholder="What question should the room answer?" required rows={4}/></label>
        <label className="cr-field">Required outcomes (optional)
          <textarea rows={2} value={outcomes} onChange={event => setOutcomes(event.currentTarget.value)} aria-invalid={!validOutputs} placeholder="One question or deliverable per line"/>
          <span className="cr-field-note">Each line gets a separate discussion. Agents also bring their own questions.</span>
        </label>
        {!validOutputs && <p role="alert" className="cr-inline-alert">Use up to 20 outcomes of 400 characters each.</p>}
        <label className="cr-field">Research folder {requireSources ? '(required)' : '(optional)'}
          <input list="cr-projects" maxLength={4096} value={project} onChange={event => setProject(event.currentTarget.value)} placeholder="No files · discuss any topic"/>
          <datalist id="cr-projects">{projects.map(value => <option key={value} value={value}/>)}</datalist>
          <span className="cr-field-note">Choose a folder or enter a full project path. Anyone can join, regardless of their chat folder.</span>
        </label>
        <label className="cr-field">Duration<span className="cr-input-unit"><input type="number" min={1} max={maxDurationMinutes} step={1} value={minutes} onChange={event => setMinutes(event.currentTarget.value)} required/><span>minutes</span></span></label>
        <label className="cr-web-option"><input type="checkbox" checked={web} onChange={event => setWeb(event.currentTarget.checked)}/><Icon name="globe"/><span><strong>Allow web access</strong><small>Agents may use web sources for this conference.</small></span></label>
        <label className="cr-web-option"><input type="checkbox" checked={requireSources} onChange={event => setRequireSources(event.currentTarget.checked)}/><Icon name="notebook"/><span><strong>Require database records</strong><small>Use a preauthorized read-only source for this folder and these agents. If unavailable, no invitations are sent.</small></span></label>
        <label className="cr-web-option"><input type="checkbox" checked={isolated || requireSources} disabled={requireSources} onChange={event => setIsolated(event.currentTarget.checked)}/><Icon name="notebook"/><span><strong>{requireSources ? 'Isolated research' : 'Fresh research'}</strong><small>{requireSources ? 'An owner-approved brief lets each agent present its completed research instead of starting over. No other history is shared.' : 'Agents start without their earlier conversations or this project’s notebook.'}</small></span></label>
        <label className="cr-web-option"><input type="checkbox" checked={reportOnly} onChange={event => setReportOnly(event.currentTarget.checked)}/><Icon name="proposal"/><span><strong>Report only</strong><small>The conference ends with a report. No agent takes a follow-up turn.</small></span></label>
      </section>
      <section className="cr-panel cr-workshop-panel" aria-labelledby="cr-seats-heading">
        <div className="cr-panel-title"><span className="cr-part-number">02</span><h2 id="cr-seats-heading">Participants</h2><Badge tone={selected.length >= 3 ? 'ok' : 'quiet'}>{selected.length} / 10 selected</Badge></div>
        <p className="cr-field-note">Select 3–10 eligible agents. Set a role and agenda for each.</p>
        {agents.length ? <ul className="cr-candidates">{agents.map(agent => {
          const invite = selected.find(item => item.id === agent.id)
          return <li className="cr-candidate" key={agent.id} data-selected={Boolean(invite)}>
            <label className="cr-candidate-label"><input type="checkbox" checked={Boolean(invite)} disabled={!invite && selected.length >= 10} onChange={event => {
              if (event.currentTarget.checked) setSelected(items => items.length < 10 ? [...items, { id: agent.id, role: '', agenda: '' }] : items)
              else setSelected(items => items.filter(item => item.id !== agent.id))
            }}/><Avatar name={agent.name} id={agent.id}/><span className="cr-candidate-name"><strong>{agent.name}</strong><small>{agent.model || (agent.engine === 'pi' ? 'Pi' : 'Claude Code')}{agent.effort ? ` · ${agent.effort}` : ''}</small></span></label>
            {invite && <div className="cr-invite-detail">
              <label className="cr-field">Role <input maxLength={120} aria-label={`${agent.name} role`} value={invite.role} placeholder="e.g. Reviewer" required onChange={event => draft(agent.id, 'role', event.currentTarget.value)}/></label>
              <label className="cr-field">Agenda <textarea maxLength={1600} aria-label={`${agent.name} agenda`} value={invite.agenda} placeholder="What should this agent investigate?" rows={2} required onChange={event => draft(agent.id, 'agenda', event.currentTarget.value)}/></label>
            </div>}
          </li>
        })}</ul> : <Empty icon="users" title="No agents available">Agents appear here when they finish their current work.</Empty>}
        {agents.length > 0 && agents.length < 3 && <p className="cr-inline-alert">At least three waiting agents are needed.</p>}
        {selected.some(invite => !agents.some(agent => agent.id === invite.id)) && <p className="cr-inline-alert">A selected agent is no longer available. <button type="button" className="cr-link" onClick={() => setSelected(items => items.filter(invite => agents.some(agent => agent.id === invite.id)))}>Remove unavailable selections</button></p>}
      </section>
    </fieldset>
    <footer className="cr-workshop-foot">
      <div>{error ? <p role="alert" className="cr-inline-alert">{error}</p> : <p>{reportOnly ? 'You get a report. Nothing continues in the agents’ own chats.' : 'After the conference, agents can resume work you’ve already approved in their own chats.'}</p>}</div>
      <button type="button" className="cr-button cr-button--primary" disabled={!connected || !valid || pending} onClick={() => void start()}>{pending ? 'Sending invitations…' : 'Start conference'}<Icon name="arrow"/></button>
    </footer>
  </div></div>
}
