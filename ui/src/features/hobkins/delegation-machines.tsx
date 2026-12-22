import { useState, useSyncExternalStore } from 'react'
import type { CommandArgs } from '#shared/commands/registry.ts'
import { NATIVE_MAC_ENGINE, poolTargetOf, type PoolCapability, type PoolMachine, type PoolTarget, type PoolWorkspace } from '#shared/protocol/pool.ts'
import { computeRevision, lastCompute, subscribeCompute, validWorkerFolder, type ComputeChoices, type ComputeScope } from './last-compute.ts'
import type { PoolReading } from '@/lib/host/pool.ts'

function capacity({ reachable, free, slots }: PoolMachine): string {
  const total = `${slots} ${slots === 1 ? 'slot' : 'slots'}`
  if (reachable === false) return `Offline · ${total}`
  if (reachable !== true) return `Status unknown · ${total}`
  return `${free} of ${total} free${free === 0 ? ' · Busy' : ''}`
}

function emptyMessage(status: PoolReading['status']): string {
  if (status === 'older-host') return 'Worker status needs a newer host. Restart Hobkin when your agents are idle.'
  if (status === 'loading') return 'Reading worker status…'
  if (status === 'unavailable') return 'Machine status unavailable.'
  return 'No destinations paired yet.'
}

const valueOf = (target: PoolTarget | null) => target ? JSON.stringify([target.name, target.workerId, target.pairedAt, target.pairingId]) : 'local'
const same = (machine: PoolMachine, target: PoolTarget) => valueOf(poolTargetOf(machine)) === valueOf(target)
export const destinationName = (target: PoolTarget | null) => target?.name ?? 'This Mac'

/** Why a machine cannot take this launch, in a few words, or null when it can. */
function whyUnavailable(machine: PoolMachine, capability: PoolCapability, allowed: boolean, projectGrant = true): string | null {
  if (machine.revoked) return 'Removed'
  if (!poolTargetOf(machine) || machine.capabilities?.includes(capability) !== true) return 'Needs a worker update'
  if (projectGrant && !machine.eligible) return 'Not allowed'
  if (!allowed) return 'Not for this mode'
  if (machine.reachable === false) return 'Offline'
  if (machine.reachable !== true) return 'Status unknown'
  return machine.free > 0 ? null : 'Busy'
}

function available(machine: PoolMachine, capability: PoolCapability, allowed: boolean, projectGrant = true) {
  return whyUnavailable(machine, capability, allowed, projectGrant) === null
}

function valid(reading: PoolReading, target: PoolTarget | null, capability: PoolCapability, allowed: boolean, projectGrant = true) {
  return !target || reading.snapshot?.machines.some(machine => same(machine, target) && available(machine, capability, allowed, projectGrant)) === true
}

export function soleAvailableWorker(reading: PoolReading, allowed: boolean): PoolTarget | null {
  if (reading.status !== 'live') return null
  const candidates = reading.snapshot?.machines.filter(machine => available(machine, 'workspace-chat-v1', allowed, false)) ?? []
  return candidates.length === 1 ? poolTargetOf(candidates[0]) : null
}

/** What a native Mac runs, in the words the form shows. Its engine is fixed, whatever the form's own model is. */
export const NATIVE_MAC_MODEL_NAME = 'Gemini 4 Neon High'
const isNativeMac = (machine: PoolMachine) => machine.capabilities?.includes('native-mac-v1') === true

/** A native Mac takes a project's committed files, so it needs a project folder as well as what any worker needs. */
const whyNoNativeMac = (machine: PoolMachine, project: boolean) => whyUnavailable(machine, 'native-mac-v1', true, false) ?? (!project ? 'Needs a project folder' : machine.eligible ? null : 'Not allowed')

/** Why this exact native Mac cannot take the launch now, or null when it can. */
export function nativeMacProblem(reading: PoolReading, target: PoolTarget, project: string | null): string | null {
  if (reading.status !== 'live') return emptyMessage(reading.status)
  const machine = reading.snapshot.machines.find(machine => same(machine, target))
  return machine ? whyNoNativeMac(machine, project !== null) : 'Unavailable'
}

/** The whole launch on a native Mac, or null when it cannot start there. It never becomes a launch anywhere else. */
export function nativeMacArgs(reading: PoolReading, target: PoolTarget, project: string | null, text?: string): CommandArgs<'hobkin.start'> | null {
  if (project === null || nativeMacProblem(reading, target, project) !== null) return null
  const words = text?.trim()
  return { cwd: project, engine: { ...NATIVE_MAC_ENGINE }, machine: target, ...(words ? { text: words } : {}) }
}

