import type { RestrictedAgents, RestrictedGroup } from '#host/integration-contract.ts'
import type { CreateRoom, DeleteRoom, OwnerAction, Room, RoomHeader, Screen, Seat, SeatAction, SystemAction } from './contract.ts'
import { facilitate } from './facilitator.ts'
import type { Sources } from './evidence-review.ts'
import { lstat, realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { Library } from './research.ts'
import { AgentActivity } from './agent-activity.ts'

interface Store {
  create(input: CreateRoom, seats: Seat[]): Room
  list(): RoomHeader[]
  remove(request: DeleteRoom): Room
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
}
interface Session {
  group: RestrictedGroup
  sources?: Sources
  preparedOpening?: RestrictedGroup['ask']
  handoff?: Promise<boolean>
  library: Promise<Library>
  run?: AbortController
  timer?: ReturnType<typeof setTimeout>
  deadline?: number
  leaving?: Promise<void>
}
const ended = (room: RoomHeader) => room.status === 'cancelled' || room.status === 'completed'
const message = (e: unknown) => e instanceof Error ? e.message.slice(0, 280) : 'Discussion interrupted.'

/** The desktop owns the only mutation channel. The journal, not model output, owns the room's state. */
export class Coordinator {
  private store: Store
  private access: RestrictedAgents
  private off: () => void
  private sessions = new Map<string, Session>()
  private closed = false
  private signal = Promise.withResolvers<void>()
  private version = crypto.randomUUID()
  private problem?: { room: string; text: string }

  readonly activity = new AgentActivity()
  private readonly changed: () => void
  private readonly services:Services
  private readonly lifetime=new AbortController()
  private reserving=0

  constructor(store: Store, access: RestrictedAgents, changed: () => void = () => {}, services: Services = {}) {
    this.services=services
    this.changed = changed
    this.store = store
    this.access = access
    // Never replay a provider call after a crash. The durable host also drops its orphan reservations on open.
    for (const room of store.list()) if (!ended(room)) {
      // Cancellation is valid even if the clock expired while the app was closed.
      store.owner(room.id, {type:'cancel',confirm:true,restart:true})
    }
    store.replay?.(room => this.activity.accept(room))
    this.off = access.subscribe(() => this.updated())
  }

  /** The Settings switch must never double as an unconfirmed Stop button. */
  get hasSessions() { return this.reserving>0 || this.sessions.size > 0 }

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
        if(selected.deadline===undefined) {delete seat.opening;delete seat.dossier}
        return seat
      })
    }
    return { version:this.version, agents:this.access.list(), rooms,
      ...(selected ? {room:selected} : {}), ...(this.problem ? {problem:this.problem.text} : {}) }
  }

  async create(input: CreateRoom) {
    this.reserving++
    try { return await this.reserve(input) }
    finally { this.reserving-- }
  }

  private async reserve(input:CreateRoom) {
    if (this.closed) throw Error('Conference Room is closed.')
    if (input.project && !isAbsolute(input.project)) throw Error('Use a full project path.')
    const project = input.project ? await realpath(input.project) : ''
    this.lifetime.signal.throwIfAborted()
    const ids=input.invites.map(i=>i.id)
    const policy={isolated:input.isolated===true || input.requireSources===true,reportOnly:input.reportOnly===true}
    const group = await this.access.reserve(project,ids,policy)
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
      if (!room.report || room.report !== room.draft || !session.group.delegateReport) throw Error()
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
      session.leaving = session.handoff.then(assigned => session.group.release(brief,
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
    this.updated()
    if (this.activity.accept(room)) this.changed()
    return room
  }

  private drive(id: string) {
    const session = this.sessions.get(id)
    if (!session || session.run || session.leaving || this.closed) return
    const turn = new AbortController()
    session.run = turn
    const signal = turn.signal
    const get = () => { signal.throwIfAborted(); return this.store.get(id) }
    void facilitate({get, signal, group:session.group, library:session.library, sources:session.sources, preparedOpening:session.preparedOpening,
      view:by => { signal.throwIfAborted(); return this.store.view(id,by) },
      submit:(by,action) => { signal.throwIfAborted(); return this.publish(this.store.agent(id,by,action)) },
      system:action => { signal.throwIfAborted(); return this.publish(this.store.system(id,action)) },
    }).catch(error => {
      if (signal.aborted) return
      this.stopRun(session)
      const room = this.store.get(id)
      if (ended(room)) return
      if (room.status === 'inviting') {
        this.store.system(id,{type:'log',text:`Could not prepare the group: ${message(error)}`})
        this.publish(this.store.owner(id,{type:'cancel',confirm:true}))
      } else if (room.deadline && room.deadline <= Date.now()) this.publish(this.store.system(id,{type:'expire'}))
      else this.publish(this.store.system(id,{type:'stall',text:message(error)}))
    }).catch(error => { this.problem = { room:id, text:message(error) }; this.updated() })
  }

  remove(request: DeleteRoom) {
    if (this.closed) throw Error('Conference Room is closed.')
    // A terminal journal entry can precede report handoff and agent release.
    if (this.sessions.has(request.room)) throw Error('Finish or stop this conference and let its agents return before deleting.')
    const erased = this.store.remove(request)
    this.activity.forget(erased)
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
      if (room.status === 'live' && (action.type === 'guide' || action.type === 'defer')) this.stopRun(session)
      this.drive(id)
    }
  }

  async close() {
    this.closed = true
    this.lifetime.abort()
    this.off()
    this.updated()
    const leaving = []
    for (const [id, session] of this.sessions) {
      this.stopRun(session)
      const current = this.store.get(id)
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
