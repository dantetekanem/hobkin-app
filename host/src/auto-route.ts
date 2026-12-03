import { randomUUID } from 'node:crypto'
import type { DurableHobkins } from 'hobkin/src/cli/application.mjs'
import type { CommandArgs } from '#shared/commands/registry.ts'
import type { AutoLaunch, AutoResult, FirstIntent } from '#shared/protocol/auto.ts'
import type { PoolTarget } from '#shared/protocol/pool.ts'
import { Unavailable } from './commands.ts'

type Request = CommandArgs<'hobkin.auto'>
type Work = Extract<FirstIntent, { kind: 'work' }>
type Plan = Omit<AutoLaunch, 'requestId' | 'text' | 'allowExternal'>
type Project = { id: string; label: string; path: string }
type Peer = PoolTarget & { endpointId: string }
export type RouteWorker = Peer & { projects: string[]; capabilities: string[]; free: number; ready: boolean }
type Seat = { root: string; home: string; app: Pick<DurableHobkins, 'findAutoTurn' | 'startAutoTurn'> }
export interface AutoSources {
  seat(): Seat
  projects(root: string): Project[]
  workers(root: string): RouteWorker[]
  head(path: string): string | null
  existing(root: string, request: { machine: Peer; project: string; revision: string; testing: boolean }): Promise<{ name: string } | null>
  classify(request: { root: string; text: string; projects: { id: string; label: string }[] }): Promise<FirstIntent>
  scratch?(): string
  checkTier?(tier: Work['tier']): void
}

const no = (message: string): never => { throw new Unavailable(message) }
const sameDestination = (a: Peer, b: Peer) => a.name === b.name && a.workerId === b.workerId
  && a.pairedAt === b.pairedAt && a.pairingId === b.pairingId && a.endpointId === b.endpointId
const target = ({ name, workerId, pairedAt, pairingId, endpointId }: RouteWorker): Peer => ({ name, workerId, pairedAt, pairingId, endpointId })
const normalized = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const mentioned = (text: string, value: string) => !!normalized(value) && ` ${normalized(text)} `.includes(` ${normalized(value)} `)
const startResult = (receipt: { id: string; run: string | null }): AutoResult => ({ kind: 'started', ...receipt })