/** A named folder can be usable before its worker has a verified test runner. */
export function hasTestRunner(reading: PoolReading, target: PoolTarget | null) {
  return !!target && reading.snapshot?.machines.some(machine => same(machine, target) && !machine.revoked && machine.capabilities?.includes('test-chat-v1')) === true
}

export { validWorkerFolder } from './last-compute.ts'

export function workspaceCapability(workspace: PoolWorkspace): PoolCapability {
  return workspace.testing ? 'test-chat-v1' : 'workspace-chat-v1'
}

export function chatComputeArgs(reading: PoolReading, { machine, subagents }: ComputeChoices, allowed: boolean, workspace?: PoolWorkspace) {
  if (machine && subagents) return null
  if (workspace && machine && !validWorkerFolder(workspace.name)) return null
  if (!valid(reading, machine, workspace ? workspaceCapability(workspace) : 'durable-chat-v1', allowed, workspace?.source !== 'empty')) return null
  if (!valid(reading, subagents, 'owned-subagent-v1', allowed)) return null
  return { ...(machine ? { machine, ...(workspace ? { workspace } : {}) } : {}), ...(subagents ? { subagentMachine: subagents } : {}) }
}

export function packetComputeArgs(reading: PoolReading, workerMachine: PoolTarget | null, runId: string, allowed: boolean) {
  if (!workerMachine) return {}
  return runId && valid(reading, workerMachine, 'ludicrous-packet-v1', allowed) ? { workerMachine, runId } : null
}

/** What a worker gets from the chosen Folder: a project's committed files, in a folder named for it, or an empty workspace. */
export function workerWorkspace(project: string | null, testing: boolean): PoolWorkspace {
  if (!project) return { name: 'workspace', source: 'empty', testing }
  const base = project.split(/[/\\]/).filter(Boolean).at(-1) ?? ''
  const name = base.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '').slice(0, 48)
  return { name: validWorkerFolder(name) ? name : 'workspace', source: 'project', testing }
}

/** Where a launch on external compute goes: the conversation on a worker, with or without builds and tests, subagents on one, or a native Mac. */
export interface WorkerPick { machine: PoolTarget | null; subagents: PoolTarget | null; mac: PoolTarget | null; testing: boolean }
const NO_PICK: WorkerPick = { machine: null, subagents: null, mac: null, testing: false }

interface WorkerOption { value: string; words: string; why: string | null; pick: WorkerPick | null }

/** Every choice one machine offers. A native Mac offers itself, and Pi only when it is also a Pi worker. */
function optionsOf(machine: PoolMachine, allowed: boolean, project: boolean): WorkerOption[] {
  const target = poolTargetOf(machine)
  const key = target ? valueOf(target) : `unsupported:${machine.name}`
  const has = (capability: PoolCapability) => machine.capabilities?.includes(capability) === true
  const option = (kind: string, words: string, why: string | null, pick: Partial<WorkerPick>): WorkerOption =>
    ({ value: `${kind}:${key}`, words, why, pick: target ? { ...NO_PICK, ...pick } : null })
  return [
    ...(isNativeMac(machine) ? [option('mac', `${machine.name} · ${NATIVE_MAC_MODEL_NAME}`, whyNoNativeMac(machine, project), { mac: target })] : []),
    ...(!isNativeMac(machine) || has('workspace-chat-v1') ? [option('chat', machine.name, whyUnavailable(machine, 'workspace-chat-v1', allowed, project), { machine: target })] : []),
    ...(has('test-chat-v1') ? [option('test', `${machine.name} · builds and tests`, whyUnavailable(machine, 'test-chat-v1', allowed, project), { machine: target, testing: true })] : []),
    ...(project && has('owned-subagent-v1') ? [option('sub', `This Mac · subagents on ${machine.name}`, whyUnavailable(machine, 'owned-subagent-v1', allowed), { subagents: target })] : []),
  ]
}

/**
 * The one choice of external compute, on the row of the box that turns it on, so turning it on adds no row: each machine
 * for the conversation, the same machine with builds and tests when it has a verified runner, and, with a project chosen,
 * subagents on it while the conversation stays on this Mac. A native Mac names the engine it runs. A machine that cannot
 * take the launch says why, and a choice the pool no longer offers stays shown as unavailable until another is made.
 */
