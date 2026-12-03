export interface RoutineAlertPreferences {
  approvedAt: number | null
  chime: boolean
}

const prefix = 'hobkin-routine-alert:'
const changed = 'hobkin-routine-alert-preferences-changed'
const off = (): RoutineAlertPreferences => ({ approvedAt: null, chime: false })
const keyFor = (home: string, routineId: string) => prefix + JSON.stringify([home, routineId])

function read(home: string, routineId: string): RoutineAlertPreferences {
  const stored = window.localStorage.getItem(keyFor(home, routineId))
  let value: unknown
  try { value = JSON.parse(stored ?? 'null') } catch { return off() }
  if (!value || typeof value !== 'object' || !('approvedAt' in value)) return off()
  if (typeof value.approvedAt !== 'number' || !Number.isSafeInteger(value.approvedAt) || value.approvedAt <= 0 || value.approvedAt > Date.now()) return off()
  return { approvedAt: value.approvedAt, chime: 'chime' in value && value.chime === true }
}

export function getRoutineAlertPreferences(home: string, routineId: string): RoutineAlertPreferences {
  if (!home || !routineId) return off()
  try { return read(home, routineId) } catch { return off() }
}

function update(home: string, routineId: string, change: (before: RoutineAlertPreferences) => RoutineAlertPreferences | null): boolean {
  if (!home || !routineId) return false
  try {
    const next = change(read(home, routineId))
    if (next === null) return false
    window.localStorage.setItem(keyFor(home, routineId), JSON.stringify(next))
  } catch { return false }
  window.dispatchEvent(new Event(changed))
  return true
}

export function setRoutineAlertApproval(home: string, routineId: string, approved: boolean): boolean {
  return update(home, routineId, before => approved ? { ...before, approvedAt: before.approvedAt ?? Date.now() } : off())
}

export function setRoutineAlertChime(home: string, routineId: string, chime: boolean): boolean {
  return update(home, routineId, before => before.approvedAt === null ? null : { ...before, chime })
}

export function subscribeRoutineAlertPreferences(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key?.startsWith(prefix)) listener()
  }
  window.addEventListener(changed, listener)
  window.addEventListener('storage', onStorage)
  return () => {
    window.removeEventListener(changed, listener)
    window.removeEventListener('storage', onStorage)
  }
}
