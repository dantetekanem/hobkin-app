import { isObject } from '#shared/remote/canonical.ts'
import type { VoiceHostSeat, VoiceToolResult } from '../voice/tools.ts'
import { RemoteVoiceLeases, requireLivePrincipal, type RemoteVoicePrincipal, type VoicePrincipal } from './leases.ts'
import { displayLabel, gatherRemoteBrain, hasGrant, tierOne, visibleMetadata } from './principal.ts'
import type { Intent, RestrictedTarget } from './runtime.ts'

function admitted(ok: unknown): asserts ok {
  if (!ok) throw Error('Remote operation not admitted')
}
function bounded(value: unknown, bytes: number): value is string {
  return (
    typeof value === 'string' &&
    value.length <= bytes &&
    value.trim().length > 0 &&
    Buffer.byteLength(value) <= bytes &&
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)
  )
}
function identifier(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(id)
}
function exact(o: Record<string, unknown>, names: readonly string[]) {
  return Object.keys(o).length === names.length && names.every((n) => Object.hasOwn(o, n))
}

/** Actual destination is fixed by the selected handler; a request cannot override it. */
function checkTierOne(p: RemoteVoicePrincipal, kind: string, args: Record<string, unknown>) {
  admitted(isObject(args) && Object.hasOwn(tierOne, kind) && hasGrant(p, tierOne[kind]))
  switch (kind) {
    case 'list_action_items':
    case 'list_reports':
    case 'list_agents':
    case 'read_recent_chat':
      admitted(exact(args, []))
      break
    case 'read_report':
    case 'read_agent':
      admitted(exact(args, ['id']) && identifier(args.id))
      break
    case 'think':
      admitted(exact(args, ['request']) && bounded(args.request, 4096))
      break
    case 'search_memory':
      admitted(exact(args, ['query']) && bounded(args.query, 256))
      break
    case 'save_remote_note':
      admitted(exact(args, ['text']) && bounded(args.text, 4096))
      break
    default:
      admitted(false)
  }
}

/** The only remote voice host calls made without a signed challenge. No delegation, local
 * memory API, conversation.send, browser, journal mutation, or raw transcript reader here. */