export function WorkerChoice({ reading, pick, allowed, project, onChoose }: {
  reading: PoolReading; pick: WorkerPick; allowed: boolean; project: boolean; onChoose: (pick: WorkerPick) => void
}) {
  const machines = reading.snapshot?.machines ?? []
  const options = machines.flatMap(machine => optionsOf(machine, allowed, project))
  const chosen = pick.mac ?? pick.machine ?? pick.subagents
  const kind = pick.mac ? 'mac' : pick.subagents ? 'sub' : pick.testing ? 'test' : 'chat'
  const value = chosen ? `${kind}:${valueOf(chosen)}` : ''
  const missing = chosen && !options.some(option => option.value === value)
  const placeholder = reading.status !== 'live' ? emptyMessage(reading.status) : machines.length ? 'Choose a worker' : 'No machines yet. Add one in Settings.'
  return (
    <select aria-label="Worker" className="h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-2 text-sm" value={value} onChange={event => {
      const option = options.find(option => option.value === event.target.value)
      if (option?.pick && option.why === null) onChoose(option.pick)
    }}>
      <option value="" disabled>{placeholder}</option>
      {missing ? <option disabled value={value}>{chosen.name} · Unavailable (choose again)</option> : null}
      {options.map(({ value, words, why }) => <option key={value} value={value} disabled={why !== null}>{why ? `${words} · ${why}` : words}</option>)}
    </select>
  )
}

/** What a native Mac launch does, in place of the model list it does not use, so the user approves it before Start. */
export function NativeMacScope({ id, name, folder }: { id: string; name: string; folder: string | null }) {
  return (
    <div id={id} className="flex min-w-0 flex-col gap-3 rounded-2xl bg-surface-2 px-3.5 py-3 text-[13px] leading-relaxed text-muted-foreground">
      <p>
        <span className="block font-heading text-[14px] font-semibold tracking-[-0.01em] text-foreground">Antigravity · {NATIVE_MAC_MODEL_NAME}</span>
        Fixed for a chat on {name}. Your model for This Mac stays as it was.
      </p>
      <p>{folder ? `Sends the committed files of ${folder}, filtered, and your message to an isolated folder on ${name}.` : `Choose a project folder. ${name} takes no chat from Home.`}</p>
      <p>The agent may run commands and tests there. Its changes and evidence come back for your review. Nothing is applied to your folder.</p>
    </div>
  )
}

/** Keep temporary choices scoped to this form; stored choices never submit anything. */
export function useComputeChoices(scope: ComputeScope) {
  useSyncExternalStore(subscribeCompute, computeRevision, computeRevision)
  const key = JSON.stringify(scope)
  const [draft, setDraft] = useState<{ key: string; choices: ComputeChoices } | null>(null)
  const choices = draft?.key === key ? draft.choices : lastCompute(scope)
  return [choices, (next: ComputeChoices) => setDraft({ key, choices: next })] as const
}

export function ComputePicker({ label, reading, target, capability, allowed, projectGrant = true, externalOnly = false, localLabel, onChoose }: {
  label: string; reading: PoolReading; target: PoolTarget | null; capability: PoolCapability; allowed: boolean; projectGrant?: boolean; externalOnly?: boolean; localLabel?: string; onChoose: (target: PoolTarget | null) => void
}) {
  const machines = reading.snapshot?.machines ?? []
  const missing = target && !machines.some(machine => same(machine, target))
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="eyebrow">{label}</span>
      <select className="h-9 rounded-lg border border-border bg-background px-2 text-sm" value={valueOf(target)} onChange={event => {
        if (event.target.value === 'local') { if (!externalOnly) onChoose(null); return }
        const option = machines.find(machine => valueOf(poolTargetOf(machine)) === event.target.value)
        if (option && available(option, capability, allowed, projectGrant)) onChoose(poolTargetOf(option))
      }}>
        {externalOnly ? <option disabled value="local">Choose a worker</option> : <option value="local">{localLabel ?? (capability === 'owned-subagent-v1' ? 'Local subagents only' : 'This Mac (local)')}</option>}
        <optgroup label="External compute">
          {missing ? <option disabled value={valueOf(target)}>{target.name} · Unavailable (choose again)</option> : null}
          {machines.filter(machine => !isNativeMac(machine) || machine.capabilities?.includes(capability)).map(machine => {
            const pairing = poolTargetOf(machine)
            const status = (projectGrant && !machine.eligible) || machine.revoked ? (externalOnly ? 'Not allowed' : 'Not allowed for this folder')
              : !machine.capabilities?.includes(capability) || !pairing ? 'Worker update or setup required'
              : !allowed ? 'Unavailable for this launch' : capacity(machine)
            return <option key={machine.name} value={pairing ? valueOf(pairing) : `unsupported:${machine.name}`} disabled={!available(machine, capability, allowed, projectGrant)}>{machine.name} · {status}</option>
          })}
        </optgroup>
      </select>
      {reading.status !== 'live' || machines.length === 0 ? <span className="text-[12px] text-muted-foreground">{emptyMessage(reading.status)}</span> : null}
    </label>
  )
}
