import { createHmac, timingSafeEqual } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { launchProjectSource } from 'hobkin/src/cli/pool/launch-placement.mjs'
import { checkArguments, type CommandArgs, type CommandResults } from '#shared/commands/registry.ts'
import { isNativeMacEngine, poolTargetOf, POOL_CAPABILITIES, type PoolOverview, type PoolTarget } from '#shared/protocol/pool.ts'
import { UiSettingsFile } from './ui-settings-file.ts'

export type AgentLaunchArgs = Omit<CommandArgs<'hobkin.start'>, 'mode' | 'discussGoal'>
export type LaunchEngine = AgentLaunchArgs['engine']
type Request = AgentLaunchArgs & { grant: 'none' | 'project' }
export type AgentLaunchBinding = { home: string; dataRoot: string; epoch: string }
type Binding = AgentLaunchBinding
export interface AgentLaunchPlan {
  cwd: string
  engine: LaunchEngine
  firstMessage: 'wait' | 'send'
  title?: string
  machine?: AgentLaunchArgs['machine']
  subagentMachine?: AgentLaunchArgs['subagentMachine']
  workspace?: AgentLaunchArgs['workspace']
  project?: string
  revision?: string
  grant: 'none' | 'project'
  transfer: string[]
}
export interface AgentLaunchSeat {
  capture: () => Binding | null
  pool: () => PoolOverview | Promise<PoolOverview>
  /** Read the current engine choice; no launch or transfer. Return null if this engine is unavailable. */
  resolveEngine: (engine: LaunchEngine, remote: boolean) => Promise<LaunchEngine | null> | LaunchEngine | null
  /** Trusted native-only confirmation. Omit when the native user channel is unavailable. */
  confirm?: (prompt: string, signal: AbortSignal) => Promise<boolean>
  /** True only if the canonical owner can verify the previewed grant at the last local dispatch boundary. */
  canPinRemote?: boolean
  /** Private hash of the exact worker endpoint. Never serialized in a public plan. */
  pinPlacement?: (binding: AgentLaunchBinding, target: PoolTarget) => string | null
  /** Canonical ordinary-agent command. A private native caller may further pin the folder identity at dispatch. */
  start: (args: AgentLaunchArgs, binding: Binding, plan: AgentLaunchPlan, placementPin: string | undefined, signal: AbortSignal, assertPlacement?: () => void) => Promise<CommandResults['hobkin.start']> | CommandResults['hobkin.start']
  userHome?: string
}
const statuses = { invalid: 400, forbidden: 403, unauthorized: 401, 'wrong-home-or-unavailable': 409, refused: 409, conflict: 409, indeterminate: 503 } as const
class LaunchRefusal extends Error {
  readonly reason: 'engine-unavailable' | 'confirmation-timed-out' | 'confirmation-unavailable'
  constructor(reason: LaunchRefusal['reason']) { super(reason); this.reason = reason }
}
const control = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u
const MAC_WORKSPACE_DIR = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
function macWorkspaceLabel(env: NodeJS.ProcessEnv = process.env): string {
  const raw = (env.HOBKIN_MAC_WORKSPACE ?? '').trim()
  if (!raw) return '~/Projects'
  const trimmed = raw.startsWith('~/') ? raw.slice(2) : raw
  return MAC_WORKSPACE_DIR.test(trimmed) ? `~/${trimmed}` : '~/Projects'
}
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`
  return JSON.stringify(value)
}
// The remembered UI form choice is informational, never a launch grant. Ignore malformed rows and drop testing permission.
function computeDefaults(root: string) {
  const values = new UiSettingsFile(root).read({}).values?.lastCompute
  if (!Array.isArray(values)) return []
  return values.slice(0, 32).flatMap((value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return []
    const row = value as Record<string, unknown>
    if (row.form !== 'chat' || !(row.project === null || typeof row.project === 'string' && row.project.length <= 4096 && isAbsolute(row.project) && !control.test(row.project))) return []
    const workspace = row.workspace as Record<string, unknown> | undefined
    return [{ scope: row.project === null ? 'home' : 'project', machine: poolTargetOf(row.machine), subagents: row.project ? poolTargetOf(row.subagents) : null,
      ...(workspace && typeof workspace.name === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(workspace.name) && workspace.source === (row.project ? 'project' : 'empty') ? { workspace: { name: workspace.name, source: workspace.source, testing: false } } : {}) }]
  })
}
function publicPool(pool: PoolOverview) {
  const count = (n: number) => Number.isSafeInteger(n) && n >= 0 ? n : 0
  const machines = pool.machines.flatMap(machine => {
    const identity = poolTargetOf(machine)
    if (typeof machine.name !== 'string' || !/^[a-z0-9][a-z0-9-]{0,31}$/.test(machine.name)) return []
    return [{ ...(identity ?? { name: machine.name }), eligible: machine.eligible === true, revoked: machine.revoked !== false,
      reachable: typeof machine.reachable === 'boolean' ? machine.reachable : null, occupied: count(machine.occupied), slots: count(machine.slots), free: count(machine.free),
      capabilities: POOL_CAPABILITIES.filter(capability => machine.capabilities?.includes(capability)) }]
  })
  const machineNames = new Set(machines.map(m => m.name))
  const jobs = pool.jobs.flatMap(job => {
    if (!['queued', 'sending', 'accepted', 'running'].includes(job.state)) return []
    return [{ machine: typeof job.machine === 'string' && machineNames.has(job.machine) ? job.machine : null, state: job.state, ...(Number.isSafeInteger(job.ahead) && job.ahead! >= 0 ? { ahead: job.ahead } : {}) }]
  })
  return { machines, jobs }
}
function parseRequest(value: unknown, actual: boolean): { args: Request; version?: string } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const { version, grant, ...args } = value as Record<string, unknown>
  if (actual ? typeof version !== 'string' || !/^[a-f0-9]{64}$/.test(version) : version !== undefined) return null
  if (grant !== 'none' && grant !== 'project' || 'mode' in args || 'discussGoal' in args || !checkArguments('hobkin.start', args).ok) return null
  const typed = args as AgentLaunchArgs
  // Explicit tier routes are derived from current native choices, never supplied as a forged selection.
  if (typed.selectedTier !== undefined && typed.selectedTier !== null) return null
  if ([typed.cwd, typed.title ?? '', typed.engine.kind === 'pi' ? typed.engine.model : ''].some(v => control.test(v))) return null
  // Newlines and tabs are the only nonprinting characters in first-message text. The native prompt shows it verbatim.
  if (typed.text && (/[\p{Cf}\p{Zl}\p{Zp}]/u.test(typed.text) || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(typed.text))) return null
  const macHome = typed.machine && typed.cwd === '~' && isNativeMacEngine(typed.engine)
  const project = Boolean(typed.subagentMachine || typed.machine && typed.workspace?.source !== 'empty' && !macHome)
  if ((grant === 'project') !== project || typed.machine && typed.text?.trimStart().startsWith('/')) return null
  return { args: { ...typed, grant }, ...(actual ? { version: version as string } : {}) }
}

export function agentLaunchHttp(token: string, seat: AgentLaunchSeat, inputTimeoutMs = 2000, confirmTimeoutMs = 60_000) {
  const expected = Buffer.from(`Bearer ${token}`)
  const homeDir = seat.userHome ?? homedir()
  let active = false
  const current = () => { try { const b = seat.capture(); return b ? { ...b, dataRoot: realpathSync(b.dataRoot) } : null } catch { return null } }
  const same = (binding: Binding) => { const b = current(); return b?.home === binding.home && b.epoch === binding.epoch && b.dataRoot === binding.dataRoot }
  async function prepare(input: Request, binding: Binding) {
    const { grant, ...request } = input
    const remote = Boolean(request.machine || request.subagentMachine)
    const resolved = await seat.resolveEngine(request.engine, Boolean(request.machine))
    if (!resolved || resolved.kind === 'tier' || !checkArguments('hobkin.start', { cwd: '~', engine: resolved }).ok) throw new LaunchRefusal('engine-unavailable')
    const nativeMac = Boolean(request.machine && !request.subagentMachine && !request.workspace && request.engine.kind === 'antigravity'
      && resolved.kind === 'antigravity' && isNativeMacEngine(resolved) && resolved.model === request.engine.model)
    if (request.engine.kind !== 'tier' && request.engine.kind !== resolved.kind || remote && resolved.kind !== 'pi' && !nativeMac) throw new LaunchRefusal('engine-unavailable')
    // Tier redirects become an explicit launch engine, preserving the chosen tier, so the canonical handler checks the redirect.
    const routed = request.engine.kind === 'tier' && (resolved.kind === 'claude' || resolved.kind === 'antigravity')
    const engine = routed || request.engine.kind !== 'tier' ? resolved : request.engine
    const path = request.cwd === '~' ? homeDir : request.cwd.startsWith('~/') ? join(homeDir, request.cwd.slice(2)) : request.cwd
    if (!isAbsolute(path)) throw Error('Choose a full folder path.')
    const cwd = realpathSync(path)
    if (!statSync(cwd).isDirectory() || control.test(cwd)) throw Error('Choose a folder.')
    const target = request.machine ?? request.subagentMachine
    let placementPin: string | undefined
    if (target) {
      const pool = await seat.pool()
      const canonicalTarget = canonical(target)
      const matches = pool.machines.filter(m => canonical(poolTargetOf(m)) === canonicalTarget)
      const machine = matches.length === 1 ? matches[0] : null
      const capability = nativeMac ? 'native-mac-v1' : request.subagentMachine ? 'owned-subagent-v1' : request.workspace ? request.workspace.testing ? 'test-chat-v1' : 'workspace-chat-v1' : 'durable-chat-v1'
      if (!machine || machine.revoked || machine.reachable !== true || machine.free <= 0 || !machine.capabilities?.includes(capability) || grant === 'project' && !machine.eligible) throw Error('The selected worker is not eligible or available.')
      const pinned = seat.pinPlacement?.(binding, target)
      if (typeof pinned === 'string' && /^[a-f0-9]{64}$/.test(pinned)) placementPin = pinned
    }
    let project: string | undefined, revision: string | undefined
    if (grant === 'project') {
      const source = launchProjectSource(binding.dataRoot, homeDir, cwd)
      project = source.project
      revision = source.revision
    }
    const macHome = nativeMac && request.cwd === '~'
    const args: AgentLaunchArgs = { ...request, engine, cwd: macHome || request.workspace?.source === 'empty' ? '~' : cwd, ...(routed && request.engine.kind === 'tier' ? { selectedTier: request.engine.tier } : {}) }
    const transfer = nativeMac ? [macHome ? `Only your message goes to the native Mac. Gemini starts in ${macWorkspaceLabel()} there, chooses the project and can run commands. No local project files are sent.` : 'Filtered committed source and your message to a native Mac. Gemini can run commands there. Files and evidence return for review only.'] : !remote ? [] : [ ...(project ? ['Committed Git project files at the displayed revision (not uncommitted files)'] : []), ...(request.machine ? ['Chat messages and conversation context'] : ['Subagent task instructions and project context']), ...(request.workspace?.testing ? ['Permission to build and test in the named workspace'] : []) ]
    const plan: AgentLaunchPlan = { cwd, engine: resolved, firstMessage: request.text === undefined ? 'wait' : 'send', ...(request.title ? { title: request.title } : {}), ...(request.machine ? { machine: request.machine } : {}), ...(request.subagentMachine ? { subagentMachine: request.subagentMachine } : {}), ...(request.workspace ? { workspace: request.workspace } : {}), ...(project ? { project, revision } : {}), grant, transfer }
    const version = createHmac('sha256', token).update(canonical({ binding, input, args, plan, ...(placementPin ? { placementPin } : {}) })).digest('hex')
    return { args, plan, version, placementPin }
  }
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    const actual = request.url === '/agents/new', preview = request.url === '/agents/new/preview', compute = request.url === '/agents/compute'
    if (!actual && !preview && !compute) return false
    const reply = (status: number, body: object) => {
      if (!response.destroyed && !response.writableEnded) {
        let output = JSON.stringify(body)
        if (token && output.includes(token)) { status = 503; output = '{"status":"indeterminate"}' }
        response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(output)
      }
      return true
    }
    const refuse = (status: keyof typeof statuses) => reply(statuses[status], { status })
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || !['127.0.0.1', '::ffff:127.0.0.1'].includes(remoteAddress ?? '') || ![`127.0.0.1:${localPort}`, `localhost:${localPort}`].includes(request.headers.host ?? '')) return refuse('forbidden')
    if (request.method !== (compute ? 'GET' : 'POST')) return reply(405, { status: 'invalid' })
    const bearer = Buffer.from(request.headers.authorization ?? '')
    if (bearer.length !== expected.length || !timingSafeEqual(bearer, expected)) return refuse('unauthorized')
    const binding = current()
    if (!binding || request.headers['x-hobkin-home'] !== encodeURIComponent(binding.home) || request.headers['x-hobkin-data-root'] !== encodeURIComponent(binding.dataRoot)) return refuse('wrong-home-or-unavailable')
    if (compute) {
      void Promise.resolve().then(() => seat.pool()).then(pool => same(binding) ? reply(200, { status: 'available', ...publicPool(pool), defaults: computeDefaults(binding.dataRoot) }) : refuse('conflict')).catch(() => refuse('wrong-home-or-unavailable'))
      return true
    }
    if (request.headers['content-type'] !== 'application/json') return reply(415, { status: 'invalid' })
    const max = 256 * 1024
    if (Number(request.headers['content-length']) > max) return reply(413, { status: 'invalid' })
    const abort = new AbortController()
    let reading = true, size = 0
    const chunks: Buffer[] = []
    const finish = () => { reading = false; clearTimeout(timer); chunks.length = 0 }
    const timer = setTimeout(() => { finish(); reply(408, { status: 'invalid' }) }, inputTimeoutMs)
    response.once('close', () => { finish(); abort.abort() })
    request.once('error', () => { finish(); abort.abort(); refuse('invalid') })
    request.on('data', (chunk: Buffer) => {
      if (!reading) return
      size += chunk.length
      if (size > max) { finish(); reply(413, { status: 'invalid' }); return }
      chunks.push(chunk)
    })
    request.once('end', () => {
      if (!reading || response.destroyed) return
      let value: unknown
      try { value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))) } catch { finish(); refuse('invalid'); return }
      finish()
      const body = parseRequest(value, actual)
      if (!body) { refuse('invalid'); return }
      if (actual && (!seat.confirm || active)) { refuse('refused'); return }
      if (actual) active = true
      void (async () => {
        let started = false
        try {
          if (abort.signal.aborted || !same(binding)) return refuse('conflict')
          const prepared = await prepare(body.args, binding)
          if (abort.signal.aborted || !same(binding)) return refuse('conflict')
          const remote = Boolean(prepared.plan.machine || prepared.plan.subagentMachine)
          const executionAvailable = Boolean(seat.confirm && (!remote || seat.canPinRemote && prepared.placementPin))
          if (preview) return reply(200, { status: 'preview', version: prepared.version, plan: prepared.plan, executionAvailable })
          if (!executionAvailable) return refuse('refused')
          if (prepared.version !== body.version) return refuse('conflict')
          const timeout = AbortSignal.timeout(confirmTimeoutMs)
          const signal = AbortSignal.any([abort.signal, timeout])
          const prompt = `Create this exact ordinary agent?\n\n${JSON.stringify(prepared.plan, null, 2)}\n\n${body.args.text === undefined ? 'Create and wait.' : `Send this first message immediately:\n${body.args.text}`}\n\nApprove only if you intend this exact action.`
          let approved: boolean
          try {
            approved = await seat.confirm!(prompt, signal)
          } catch (error) {
            const message = error instanceof Error ? error.message : ''
            if (message === 'No single Hobkin window available.' || message === 'Confirmation unavailable.') {
              throw new LaunchRefusal('confirmation-unavailable')
            }
            throw error
          }
          if (!approved) {
            if (timeout.aborted && !abort.signal.aborted) throw new LaunchRefusal('confirmation-timed-out')
            return refuse('refused')
          }
          if (signal.aborted || !same(binding)) return refuse('refused')
          const fresh = await prepare(body.args, binding)
          if (signal.aborted || !same(binding) || fresh.version !== prepared.version) return refuse('conflict')
          started = true
          const result = await seat.start(fresh.args, binding, fresh.plan, fresh.placementPin, signal)
          if (signal.aborted || !same(binding)) return refuse('indeterminate')
          if (typeof result.id !== 'string' || !/^[a-f0-9]{8}$/.test(result.id) || result.run !== (body.args.text === undefined ? null : `hobkin:${result.id}:1`)) return refuse('indeterminate')
          return reply(200, { status: 'created', id: `durable:${result.id}`, run: result.run, ...(result.warning ? { warning: 'The agent started, but its launch selection may not have been saved.' } : {}) })
        } catch (error) {
          if (!started && error instanceof LaunchRefusal) return reply(statuses.refused, { status: 'refused', reason: error.reason })
          // The canonical runtime marks only definitive pre-admission refusals. Any other post-dispatch failure may have committed.
          if (started && error instanceof Error && (error as Error & { code?: unknown }).code === 'LAUNCH_REFUSED') return refuse('conflict')
          return refuse(started ? 'indeterminate' : 'refused')
        }
        finally { if (actual) active = false }
      })()
    })
    return true
  }
}
