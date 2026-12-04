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
type Row = Omit<ComputeScope, 'home'> & ComputeChoices
const PREFIX = 'hobkin-compute:1:'
const offlineKey = (home: string) => 'hobkin-compute-defaults:' + home
const MAX_ROWS = 32
const local = (): ComputeChoices => ({ machine: null, subagents: null })
export const validWorkerFolder = (name: string) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(name)
const validProject = (v: unknown): v is string => typeof v === 'string' && v.startsWith('/') && v.length <= 4096 && !v.includes('\0')

function keyOf({ home, project, form }: ComputeScope): string | null {
  return home && (validProject(project) || (project === null && form === 'chat')) ? PREFIX + JSON.stringify([home, project, form]) : null
}

function choicesOf(value: unknown, project: string | null): ComputeChoices {
  const saved = (value ?? {}) as Partial<ComputeChoices>
  const workspace = saved.workspace
  return {
    machine: poolTargetOf(saved.machine), subagents: project ? poolTargetOf(saved.subagents) : null,
    ...(workspace && typeof workspace.name === 'string' && validWorkerFolder(workspace.name) && workspace.source === (project ? 'project' : 'empty')
      ? { workspace: { name: workspace.name, source: workspace.source, testing: false }, ...(validProject(saved.projectSource) ? { projectSource: saved.projectSource } : {}) } : {}),
  }
}

function stored(storage: WindowStorage, key: string, project: string | null): ComputeChoices {
  try { return choicesOf(JSON.parse(storage.getItem(key) ?? 'null'), project) } catch { return local() }
}

const byHome = new Map<string, Map<string, Row>>()
const listeners = new Set<() => void>()
let revision = 0
function changed() { revision++; for (const listener of listeners) listener() }
export const computeRevision = () => revision
export function subscribeCompute(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener) }

function rowsOf(value: unknown, home: string): Map<string, Row> {
  const rows = new Map<string, Row>()
  for (const item of Array.isArray(value) ? value.slice(0, MAX_ROWS) : []) {
    if (!item || typeof item !== 'object') continue
    const { project, form } = item
    if (form !== 'chat' && form !== 'ludicrous') continue
    const key = keyOf({ home, project, form })
    if (key) rows.set(key, { project, form, ...choicesOf(item, project) })
  }
  return rows
}

function keepDefaults(home: string, rows: Map<string, Row>) {
  byHome.set(home, rows)
  try { localStorage.setItem(offlineKey(home), JSON.stringify([...rows.values()])) } catch { /* Optional offline mirror. */ }
}

function defaultsFor(home: string): Map<string, Row> {
  const cached = byHome.get(home)
  if (cached) return cached
  const rows = new Map<string, Row>()
  // One-time legacy import. Read values only from keys scoped to this exact home.
  try {
    const kept = JSON.parse(localStorage.getItem(offlineKey(home)) ?? 'null')
    if (Array.isArray(kept)) {
      const read = rowsOf(kept, home)
      byHome.set(home, read)
      return read
    }
    const prefix = PREFIX + '[' + JSON.stringify(home) + ','
    for (let i = 0; i < localStorage.length && rows.size < MAX_ROWS; i++) {
      const key = localStorage.key(i)
      if (!key?.startsWith(prefix)) continue
      try {
        const [, project, form] = JSON.parse(key.slice(PREFIX.length))
        if ((form === 'chat' || form === 'ludicrous') && keyOf({ home, project, form }) === key) {
          rows.set(key, { project, form, ...stored(localStorage, key, project) })
        }
      } catch { /* Ignore malformed legacy keys. */ }
    }
  } catch { /* File-backed settings still work without browser storage. */ }
  byHome.set(home, rows)
  return rows
}

export function readComputeDefaults(home?: string) { return home ? [...defaultsFor(home).values()] : [] }

/** Replace only the named home's form defaults. The surrounding file, never a row inside it, identifies the home. */
export function applyComputeDefaults(value: unknown, home?: string) {
  if (!home) return
  const rows = rowsOf(value, home)
  if (JSON.stringify([...rows.values()]) === JSON.stringify(readComputeDefaults(home))) return
  keepDefaults(home, rows)
  changed()
}

export function lastCompute(scope: ComputeScope, storage?: WindowStorage): ComputeChoices {
  const key = keyOf(scope)
  if (!key || !scope.home) return local()
  const rows = !storage && byHome.get(scope.home)
  if (rows) return choicesOf(rows.get(key), scope.project)
  try { return stored(storage ?? localStorage, key, scope.project) } catch { return local() }
}

/** Remember only after a successful launch, not while someone is still choosing or if they cancel. */
export function rememberCompute(scope: ComputeScope, choices: ComputeChoices, storage?: WindowStorage): void {
  const key = keyOf(scope)
  if (!key || !scope.home) return
  const next = choicesOf(choices, scope.project)
  const rows = !storage && byHome.get(scope.home)
  if (!rows) {
    try { (storage ?? localStorage).setItem(key, JSON.stringify(next)) } catch { /* Offline mirror is optional. */ }
    if (!storage) changed()
    return
  }
  rows.delete(key)
  rows.set(key, { project: scope.project, form: scope.form, ...next })
  if (rows.size > MAX_ROWS) rows.delete(rows.keys().next().value!)
  keepDefaults(scope.home, rows)
  changed()
}