/** One first Send. A choice names an action the host offered, never a destination supplied by the model or window. */
class FirstSend {
  readonly seat: Seat
  readonly request: Request
  readonly sources: AutoSources
  touched = Date.now()
  busy = 0
  tail: Promise<unknown> = Promise.resolve()
  private result?: AutoResult
  private choices = new Map<string, () => Promise<AutoResult>>()
  private answered = new Set<string>()
  private authorizedAtSend?: RouteWorker[]
  constructor(sources: AutoSources, seat: Seat, args: Request) {
    this.sources = sources
    this.seat = seat
    this.request = { requestId: args.requestId, text: args.text, allowExternal: args.allowExternal }
  }
  private checkSeat() {
    if (this.sources.seat().app !== this.seat.app) no('Hobkin reopened during routing. Submit again in the current window.')
  }
  async next(selection?: string): Promise<AutoResult> {
    this.checkSeat()
    const { app, root } = this.seat
    if (!app.findAutoTurn || !app.startAutoTurn) return no('This host does not support Auto. Use Manual or reopen the updated app.')
    const existing = await app.findAutoTurn(this.request)
    if (existing) return startResult(existing)
    if (this.result?.kind === 'started') return this.result
    if (selection) {
      const choose = this.choices.get(selection)
      if (choose) {
        const result = await choose()
        this.answered.add(selection)
        return this.result = result
      }
      if (this.answered.has(selection) && this.result) return this.result
      return no('That choice expired or belongs to another prompt. Send the prompt again to see the current choices.')
    }
    if (this.result) return this.result
    const projects = this.sources.projects(root)
    this.authorizedAtSend ??= this.request.allowExternal ? structuredClone(this.sources.workers(root)) : []
    this.sources.checkTier?.('fast')
    const intent = await this.sources.classify({ root, text: this.request.text, projects: projects.map(({ id, label }) => ({ id, label })) })
    this.checkSeat()
    if (intent.kind === 'answer') {
      return this.result = await this.launch({ cwd: this.seat.home, engine: { kind: 'tier', tier: 'fast' }, answer: intent.text })
    }
    if (intent.scratch) return this.result = await this.place(intent, null)
    // A suggested project without an explicit reference is a question, not authority to use that checkout.
    const named = projects.filter(p => mentioned(this.request.text, p.label) || mentioned(this.request.text, p.id))
    const proposed = projects.filter(p => intent.projectIds.includes(p.id))
    if (named.length === 1 && proposed.length === 1 && proposed[0].id === named[0].id) {
      return this.result = await this.place(intent, named[0])
    }
    const candidates = [...new Map([...named, ...proposed].map(p => [p.id, p])).values()]
    if (!candidates.length) candidates.push(...projects)
    if (!candidates.length) return no('Auto could not identify a project. Name a registered project or use Manual to choose a folder.')
    return this.result = this.ask('Which project should this chat use?', candidates.map(p => ({
      label: `${p.label} · ${p.path}`, take: () => this.place(intent, p),
    })))
  }
  private ask(question: string, actions: { label: string; take: () => Promise<AutoResult> }[]): AutoResult {
    this.choices.clear()
    const options = actions.map(({ label, take }) => {
      const id = randomUUID()
      this.choices.set(id, take)
      return { id, label }
    })
    return { kind: 'choose', question, options }
  }
  private checkProject(project: Project | null) {
    if (project && !this.sources.projects(this.seat.root).some(p => p.id === project.id && p.path === project.path)) {
      no('That project changed or is no longer available. Nothing was sent.')
    }
  }
  private eligible(project: Project | null, testing: boolean) {
    const role = testing ? 'test-chat-v1' : 'workspace-chat-v1'
    const capable = (worker: RouteWorker) => worker.ready && worker.capabilities.includes(role)
      && (!project || worker.projects.includes(project.path))
    return this.sources.workers(this.seat.root).filter(worker => capable(worker)
      && this.authorizedAtSend?.some(original => sameDestination(original, worker) && capable(original)))
  }
  private async place(intent: Work, project: Project | null, approvedMax = false): Promise<AutoResult> {
    this.checkSeat()
    this.checkProject(project)
    if (intent.tier === 'max' && !approvedMax) {
      return this.ask('Use the Max tier for this chat?', [
        { label: 'Use Max', take: () => this.place(intent, project, true) },
        { label: 'Use High instead', take: () => this.place({ ...intent, tier: 'high' }, project) },
      ])
    }
    this.sources.checkTier?.(intent.tier)
    const engine = { kind: 'tier' as const, tier: intent.tier }
    const local = () => {
      this.checkProject(project)
      const cwd = project?.path ?? this.sources.scratch?.()
      if (!cwd) return no('Choose a folder for local work in Manual.')
      return this.launch({ cwd, engine })
    }
    if (!this.request.allowExternal) return local()
    const revision = project ? this.sources.head(project.path) : null
    const workers = project && !revision ? [] : this.eligible(project, intent.testing)
    const ranked = workers.sort((a, b) => Number(b.free > 0) - Number(a.free > 0) || a.name.localeCompare(b.name))
    const localChoice = { label: 'Run on This Mac instead', take: local }
    if (!ranked.length) return this.ask('No authorized worker is ready for this task.', [localChoice])
    let machine = target(ranked[0])
    let existingName: string | undefined
    if (project && revision) {
      // The signed metadata probe sends neither the prompt nor a checkout. A grant alone is not a copy.
      for (const peer of ranked) {
        this.checkSeat()
        const copy = await this.sources.existing(this.seat.root, { machine: target(peer), project: project.path, revision, testing: intent.testing })
        if (copy) {
          machine = target(peer)
          existingName = copy.name
          break
        }
      }
    }
    this.checkSeat()
    const source = !project ? 'empty' : existingName ? 'existing' : 'project'
    const plan: Plan = { cwd: project?.path ?? this.seat.home, engine, machine,
      workspace: { name: existingName ?? 'workspace', source, testing: intent.testing }, ...(revision ? { expectedRevision: revision } : {}) }
    const take = () => {
      this.checkSeat()
      this.checkProject(project)
      if (!this.eligible(project, intent.testing).some(w => sameDestination(w, machine))) return no('The selected worker or its permission changed. Nothing was sent.')
      if (project && this.sources.head(project.path) !== revision) return no('The project revision changed. The old approval cannot send the new commit.')
      // The worker rechecks the exact snapshot at dispatch; 'existing' never falls back to a bundle.
      return this.launch(plan)
    }
    if (source === 'project' || intent.testing) {
      const testLabel = intent.testing ? ' and allow builds/tests in this chat' : ''
      const label = source === 'project' ? `Copy ${project!.label} at ${revision} to ${machine.name}${testLabel}` : `Allow builds/tests on ${machine.name} in this chat`
      return this.ask(source === 'project' ? 'The worker needs a copy of this commit.' : 'Allow this worker to run project commands in its isolated test environment?', [{ label, take }, localChoice])
    }
    return take()
  }
  private async launch(plan: Plan): Promise<AutoResult> {
    this.checkSeat()
    this.sources.checkTier?.(plan.engine.tier)
    return startResult(await this.seat.app.startAutoTurn!({ ...this.request, ...plan }))
  }
}

/** Pending approvals live only in this host. Completed handoffs have a receipt in the durable runtime across restarts. */
export function autoRouteHandler(sources: AutoSources) {
  const sends = new Map<string, FirstSend>()
  return async (args: Request): Promise<AutoResult> => {
    const seat = sources.seat()
    const now = Date.now()
    for (const [key, send] of sends) if (!send.busy && (now - send.touched > 30 * 60_000 || send.seat.app !== seat.app)) sends.delete(key)
    let send = sends.get(args.requestId)
    if (!send) {
      if (sends.size >= 128) {
        const oldest = [...sends.entries()].filter(([, s]) => !s.busy).sort((a, b) => a[1].touched - b[1].touched)[0]
        if (!oldest) return no('Too many first prompts are in flight. Wait for one to finish.')
        sends.delete(oldest[0])
      }
      send = new FirstSend(sources, seat, args)
      sends.set(args.requestId, send)
    }
    if (send.request.text !== args.text || send.request.allowExternal !== args.allowExternal || send.seat.app !== seat.app) {
      return no('That first prompt or its permission changed. Start a new request.')
    }
    send.touched = now
    send.busy++
    const current = send
    const run = current.tail.then(() => current.next(args.selection))
    current.tail = run.catch(() => {})
    return run.finally(() => { current.busy-- })
  }
}
