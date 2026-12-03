import { useState } from 'react'
import { poolTargetOf, type PoolCapability, type PoolMachine, type PoolTarget, type PoolWorkspace } from '#shared/protocol/pool.ts'
import { lastCompute, type ComputeChoices, type ComputeScope } from './last-compute.ts'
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

function available(machine: PoolMachine, capability: PoolCapability, allowed: boolean, projectGrant = true) {
  if (!allowed || machine.revoked || (projectGrant && !machine.eligible) || !poolTargetOf(machine)) return false
  return machine.reachable === true && machine.free > 0 && machine.capabilities?.includes(capability) === true
}

function valid(reading: PoolReading, target: PoolTarget | null, capability: PoolCapability, allowed: boolean, projectGrant = true) {
  return !target || reading.snapshot?.machines.some(machine => same(machine, target) && available(machine, capability, allowed, projectGrant)) === true
}

/** A named folder can be usable before its worker has a verified test runner. */
export function hasTestRunner(reading: PoolReading, target: PoolTarget | null) {
  return !!target && reading.snapshot?.machines.some(machine => same(machine, target) && !machine.revoked && machine.capabilities?.includes('test-chat-v1')) === true
}

export const validWorkerFolder = (name: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(name)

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

/** Keep temporary choices scoped to this form; stored choices never submit anything. */
export function useComputeChoices(scope: ComputeScope) {
  const key = JSON.stringify(scope)
  const [draft, setDraft] = useState<{ key: string; choices: ComputeChoices } | null>(null)
  const choices = draft?.key === key ? draft.choices : lastCompute(scope)
  return [choices, (next: ComputeChoices) => setDraft({ key, choices: next })] as const
}

export function ComputePicker({ label, reading, target, capability, allowed, projectGrant = true, workersOnly = false, onChoose }: {
  label: string; reading: PoolReading; target: PoolTarget | null; capability: PoolCapability; allowed: boolean; projectGrant?: boolean; workersOnly?: boolean; onChoose: (target: PoolTarget | null) => void
}) {
  const machines = reading.snapshot?.machines ?? []
  const selected = target && machines.find(machine => same(machine, target))
  const missing = target && !selected
  const canChoose = (machine: PoolMachine) => workersOnly
    ? !machine.revoked && !!poolTargetOf(machine) // The user can inspect a paired worker even when Start is unavailable.
    : available(machine, capability, allowed, projectGrant)
  return (
    <label className="flex min-w-0 flex-col gap-1.5">
      <span className="eyebrow">{label}</span>
      <select className="h-9 rounded-lg border border-border bg-background px-2 text-sm" value={valueOf(target)} onChange={event => {
        if (event.target.value === 'local') {
          if (!workersOnly) onChoose(null)
          return
        }
        const option = machines.find(machine => valueOf(poolTargetOf(machine)) === event.target.value)
        if (option && canChoose(option)) onChoose(poolTargetOf(option))
      }}>
        {(!workersOnly || !target) && <option value="local" disabled={workersOnly}>{workersOnly ? 'Choose a worker…' : 'This Mac (local)'}</option>}
        <optgroup label="External compute">
          {missing ? <option disabled value={valueOf(target)}>{target.name} · Unavailable (choose again)</option> : null}
          {machines.map(machine => {
            const pairing = poolTargetOf(machine)
            const status = (projectGrant && !machine.eligible) || machine.revoked ? 'Not allowed for this folder'
              : !machine.capabilities?.includes(capability) || !pairing ? 'Worker update or setup required'
              : !allowed ? 'Unavailable for this launch' : capacity(machine)
            return <option key={machine.name} value={pairing ? valueOf(pairing) : `unsupported:${machine.name}`} disabled={!canChoose(machine)}>{machine.name} · {status}</option>
          })}
        </optgroup>
      </select>
      {workersOnly && selected && !selected.revoked && !selected.capabilities?.includes(capability) && (
        <span className="text-[12px] text-muted-foreground">Update {selected.name} to {capability === 'owned-subagent-v1' ? 'run subagents' : 'start a chat'} there.</span>
      )}
      {reading.status !== 'live' || machines.length === 0 ? <span className="text-[12px] text-muted-foreground">{emptyMessage(reading.status)}</span> : null}
    </label>
  )
}
