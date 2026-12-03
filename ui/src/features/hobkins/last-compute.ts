import { poolTargetOf, type PoolTarget } from '#shared/protocol/pool.ts'

export interface ComputeScope {
  home: string | null
  project: string | null
  form: 'chat' | 'ludicrous'
}

/** Form defaults only. Neither reading nor saving a choice grants permission to send a job. */
export interface ComputeChoices {
  machine: PoolTarget | null
  subagents: PoolTarget | null
}

type WindowStorage = Pick<Storage, 'getItem' | 'setItem'>
const local = (): ComputeChoices => ({ machine: null, subagents: null })

function keyOf({ home, project, form }: ComputeScope): string | null {
  return home && project ? `hobkin-compute:1:${JSON.stringify([home, project, form])}` : null
}

export function lastCompute(scope: ComputeScope, storage?: WindowStorage): ComputeChoices {
  const key = keyOf(scope)
  if (!key) return local()
  try {
    const saved = JSON.parse((storage ?? localStorage).getItem(key) ?? 'null')
    return { machine: poolTargetOf(saved?.machine), subagents: poolTargetOf(saved?.subagents) }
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
    windowStore.setItem(key, JSON.stringify({ machine: poolTargetOf(choices.machine), subagents: poolTargetOf(choices.subagents) }))
  } catch { /* Optional window storage must not turn an accepted launch into a retry. */ }
}
