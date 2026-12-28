import type { ConferenceAgents, RestoredSwarmAgent, RestrictedAgents, RestrictedGroup, SwarmCandidate } from '#host/integration-contract.ts'
import { notInvited } from './contract.ts'
import type { CreateRoom, DeleteRoom, OwnerAction, Room, RoomHeader, Screen, Seat, SeatAction, SwarmApproval, SwarmProposal, SwarmProposalInput, SwarmProposalParticipant, SystemAction } from './contract.ts'
import { mergeDebateConfig, type DebateConfig, type UpdateSettingsArgs } from './debate-config.ts'
import { facilitate } from './facilitator.ts'
import { afterReportBrief, moderate } from './moderator.ts'
import type { Sources } from './evidence-review.ts'
import { lstat, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { Library } from './research.ts'
import { PhoneConferences } from './phone.ts'
import { AgentActivity } from './agent-activity.ts'
import { LiveSummarizer } from './live-summary.ts'
import { ConferenceSettingsStore } from './settings.ts'
import { SwarmProposals } from './swarm-proposals.ts'

interface Store {
  create(input: CreateRoom, seats: Seat[]): Room
  list(): RoomHeader[]
  remove(request: DeleteRoom): Room
  snapshot?(id: string): Room | undefined
  replay?(visit: (room: Room) => void): void
  get(id: string): Room
  view(id: string, by: string): Room
  owner(id: string, action: OwnerAction): Room
  system(id: string, action: SystemAction): Room
  agent(id: string, by: string, action: SeatAction): Room
  close(): void
}
interface Services {
  readSources?(project:string, ids:string[], signal:AbortSignal):Promise<Sources|undefined>
  /** Where proposals are kept. Without it they end with this coordinator. */
  proposals?: SwarmProposals
  /** Saved default debate steering settings. Without it defaults stay in memory. */
  settings?: ConferenceSettingsStore
  /** Derived Fast-tier live sidebar summaries. Without it the window still renders instant deterministic digests. */
  summaries?: LiveSummarizer
  phoneChanged?(): void
  log?(line: string): void
}
/** Agents in their own chats with all their tools, or the older seats held on read-only branches. */
export type Access = { conference: ConferenceAgents } | RestrictedAgents
interface Session {
  /** The held seats of a read-only room. A room that uses tools holds nobody. */
  group?: RestrictedGroup
  /** A stopped run of a tool room, until its last turn has let go of its agent. */
  settling?: Promise<void>
  sources?: Sources
  preparedOpening?: RestrictedGroup['ask']
  handoff?: Promise<boolean>
  library?: Promise<Library>
  run?: AbortController
  timer?: ReturnType<typeof setTimeout>
  deadline?: number
  leaving?: Promise<void>
}
const ended = (room: RoomHeader) => room.status === 'cancelled' || room.status === 'completed'
const message = (e: unknown) => e instanceof Error ? e.message.slice(0, 280) : 'Discussion interrupted.'
const excerpt = (text: string) => text.length > 4000 ? text.slice(0, 4000) + '…' : text

/** An empty path is a room about no folder. */
async function projectFolder(folder: string) {
  if (!folder) return ''
  if (!isAbsolute(folder)) throw Error('Use a full project path.')
  const project = await realpath(folder).catch(() => '')
  if (!project || !(await stat(project)).isDirectory()) throw Error('That folder does not exist.')
  return project
}

/** The desktop owns the only mutation channel. The journal, not model output, owns the room's state. */
export class Coordinator {
  private store: Store
  private access: ConferenceAgents | RestrictedAgents
  private conference?: ConferenceAgents
  private seats?: RestrictedAgents
  private off: () => void
  private offSummary: () => void
  private sessions = new Map<string, Session>()
  private closed = false
  private signal = Promise.withResolvers<void>()
  private version = crypto.randomUUID()
  private problem?: { room: string; text: string }

  readonly activity = new AgentActivity()
  readonly phone: PhoneConferences
  private readonly changed: () => void
  private readonly services:Services
  private readonly lifetime=new AbortController()
  private reserving=0
  private readonly proposals: SwarmProposals
  private readonly settingsStore: ConferenceSettingsStore
  private readonly summaries: LiveSummarizer
  /** Proposals whose approval is running now. */
  private readonly approving = new Set<string>()

  constructor(store: Store, access: Access, changed: () => void = () => {}, services: Services = {}) {
    this.services=services
    this.proposals = services.proposals ?? new SwarmProposals()
    this.settingsStore = services.settings ?? new ConferenceSettingsStore()
    this.summaries = services.summaries ?? new LiveSummarizer({ log: services.log })
    this.changed = changed
    this.store = store
    if ('conference' in access) this.access = this.conference = access.conference
    else this.access = this.seats = access
    this.phone = new PhoneConferences(id => store.snapshot?.(id), id => this.summaries.get(id))
    this.offSummary = this.summaries.subscribe(() => { this.updated(); services.phoneChanged?.() })
    // Never replay a provider call after a crash. The durable host also drops its orphan reservations on open.
    for (const header of store.list()) if (!ended(header)) {
      const room = store.get(header.id)
      // A paused tool-mode room holds no agent and has no turn in flight; keep it resumable across restarts.
      if (this.conference && room.tools && room.status === 'stalled') {
        const session: Session = {}
        this.sessions.set(room.id, session)
        this.clock(room, session)
        this.summaries.notify(room)
        continue
      }
      // Cancellation is valid even if the clock expired while the app was closed.
      store.owner(header.id, {type:'cancel',confirm:true,restart:true})
    }
    store.replay?.(room => { this.activity.accept(room); this.phone.accept(room) })
    this.off = this.access.subscribe(() => this.updated())
  }

  /** The Settings switch must never double as an unconfirmed Stop button. */
  get hasSessions() { return this.reserving>0 || this.sessions.size > 0 }

  /** The durable agents that can be invited now. */
  candidates() { return this.access.list() }

  /** Current saved defaults for new conferences. */
  getSettings(): DebateConfig { return this.settingsStore.get() }

  /** Update saved defaults for new conferences and wake open windows. */
  updateSettings(args: UpdateSettingsArgs): DebateConfig {
    if (this.closed) throw Error('Conference Room is closed.')
    const next = this.settingsStore.update(args)
    this.updated()
    return next
  }

  /** Resume missing after-reports once the host is serving (idempotent per conference:<room> run ID). */
  start() {
    if (!this.conference?.hasReport) return
    for (const header of this.store.list()) {
      if (header.status !== 'completed') continue
      const room = this.store.get(header.id)
      if (!room.tools || !room.report) continue
      void this.conference.hasReport(room.id).then(exists => {
        if (!exists && !this.closed) void this.delegate(room, {})
      }).catch(() => {})
    }
  }

  private updated() {
    this.version = crypto.randomUUID()
    this.signal.resolve()
    this.signal = Promise.withResolvers<void>()
  }

  async watch({room, version}: {room?: string; version?: string}): Promise<Screen> {
    if (!this.closed && version === this.version) {
      // Long reads end on an event. A timeout also frees abandoned frame requests.
      const timeout = Promise.withResolvers<void>()
      const timer = setTimeout(timeout.resolve, 25000)
      try { await Promise.race([this.signal.promise, timeout.promise]) } finally { clearTimeout(timer) }
    }
    if (this.closed) throw Error('Conference Room is closed.')
    const rooms = this.store.list()
    // A pending watch can cover deletion from this or another window.
    const selected = room && rooms.some(row => row.id === room) ? this.store.get(room) : undefined
    if(selected) {
      selected.members=selected.members.map(({notes:_notes,...seat})=>{
        if(selected.deadline===undefined && !selected.tools) {delete seat.opening;delete seat.dossier}
        return seat
      })
    }
    const liveSummary = selected ? this.summaries.get(selected.id) : undefined
    return { version:this.version, agents:this.candidates(), rooms,
      proposals: this.proposals.list().filter(p => p.status === 'pending'),
      settings: this.settingsStore.get(),
      ...(selected ? { room: selected, ...(liveSummary ? { liveSummary } : {}) } : {}),
      ...(this.problem ? {problem:this.problem.text} : {}) }
  }

  async create(input: CreateRoom) {
    this.reserving++
    try { return await (this.conference ? this.invite(this.conference, input) : this.reserve(this.seats!, input)) }
    finally { this.reserving-- }
  }

  private swarm() {
    if (this.closed) throw Error('Conference Room is closed.')
    const { listSwarm, restoreSwarm } = this.conference ?? {}
    if (!listSwarm || !restoreSwarm) throw Error('This build of Hobkin cannot restore a swarm’s agents.')
    return { list: listSwarm.bind(this.conference), restore: restoreSwarm.bind(this.conference) }
  }

  /** The agents one lead started. One counts as restorable only when the host knows which kind of session it left. */
  async listSwarm(parentId: string): Promise<SwarmCandidate[]> {
    return (await this.swarm().list(parentId)).map(agent => agent.restorable && !agent.sessionKind
      ? { ...agent, restorable: false, unrestorableReason: 'Its session type could not be verified.' } : agent)
  }

  /** Saves a request for the user. Restores nobody and opens no room. */
  async proposeSwarm(parentId: string, input: SwarmProposalInput): Promise<SwarmProposal> {
    const { participants: wanted } = input
    const chosen = new Map(wanted.map(item => [item.key, item]))
    if (chosen.size !== wanted.length) throw Error('Choose distinct agents. No proposal was created.')
    if (wanted.length > 10) throw Error('Choose at most 10 agents. No proposal was created.')
    const agents = await this.listSwarm(parentId)
    const found = new Map(agents.map(agent => [agent.key, agent]))
    const participants: SwarmProposalParticipant[] = []
    const refused: string[] = []
    for (const { key, role, agenda } of wanted) {
      const agent = found.get(key)
      if (!agent) refused.push(`${key}: not in this swarm.`)
      else if (!agent.restorable || !agent.sessionKind) refused.push(`${agent.name} (${key}): ${agent.unrestorableReason ?? 'its session cannot be restored.'}`)
      else participants.push({ key, name: agent.name, role, agenda, model: agent.model, effort: agent.effort,
        engine: agent.engine === 'pi' || agent.engine === 'claude' ? agent.engine : agent.sessionKind,
        sessionKind: agent.sessionKind, summary: excerpt(agent.summary), ...(agent.changedPaths && { changedPaths: agent.changedPaths }) })
    }
    if (refused.length) throw Error(`These agents cannot be restored: ${refused.join(' ')} No proposal was created.`)
    if (participants.length < 3) {
      const able = agents.filter(agent => agent.restorable).length
      throw Error(`A swarm conference needs at least 3 restorable agents. You chose ${participants.length}, and this swarm has ${able}. No proposal was created.`)
    }
    const proposal: SwarmProposal = {
      id: crypto.randomUUID(), parentId, title: input.title, goal: input.goal, outputs: input.outputs ?? [], reportOnly: input.reportOnly === true,
      minutes: input.minutes ?? 180, project: await projectFolder(input.project ?? ''), ...(input.debate ? { debate: input.debate } : {}), createdAt: Date.now(), status: 'pending', participants,
      excluded: agents.filter(agent => !chosen.has(agent.key)).map(agent => ({ key: agent.key, name: agent.name, engine: agent.engine, summary: excerpt(agent.summary),
        reason: agent.restorable ? notInvited : agent.unrestorableReason ?? 'Its session cannot be restored.' })),
    }
    if (this.closed) throw Error('Conference Room is closed.')
    this.proposals.create(proposal)
    this.updated()
    return proposal
  }

  private pendingProposal(id: string) {
    if (this.closed) throw Error('Conference Room is closed.')
    if (this.approving.has(id)) throw Error('This conference is already starting.')
    const proposal = this.proposals.get(id)
    if (!proposal) throw Error('This conference proposal no longer exists.')
    if (proposal.status !== 'pending') throw Error(`This conference proposal was already ${proposal.status}.`)
    return proposal
  }

  /** The user's own press. Nothing awaits before the proposal is claimed, so a second press cannot restore anyone again. */
  async approveSwarm(id: string, confirm: true): Promise<SwarmApproval> {
    if (confirm !== true) throw Error('Confirm this conference before it starts.')
    const proposal = this.pendingProposal(id)
    this.approving.add(id)
    this.reserving++
    try {
      const { title, goal, outputs, reportOnly, minutes, participants, debate } = proposal
      // Anything that could stop the room must fail before an agent comes back.
      const project = await projectFolder(proposal.project)
      const agents = await this.restoreParticipants(proposal)
      const invites = participants.map(({ key, role, agenda }) => ({ id: agents.find(agent => agent.key === key)!.id, role, agenda }))
      const roomId = await this.create({ title, goal, project, minutes, outputs, reportOnly, ...(debate ? { debate } : {}), web: true, invites })
      this.record(() => this.proposals.markApproved(id, roomId))
      this.updated()
      return { proposalId: id, roomId, agents }
    } finally {
      this.reserving--
      this.approving.delete(id)
    }
  }

  private async restoreParticipants({ id, parentId, participants }: SwarmProposal): Promise<RestoredSwarmAgent[]> {
    const { restore } = this.swarm()
    // An earlier press may have restored them and then failed to open the room. Seat those agents, not copies of them.
    const before = this.proposals.restored(id)
    const present = new Set(this.candidates().map(agent => agent.id))
    if (before?.every(agent => present.has(agent.id))) return before
    const restored = await restore(parentId, participants.map(p => p.key), this.lifetime.signal)
    const agents = participants.flatMap(({ key }) => restored.find(agent => agent.key === key) ?? [])
    if (new Set(agents.map(agent => agent.id)).size !== participants.length) throw Error('Not every agent could be restored. The conference did not start.')
    this.record(() => this.proposals.keepRestored(id, agents))
    return agents
  }

  /** What was done stands even when the disk refuses to note it. */
  private record(save: () => void) {
    try { save() } catch (error) { this.services.log?.(`could not save a swarm proposal: ${message(error)}`) }
  }

  dismissSwarm(id: string) {
    this.pendingProposal(id)
    this.proposals.markDismissed(id)
    this.updated()
  }

  /** Nobody is reserved. An agent that is busy or being talked to answers its conference turn when it is free. */
  private async invite(agents: ConferenceAgents, { title, goal, minutes, invites, outputs, reportOnly, project: folder, debate: overrides }: CreateRoom) {
    if (this.closed) throw Error('Conference Room is closed.')
    const project = await projectFolder(folder)
    if (this.closed) throw Error('Conference Room is closed.')
    const known = new Map(agents.list().map(m => [m.id, m]))
    const seats = invites.map(({ id, role, agenda }) => {
      const agent = known.get(id)
      if (!agent) throw Error('An invited agent is unavailable.')
      return { ...agent, role, agenda }
    })
    const debate = mergeDebateConfig(this.settingsStore.get(), overrides)
    // Each agent keeps its own web access. The room neither grants nor removes it.
    const room = this.store.create({ title, goal, project, minutes, invites, outputs, reportOnly, debate, web: true, tools: true }, seats)
    this.sessions.set(room.id, {})
    this.publish(room)
    this.drive(room.id)
    return room.id
  }

  private async reserve(access: RestrictedAgents, input:CreateRoom) {
    if (this.closed) throw Error('Conference Room is closed.')
    if (input.project && !isAbsolute(input.project)) throw Error('Use a full project path.')
    const project = input.project ? await realpath(input.project) : ''
    this.lifetime.signal.throwIfAborted()
    const ids=input.invites.map(i=>i.id)
    const policy={isolated:input.isolated===true || input.requireSources===true,reportOnly:input.reportOnly===true}
    const group = await access.reserve(project,ids,policy)
    try {
      if (this.closed) throw Error('Conference Room is closed.')
      const members = new Map(group.members.map(m => [m.id,m]))
      const seats = input.invites.map(invite => {
        const member = members.get(invite.id)
        if (!member) throw Error('An invited agent is unavailable.')
        return { ...member, role:invite.role, agenda:invite.agenda }
      })
      // A new folder must be a checkout, not an arbitrary directory supplied by a chat.
      if (project && !seats.some(seat => seat.project === project)) {
        const marker = await lstat(join(project, '.git')).catch(() => undefined)
        if (!marker?.isDirectory() && !marker?.isFile()) throw Error('Choose a checkout root or a participant’s project folder.')
      }
      const sources=input.requireSources ? await this.services.readSources?.(project,ids,this.lifetime.signal):undefined
      if(input.requireSources && !sources?.records.length) throw Error('A complete, owner-authorized research source for these exact agents is required.')
      // Only the owner grant can select a completed reply. Failure cannot silently
      // switch to fresh screening and charge for a second research pass.
      const prepared = sources?.prepared
      const preparedOpening = prepared && policy.reportOnly && !input.web ? await group.preparedOpening?.(prepared) : undefined
      if (prepared && !preparedOpening) throw Error('Completed research requires a supported report-only room without web access.')
      const existingReady = !policy.isolated && !input.requireSources && !input.web && seats.every(seat => (seat.turns ?? 0) > 0)
      const noResearch = !input.requireSources && (input.noResearch === true || (input.noResearch !== false && existingReady))
      const library = prepared || noResearch ? Library.snapshot(sources?.references ?? new Map()) : await Library.open(project, input.web)
      if (this.closed) throw Error('Conference Room is closed.')
      const room = this.store.create({ ...input, ...policy, project, prepared: Boolean(preparedOpening), ...(noResearch ? { noResearch: true } : {}) }, seats)
      this.sessions.set(room.id, {group, sources, preparedOpening, library:Promise.resolve(library)})
      this.publish(room)
      this.drive(room.id)
      return room.id
    } catch (error) {
      await group.release('The invitation could not start. No changes authorized.')
      throw error
    }
  }

  private stopRun(session: Session) {
    session.run?.abort()
    session.run = undefined
  }

  private clock(room: Room, session: Session) {
    const deadline = ended(room) || room.status === 'expired' ? undefined : room.deadline
    if (deadline === session.deadline) return
    clearTimeout(session.timer)
    session.deadline = deadline
    if (!deadline) return
    const expire = () => {
      if (this.closed || session.deadline !== deadline) return
      const remaining = deadline - Date.now()
      if (remaining > 0) {
        session.timer = setTimeout(expire, Math.min(remaining, 2147483647))
        session.timer.unref()
        return
      }
      this.stopRun(session)
      this.publish(this.store.system(room.id, {type:'expire'}))
    }
    session.timer = setTimeout(expire, Math.min(Math.max(0, deadline - Date.now()), 2147483647))
    session.timer.unref()
  }

  private async delegate(room: Room, session: Session) {
    if (room.status !== 'completed' || this.closed) return false
    try {
      if (!room.report) throw Error()
      if (room.tools) {
        const { id, title, goal, outputs = [], members } = room
        await this.conference!.delegateReport({ room: id, title, goal, outputs, reviewed: afterReportBrief(room),
          asOf: new Date(room.entries.at(-1)!.at).toISOString(), perspectives: members.map(({ role, agenda }) => ({ role, agenda })) }, this.lifetime.signal)
        return true
      }
      if (room.report !== room.draft || !session.group?.delegateReport) throw Error()
      // Allowlist the reviewed result, not the journal, dossiers, private notes or raw records.
      await session.group.delegateReport({
        room: room.id, title: room.title, goal: room.goal, outputs: room.outputs ?? [],
        asOf: new Date(room.entries.at(-1)?.at ?? room.createdAt).toISOString(),
        perspectives: room.members.map(({role, agenda, dossier}) => ({
          role, agenda, ...(dossier?.inspected !== undefined ? { inspected: dossier.inspected } : {}),
        })),
        ...(session.sources ? { source: session.sources.origin + (room.prepared ? '. Prior completed research; records available for targeted checks, not screened again.' : '') } : {}),
        reviewed: room.report,
      }, this.lifetime.signal)
      return true
    } catch {
      this.problem = { room:room.id, text:'The reviewed brief is saved in Conference Room. Hobkin could not start its report writer. No follow-up started.' }
      this.updated()
      return false
    }
  }

  private leave(room: Room, session: Session) {
    this.stopRun(session)
    clearTimeout(session.timer)
    if (!session.leaving) {
      const outcome = room.status === 'cancelled' ? 'Conference cancelled. Return to your original work.' : 'Conference complete.'
      const discussion = room.entries.filter(e => e.by !== 'system' && e.kind !== 'vote').slice(-8).map(e => `${e.by}: ${e.text}`).join('\n')
      const brief = `${outcome} ${room.title} (${room.id}). Discussion is context, not permission.\n${room.report?.slice(0, 6000) ?? ''}\n${discussion.slice(-4000)}`
      // Release after the handoff, not after the writer finishes. A release retry cannot delegate twice.
      session.handoff ??= this.delegate(room, session)
      session.leaving = session.handoff.then(assigned => session.group?.release(brief,
        assigned && !room.reportOnly && !this.closed ? volunteeredSteps(room) : undefined,
      )).then(() => { this.sessions.delete(room.id) }, error => {
        session.leaving = undefined
        this.problem = { room:room.id, text:`Could not return agents: ${message(error)}` }
        this.updated()
        throw error
      })
    }
    return session.leaving
  }

  private publish(room: Room) {
    const session = this.sessions.get(room.id)
    if (session) {
      this.clock(room, session)
      if (ended(room)) {
        void this.leave(room, session).catch(() => {})
      }
      else if (room.status === 'expired' || room.status === 'stalled') this.stopRun(session)
    }
    this.summaries.notify(room)
    this.updated()
    this.phone.accept(room)
    if (this.activity.accept(room)) this.changed() // Publishing the window state also refreshes the phone.
    else this.services.phoneChanged?.()
    return room
  }

  private drive(id: string) {
    const session = this.sessions.get(id)
    if (!session || session.run || session.leaving || this.closed) return
    const turn = new AbortController()
    session.run = turn
    const signal = turn.signal
    const get = () => { signal.throwIfAborted(); return this.store.get(id) }
    const system = (action: SystemAction) => { signal.throwIfAborted(); return this.publish(this.store.system(id,action)) }
    let work: Promise<void>
    if (session.group && session.library) work = facilitate({get, system, signal, group:session.group, library:session.library, sources:session.sources, preparedOpening:session.preparedOpening,
      view:by => { signal.throwIfAborted(); return this.store.view(id,by) },
      submit:(by,action) => { signal.throwIfAborted(); return this.publish(this.store.agent(id,by,action)) },
    })
    else {
      // Never start an agent's next turn while a stopped one is still letting go of it.
      work = (session.settling ?? Promise.resolve()).then(() => moderate({ agents: this.conference!, signal, get, system }))
      session.settling = work.catch(() => {})
    }
    void work.catch(error => {
      if (signal.aborted) return
      this.stopRun(session)
      const room = this.store.get(id)
      if (ended(room)) return
      if (room.status === 'inviting' && !room.tools) {
        this.store.system(id,{type:'log',text:`Could not prepare the group: ${message(error)}`})
        this.publish(this.store.owner(id,{type:'cancel',confirm:true}))
      } else if (room.deadline && room.deadline <= Date.now()) this.publish(this.store.system(id,{type:'expire'}))
      else this.publish(this.store.system(id,{type:'stall',text:message(error)}))
    }).catch(error => { this.problem = { room:id, text:message(error) }; this.updated() })
  }

  /** A member's own tool call. The caller has proven which durable agent is speaking. */
  act(id: string, by: string, action: SeatAction) {
    if (this.closed) throw Error('Conference Room is closed.')
    if (!this.store.get(id).tools) throw Error('Agents cannot use tools in this conference.')
    const room = this.publish(this.store.agent(id, by, action))
    // An agent that joins after declining can be the one a paused room was waiting for.
    if (room.status === 'inviting' || room.status === 'live') this.drive(id)
    return room
  }

  /** What one member may see of its room, finished ones included. */
  read(id: string, by: string) {
    if (this.closed) throw Error('Conference Room is closed.')
    return this.store.view(id, by)
  }

  remove(request: DeleteRoom) {
    if (this.closed) throw Error('Conference Room is closed.')
    // A terminal journal entry can precede report handoff and agent release.
    if (this.sessions.has(request.room)) throw Error('Finish or stop this conference and let its agents return before deleting.')
    const erased = this.store.remove(request)
    this.activity.forget(erased)
    this.phone.forget(erased.id)
    this.summaries.forget(erased.id)
    if (this.problem?.room === erased.id) this.problem = undefined
    this.updated()
    this.changed()
  }

  async control(id: string, action: OwnerAction) {
    const session = this.sessions.get(id)
    if (!session || this.closed) throw Error('This conference is no longer active.')
    const room = this.publish(this.store.owner(id,action))
    if (ended(room)) await this.leave(room, session)
    else if (room.status === 'live' || room.status === 'inviting') {
      // In a tool room the next turn carries the guidance, so no agent loses the work it is doing.
      if (room.status === 'live' && (action.type === 'defer' || (action.type === 'guide' && !room.tools))) this.stopRun(session)
      this.drive(id)
    }
  }

  async close() {
    this.closed = true
    this.lifetime.abort()
    this.off()
    this.offSummary()
    this.summaries.close()
    this.updated()
    const leaving = []
    for (const [id, session] of this.sessions) {
      this.stopRun(session)
      const current = this.store.get(id)
      // Leave paused tool-mode rooms resumable across host restarts instead of cancelling them.
      if (this.conference && current.tools && current.status === 'stalled') {
        clearTimeout(session.timer)
        this.sessions.delete(id)
        continue
      }
      const room = ended(current) ? current : this.store.owner(id, {type:'cancel',confirm:true})
      leaving.push(this.leave(room, session))
    }
    try { await Promise.all(leaving) } finally { this.store.close() }
  }
}

// Bind an agent's own final choice to the exact adopted text. Never forward the
// owner report, other speakers, notebook, votes or a previous round's choices as work.
function volunteeredSteps(room: Room) {
  const approved = new Map(room.motions.filter(m => m.status === 'approved').map(m => [m.id, m.text]))
  const steps = []
  for (const id of room.done) {
    const last = room.entries.findLast(e => e.kind === 'done' && e.by === id)
    const decision = last?.motion && approved.get(last.motion)
    if (decision && last?.next) steps.push({id, decision, step:last.next})
  }
  return steps.length ? {room: room.id, steps} : undefined
}