export async function executeRemoteTool(
  seat: VoiceHostSeat,
  p: RemoteVoicePrincipal,
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<VoiceToolResult> {
  checkTierOne(p, name, args)
  const current = () => {
    requireLivePrincipal(p)
    signal?.throwIfAborted()
  }
  current()
  let output: Record<string, unknown>
  try {
    switch (name) {
      case 'list_agents': {
        if (seat.listRemoteAgents) {
          const items = await seat.listRemoteAgents(p)
          output = { agents: items.slice(0, 32) }
        } else {
          output = { agents: (await gatherRemoteBrain(seat, p)).agents }
        }
        break
      }
      case 'read_agent': {
        admitted(seat.readRemoteAgent && typeof args.id === 'string')
        const detail = await seat.readRemoteAgent(args.id, p)
        admitted(detail)
        output = { agent: detail }
        break
      }
      case 'think': {
        admitted(seat.askRemoteBrain && typeof args.request === 'string')
        current()
        const thought = await seat.askRemoteBrain(args.request, p, signal)
        admitted(thought && bounded(thought.answer, 8192))
        output = { answer: thought.answer }
        break
      }
      case 'list_action_items': {
        const list = await seat.listActionItems?.()
        output = {
          items: (list?.items ?? [])
            .slice(0, 32)
            .filter((r) => visibleMetadata(r) && identifier(r.id))
            .map((r) => ({ id: r.id, title: displayLabel(r.title, 'Action Item') })),
        }
        break
      }
      case 'read_report':
      case 'list_reports': {
        const rows = (seat.listReportsAndActions?.().reports ?? [])
          .slice(0, 128)
          .filter((r) => visibleMetadata(r) && identifier(r.id))
        const project = (r: (typeof rows)[number]) => ({
          id: r.id,
          title: displayLabel(r.title, 'Report'),
          read: r.read === true,
        })
        if (name === 'read_report') {
          const r = rows.find((r) => r.id === args.id)
          admitted(r)
          output = { report: project(r) }
        } else output = { reports: rows.slice(0, 32).map(project) }
        break
      }
      case 'read_recent_chat': {
        const rows = (await seat.readRemoteChat?.(p)) ?? []
        output = {
          messages: rows
            .slice(-8)
            .filter((r) => ['assistant', 'user'].includes(r.role) && bounded(r.text, 512))
            .map((r) => ({ role: r.role, text: r.text })),
        }
        break
      }
      case 'search_memory': {
        admitted(typeof args.query === 'string')
        const rows = (await seat.searchRemoteMemory?.(args.query, p)) ?? []
        output = {
          matches: rows
            .slice(0, 8)
            .filter((r) => bounded(r.text, 512))
            .map((r) => ({ text: r.text })),
        }
        break
      }
      case 'save_remote_note': {
        admitted(seat.saveRemoteNote && typeof args.text === 'string')
        current()
        const receipt = await seat.saveRemoteNote(args.text, p)
        admitted(receipt.saved === true)
        output = { saved: true }
        break
      }
      default:
        throw Error('Remote operation not admitted')
    }
  } catch {
    throw Error('Remote operation unavailable')
  } // Never echo a path, upstream payload or seat error.
  current()
  return { output, summary: 'Remote operation completed' }
}

interface Scope {
  readonly project: string
  readonly task: string
  readonly allowedEffects: readonly string[]
}
interface Delegated {
  readonly kind: 'delegated'
  readonly scope: Scope
}
const parents = new WeakMap<Delegated, RemoteVoicePrincipal>()
const delegateReads = ['list_agents', 'list_action_items', 'list_reports', 'read_report']

export function restrictDelegation(caller: RemoteVoicePrincipal | Delegated, scope: Scope): Delegated {
  const p = caller.kind === 'delegated' ? parents.get(caller) : caller
  admitted(p && p.kind === 'remote')
  requireLivePrincipal(p)
  admitted(
    identifier(scope.project) &&
      bounded(scope.task, 4096) &&
      Array.isArray(scope.allowedEffects) &&
      scope.allowedEffects.length <= delegateReads.length &&
      scope.allowedEffects.every((e) => delegateReads.includes(e) && hasGrant(p, tierOne[e])),
  )
  if (caller.kind === 'delegated')
    admitted(
      scope.project === caller.scope.project &&
        scope.task === caller.scope.task &&
        scope.allowedEffects.every((e) => caller.scope.allowedEffects.includes(e)),
    )
  const restricted = Object.freeze({
    kind: 'delegated' as const,
    scope: Object.freeze({
      project: scope.project,
      task: scope.task,
      allowedEffects: Object.freeze([...scope.allowedEffects]),
    }),
  })
  parents.set(restricted, p)
  return restricted
}

type Action = { kind: string } & Record<string, unknown>
interface DispatcherOptions {
  leases: RemoteVoiceLeases
  resolveTarget?: (id: string) => Promise<unknown>
  ownerApprovalCache?: (id: string) => boolean
  commit: (action: Action, caller: VoicePrincipal | Delegated, guard: () => void) => unknown
}

/** For scoped downstream executors. A delegated handle does not expose its parent. A supplied
 * tool name is not authority: only typed Tier 1 operations with their exact arguments can run.
 * Tier 2 never flows through this path, and unknown operations (including Tier 3) fail closed. */
export class RemoteEffectDispatcher {
  readonly #options: DispatcherOptions
  constructor(options: DispatcherOptions) {
    this.#options = Object.freeze({ ...options })
  }
  async execute(caller: VoicePrincipal | Delegated, action: Action) {
    const p = caller.kind === 'delegated' ? parents.get(caller) : caller
    admitted(p)
    const { leases, commit } = this.#options
    const guard = () => {
      admitted(leases.active?.principal === p)
      requireLivePrincipal(p)
    }
    guard()
    if (p.kind === 'local') return commit(action, p, guard) // The owner's normal handler still enforces its existing consent.
    const { kind, project, ...args } = action
    if (caller.kind === 'delegated')
      admitted(project === caller.scope.project && caller.scope.allowedEffects.includes(kind))
    else admitted(project === undefined || identifier(project))
    checkTierOne(p, kind, args)
    return commit(Object.freeze({ kind, ...(project === undefined ? {} : { project }), ...args }), caller, guard)
  }
}

/** Validate the host resolver's *actual* immutable effect descriptor, not a claimed category
 * in a request. Extra routing, persistence, rule, or dispatch fields are never interpreted. */
export function checkApprovalTarget(
  p: RemoteVoicePrincipal,
  intent: Intent,
  target: RestrictedTarget | null,
  restrictedExecutor: boolean,
): asserts target is RestrictedTarget {
  admitted(
    hasGrant(p, 'approvals') &&
      target &&
      target.id === intent.targetId &&
      identifier(target.id) &&
      Number.isSafeInteger(intent.revision) &&
      intent.revision >= 0 &&
      target.revision === intent.revision,
  )
  admitted(
    Object.keys(intent).length === 5 &&
      isObject(intent.parameters) &&
      bounded(intent.summary, 8192) &&
      !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(intent.summary),
  )
  admitted(
    Object.keys(target).every((k) => ['id', 'revision', 'ref', 'effect', 'destination', 'choices'].includes(k)) &&
      (!Object.hasOwn(target, 'ref') || (typeof target.ref === 'string' && /^[0-9a-f]{64}$/.test(target.ref))),
  )
  admitted(intent.summary.includes(intent.targetId))
  const params = intent.parameters
  switch (intent.kind) {
    case 'answer_action_item': {
      admitted(
        hasGrant(p, 'agents_read') &&
          exact(params, ['answer']) &&
          typeof params.answer === 'string' &&
          intent.summary.includes(params.answer) &&
          Array.isArray(target.choices) &&
          target.choices.includes(params.answer),
      )
      if (target.effect === 'record_action_done') {
        // The native resolver certifies an open non-routine Action Item, not an answer-routing destination.
        admitted(
          target.destination === 'local_action_journal' && target.choices.length === 1 && params.answer === 'done',
        )
      } else {
        admitted(
          target.effect === 'choose_draft_title' &&
            target.destination === 'local_draft' &&
            target.choices.length <= 2 &&
            target.choices.every((c) => c === 'short' || c === 'long'),
        )
      }
      return
    }
    case 'send_main_chat':
      admitted(
        restrictedExecutor &&
          hasGrant(p, 'chat') &&
          target.effect === intent.kind &&
          target.destination === 'restricted_main_chat' &&
          exact(params, ['prompt']) &&
          bounded(params.prompt, 4096) &&
          intent.summary.includes(params.prompt),
      )
      return
    case 'start_scoped_agent':
      admitted(
        restrictedExecutor &&
          hasGrant(p, 'agents_read') &&
          target.effect === intent.kind &&
          target.destination === 'restricted_agent' &&
          exact(params, ['task']) &&
          bounded(params.task, 4096) &&
          intent.summary.includes(params.task),
      )
      return
    default:
      admitted(false)
  }
}
