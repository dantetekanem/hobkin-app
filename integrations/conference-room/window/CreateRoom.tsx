import { useEffect, useRef, useState } from 'react'
import type { Candidate, CreateRoom, Invite } from '../contract.ts'
import {
  ACTIVISM_OPTIONS,
  COUNTER_PROPOSAL_OPTIONS,
  DEBATE_PRESET_OPTIONS,
  DEFAULT_DEBATE_CONFIG,
  MAX_DISCUSSION_ROUNDS,
  MAX_REVISIONS,
  MAX_STEERING_NOTE_CHARS,
  MIN_DISCUSSION_ROUNDS,
  MIN_REVISIONS,
  POSTURE_OPTIONS,
  RUBBER_STAMP_OPTIONS,
  VOTING_THRESHOLD_OPTIONS,
  detectPreset,
  presetConfig,
  votingRuleBadge,
  type DebateConfig,
  type DebatePosture,
} from '../debate-config.ts'
import { Avatar, Badge, Empty, Icon } from './Elements.tsx'
import { buildInvites, displayError, engineName, maxDurationMinutes, validMinutes } from './model.ts'

const ROUND_OPTIONS = Array.from({ length: MAX_DISCUSSION_ROUNDS - MIN_DISCUSSION_ROUNDS + 1 }, (_, i) => MIN_DISCUSSION_ROUNDS + i)
const REVISION_OPTIONS = Array.from({ length: MAX_REVISIONS - MIN_REVISIONS + 1 }, (_, i) => MIN_REVISIONS + i)

function ChoicePills<Value extends string>({
  label,
  value,
  options,
  onSelect,
}: {
  label: string
  value: Value
  options: readonly { value: Value; label: string }[]
  onSelect: (value: Value) => void
}) {
  return <div className="cr-segmented" role="radiogroup" aria-label={label}>
    {options.map(option => <button
      key={option.value}
      type="button"
      role="radio"
      aria-checked={option.value === value}
      onClick={() => onSelect(option.value)}
    >{option.label}</button>)}
  </div>
}

