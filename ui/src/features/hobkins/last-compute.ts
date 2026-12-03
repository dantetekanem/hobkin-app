import { poolTargetOf, type PoolTarget, type PoolWorkspace } from '#shared/protocol/pool.ts'

export interface ComputeScope {
  home: string | null
  project: string | null
  form: 'chat' | 'ludicrous'
}

/** Form defaults only. Neither reading nor saving a choice grants permission to send a job. */
export interface ComputeChoices {
  machine: PoolTarget | null
  subagents: PoolTarget | null
  workspace?: PoolWorkspace
  projectSource?: string
}

type WindowStorage = Pick<Storage, 'getItem' | 'setItem'>
const local = (): ComputeChoices => ({ machine: null, subagents: null })

function keyOf({ home, project, form }: ComputeScope): string | null {
  return home && (project || form === 'chat') ? `hobkin-compute:1:${JSON.stringify([home, project, form])}` : null
}

export function lastCompute(scope: ComputeScope, storage?: WindowStorage): ComputeChoices {
  const key = keyOf(scope)
  if (!key) return local()
  try {
    const saved = JSON.parse((storage ?? localStorage).getItem(key) ?? 'null')
    const workspace = saved?.workspace
    return {
      machine: poolTargetOf(saved?.machine), subagents: scope.project ? poolTargetOf(saved?.subagents) : null,
      ...(workspace && typeof workspace.name === 'string' && ['empty', 'project'].includes(workspace.source)
        ? { workspace: { name: workspace.name, source: workspace.source, testing: false }, ...(typeof saved.projectSource === 'string' ? { projectSource: saved.projectSource } : {}) } : {}),
    }
  } catch {
    return local()
  }
}

/** Remember only after a successful launch, not while someone is still choosing or if they cancel. */
export function rememberCompute(scope: ComputeScope, choices: ComputeChoices, storage?: WindowStorage): void {
  const key = keyOf(scope)
  if (!key) return
  try {
    const windowStore = storage ?? localStorage
    windowStore.setItem(key, JSON.stringify({ machine: poolTargetOf(choices.machine), subagents: poolTargetOf(choices.subagents), workspace: choices.workspace && { ...choices.workspace, testing: false }, projectSource: choices.projectSource }))
  } catch { /* Optional window storage must not turn an accepted launch into a retry. */ }
}