export function CreateConference({ agents, defaults, back, connected, submit }: {
  agents: readonly Candidate[]; defaults?: DebateConfig; back: () => void; connected: boolean; submit: (input: CreateRoom) => Promise<void>
}) {
  const [title, setTitle] = useState('')
  const [goal, setGoal] = useState('')
  const [outcomes, setOutcomes] = useState('')
  const outputs = Array.from(new Set(outcomes.split('\n').map(line => line.trim()).filter(Boolean)))
  const validOutputs = outputs.length <= 20 && outputs.every(line => [...line].length <= 400)
  const projects = Array.from(new Set(agents.map(agent => agent.project).filter(Boolean))).sort()
  const [project, setProject] = useState('')
  const [minutes, setMinutes] = useState('180')
  const [reportOnly, setReportOnly] = useState(false)
  const [debate, setDebate] = useState<DebateConfig>(() => ({ ...(defaults ?? DEFAULT_DEBATE_CONFIG) }))
  const touchedDebate = useRef(false)
  useEffect(() => {
    if (!touchedDebate.current && defaults) setDebate({ ...defaults })
  }, [defaults])

  const [selected, setSelected] = useState<Invite[]>([])
  const [pending, setPending] = useState(false)
  const running = useRef(false)
  const [error, setError] = useState<string>()
  const invites = buildInvites(agents, selected)
  const valid = Boolean(validOutputs && title.trim() && goal.trim() && invites && validMinutes(Number(minutes)) && (!project.trim() || project.trim().startsWith('/')))
  const draft = (id: string, field: 'role' | 'agenda', value: string) => setSelected(existing => existing.map(invite => invite.id === id ? { ...invite, [field]: value } : invite))
  const patchDebate = (patch: Partial<DebateConfig>) => {
    touchedDebate.current = true
    setDebate(existing => ({ ...existing, ...patch }))
  }
  const applyPreset = (preset: DebatePosture) => {
    touchedDebate.current = true
    setDebate(existing => presetConfig(preset, existing.steeringNote))
  }
  const preset = detectPreset(debate)
  const presetInfo = DEBATE_PRESET_OPTIONS.find(item => item.value === (preset === 'custom' ? debate.posture : preset))

  async function start() {
    if (!connected || !valid || !invites || running.current) return
    running.current = true
    setPending(true)
    setError(undefined)
    try { await submit({ title: title.trim(), goal: goal.trim(), project: project.trim(), minutes: Number(minutes), invites, web: false,
      ...(touchedDebate.current && { debate: { ...debate, steeringNote: debate.steeringNote.trim() } }),
      ...(reportOnly && { reportOnly }), ...(outputs.length > 0 && { outputs }) }) }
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
          <span className="cr-field-note">The report answers each line. Agents also bring their own concerns.</span>
        </label>
        {!validOutputs && <p role="alert" className="cr-inline-alert">Use up to 20 outcomes of 400 characters each.</p>}
        <label className="cr-field">Folder (optional)
          <input list="cr-projects" maxLength={4096} value={project} onChange={event => setProject(event.currentTarget.value)} placeholder="Any topic, no folder"/>
          <datalist id="cr-projects">{projects.map(value => <option key={value} value={value}/>)}</datalist>
          <span className="cr-field-note">Where the files under discussion are. Agents from any folder can join.</span>
        </label>
        <label className="cr-field">Duration<span className="cr-input-unit"><input type="number" min={1} max={maxDurationMinutes} step={1} value={minutes} onChange={event => setMinutes(event.currentTarget.value)} required/><span>minutes</span></span></label>

        <div className="cr-debate-section">
          <div className="cr-debate-head">
            <span className="cr-field-label">Debate style</span>
            {preset === 'custom' && <Badge tone="accent">Custom</Badge>}
          </div>
          <ChoicePills
            label="Debate preset"
            value={preset === 'custom' ? debate.posture : preset}
            options={DEBATE_PRESET_OPTIONS.map(({ value, label }) => ({ value, label }))}
            onSelect={applyPreset}
          />
          {presetInfo && <p className="cr-field-note">{presetInfo.summary}</p>}

          <details className="cr-debate-tune">
            <summary>Tune debate parameters · {debate.discussionRounds} floor {debate.discussionRounds === 1 ? 'round' : 'rounds'} · {votingRuleBadge(debate.votingThreshold)}</summary>
            <div className="cr-debate-grid">
              <div className="cr-field">
                <span>Agent posture</span>
                <ChoicePills label="Agent posture" value={debate.posture} options={POSTURE_OPTIONS} onSelect={posture => patchDebate({ posture })}/>
              </div>
              <div className="cr-field">
                <span>Floor rounds per topic</span>
                <ChoicePills label="Floor rounds per topic" value={String(debate.discussionRounds)} options={ROUND_OPTIONS.map(n => ({ value: String(n), label: String(n) }))} onSelect={v => patchDebate({ discussionRounds: Number(v) })}/>
              </div>
              <div className="cr-field">
                <span>Author revisions</span>
                <ChoicePills label="Author revisions" value={String(debate.maxRevisions)} options={REVISION_OPTIONS.map(n => ({ value: String(n), label: String(n) }))} onSelect={v => patchDebate({ maxRevisions: Number(v) })}/>
              </div>
              <div className="cr-field">
                <span>Counter-proposals</span>
                <ChoicePills label="Counter-proposals" value={debate.counterProposals} options={COUNTER_PROPOSAL_OPTIONS.map(({ value, label }) => ({ value, label }))} onSelect={counterProposals => patchDebate({ counterProposals })}/>
              </div>
              <div className="cr-field">
                <span>Anti-rubber-stamp</span>
                <ChoicePills label="Anti-rubber-stamp" value={debate.rubberStampCheck} options={RUBBER_STAMP_OPTIONS.map(({ value, label }) => ({ value, label }))} onSelect={rubberStampCheck => patchDebate({ rubberStampCheck })}/>
              </div>
              <div className="cr-field">
                <span>Facilitator activism</span>
                <ChoicePills label="Facilitator activism" value={debate.facilitatorActivism} options={ACTIVISM_OPTIONS.map(({ value, label }) => ({ value, label }))} onSelect={facilitatorActivism => patchDebate({ facilitatorActivism })}/>
              </div>
              <div className="cr-field">
                <span>Voting rule</span>
                <ChoicePills label="Voting rule" value={debate.votingThreshold} options={VOTING_THRESHOLD_OPTIONS.map(({ value, label }) => ({ value, label }))} onSelect={votingThreshold => patchDebate({ votingThreshold })}/>
              </div>
              <label className="cr-field">Steering note (optional)
                <textarea rows={2} maxLength={MAX_STEERING_NOTE_CHARS} value={debate.steeringNote} onChange={event => patchDebate({ steeringNote: event.currentTarget.value })} placeholder="Extra guidance for how this room should weigh tradeoffs"/>
              </label>
              <button type="button" className="cr-link" onClick={() => { touchedDebate.current = false; setDebate({ ...(defaults ?? DEFAULT_DEBATE_CONFIG) }) }}>Reset to Settings defaults</button>
            </div>
          </details>
        </div>

        <label className="cr-web-option"><input type="checkbox" checked={reportOnly} onChange={event => setReportOnly(event.currentTarget.checked)}/><Icon name="proposal"/><span><strong>Report only</strong><small>The conference ends with a report and suggests no follow-up work.</small></span></label>
      </section>
      <section className="cr-panel cr-workshop-panel" aria-labelledby="cr-seats-heading">
        <div className="cr-panel-title"><span className="cr-part-number">02</span><h2 id="cr-seats-heading">Participants</h2><Badge tone={selected.length >= 3 ? 'ok' : 'quiet'}>{selected.length} / 10 selected</Badge></div>
        <p className="cr-field-note">Select 3–10 agents. Set a role and agenda for each. They keep their chats and tools, and discuss without changing anything.</p>
        {agents.length ? <ul className="cr-candidates">{agents.map(agent => {
          const invite = selected.find(item => item.id === agent.id)
          return <li className="cr-candidate" key={agent.id} data-selected={Boolean(invite)}>
            <label className="cr-candidate-label"><input type="checkbox" checked={Boolean(invite)} disabled={!invite && selected.length >= 10} onChange={event => {
              if (event.currentTarget.checked) setSelected(items => items.length < 10 ? [...items, { id: agent.id, role: '', agenda: '' }] : items)
              else setSelected(items => items.filter(item => item.id !== agent.id))
            }}/><Avatar name={agent.name} id={agent.id}/><span className="cr-candidate-name"><strong>{agent.name}</strong><small>{agent.model || engineName[agent.engine]}{agent.effort ? ` · ${agent.effort}` : ''}{agent.state === 'working' && ' · Busy, joins when free'}</small></span></label>
            {invite && <div className="cr-invite-detail">
              <label className="cr-field">Role <input maxLength={120} aria-label={`${agent.name} role`} value={invite.role} placeholder="e.g. Reviewer" required onChange={event => draft(agent.id, 'role', event.currentTarget.value)}/></label>
              <label className="cr-field">Agenda <textarea maxLength={1600} aria-label={`${agent.name} agenda`} value={invite.agenda} placeholder="What should this agent investigate?" rows={2} required onChange={event => draft(agent.id, 'agenda', event.currentTarget.value)}/></label>
            </div>}
          </li>
        })}</ul> : <Empty icon="users" title="No agents available">Start a durable agent first, then invite it here.</Empty>}
        {agents.length > 0 && agents.length < 3 && <p className="cr-inline-alert">At least three agents are needed.</p>}
        {selected.some(invite => !agents.some(agent => agent.id === invite.id)) && <p className="cr-inline-alert">A selected agent is no longer available. <button type="button" className="cr-link" onClick={() => setSelected(items => items.filter(invite => agents.some(agent => agent.id === invite.id)))}>Remove unavailable selections</button></p>}
      </section>
    </fieldset>
    <footer className="cr-workshop-foot">
      <div>{error ? <p role="alert" className="cr-inline-alert">{error}</p> : <p>{reportOnly ? 'You get a report, with no suggested follow-up work.' : 'You get a report with suggested next steps. Nothing starts until you ask an agent to do it.'}</p>}</div>
      <button type="button" className="cr-button cr-button--primary" disabled={!connected || !valid || pending} onClick={() => void start()}>{pending ? 'Sending invitations…' : 'Start conference'}<Icon name="arrow"/></button>
    </footer>
  </div></div>
}
