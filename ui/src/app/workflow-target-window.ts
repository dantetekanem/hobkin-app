import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useRoutines } from '@/features/routines/store.ts'
import { workflowRowsOf, type WorkflowRow } from '@/integration/workflows.ts'
import { useView } from './view-store.ts'
import type { UiDriveObservation } from './ui-drive.ts'
import { isWorkflowTargetAction, isWorkflowTargetId, type WorkflowTargetAction, type WorkflowTargetReceipt } from 'hobkin/src/cli/workflow-target-contract.mjs'

const observations = new WeakMap<HTMLElement, string>()
export function workflowHandoff(control: HTMLElement | null, trusted: boolean) {
  const e = control ? observations.get(control) : undefined
  if (!trusted || !control || !e) return
  // Only the first ordinary native event is correlated. Later human clicks are separate actions.
  observations.delete(control)
  return e
}
const clear = (observation: UiDriveObservation) => observation.visible && observation.owner && !observation.selection && !observation.overlay && !observation.overlayStack?.length && !observation.surface
type WorkflowControl = Pick<WorkflowTargetAction, 'id' | 'enabled' | 'presses' | 'operation'>
function exactDefinition(action: WorkflowControl) {
  const state = hostStore.getState()
  if (!isLive(state) || !state.snapshotReady || state.snapshot.connection !== 'connected' || useRoutines.getState().sample !== null) return null
  const owner = action.id.split('/')[0]
  const integrations = state.integrationCatalog?.filter(item => item.id === owner)
  if (integrations?.length !== 1 || !integrations[0]!.running) return null
  const rows = workflowRowsOf(state.snapshot.schedules, owner).filter(row => row.id === action.id)
  if (rows.length !== 1 || rows[0]!.enabled !== action.enabled || rows[0]!.starts.some(start => start.kind === 'press') !== action.presses) return null
  const definitions = (state.snapshot.schedules as unknown[]).filter(row => row && typeof row === 'object' && (row as { id?:unknown }).id === action.id) as Record<string, unknown>[]
  if (definitions.length !== 1 || definitions[0]!.integration !== owner) return null
  const { nextRun: _next, lastRun: _last, ...definition } = definitions[0]!
  return JSON.stringify(definition)
}

export interface WorkflowSpotlightTarget extends WorkflowControl {
  operation: 'run'
  enabled: true
  presses: true
  integration: string
  name: string
}

const spotlightGuards = new WeakMap<WorkflowSpotlightTarget, () => boolean>()

/** Capture from the live schedules and the integration that supplied this exact row, never its label. */
export function captureWorkflowSpotlightTarget(row: WorkflowRow): WorkflowSpotlightTarget | null {
  if (!row.enabled || !row.starts.some(start => start.kind === 'press') || !isWorkflowTargetId(row.id) || row.id.split('/')[0] !== row.integration) return null
  const target = Object.freeze({ id: row.id, integration: row.integration, name: row.id.split('/')[1]!, operation: 'run' as const, enabled: true as const, presses: true as const })
  const state = hostStore.getState(), definition = exactDefinition(target)
  const owner = state.integrationCatalog?.filter(entry => entry.id === target.integration)
  const projected = workflowRowsOf(state.snapshot.schedules, target.integration).find(item => item.id === target.id)
  if (!definition || owner?.length !== 1 || !owner[0]!.running || !projected || projected.title !== row.title || projected.cadence !== row.cadence || JSON.stringify(projected.starts) !== JSON.stringify(row.starts)) return null
  const current = () => {
    const next = hostStore.getState()
    return next.home === state.home && next.owner === state.owner && next.epoch === state.epoch &&
      next.integrationCatalog?.filter(entry => entry.id === target.integration).length === 1 &&
      next.integrationCatalog?.find(entry => entry.id === target.integration) === owner[0] && exactDefinition(target) === definition
  }
  spotlightGuards.set(target, current)
  return target
}
export function isCurrentWorkflowSpotlightTarget(target: WorkflowSpotlightTarget) {
  return spotlightGuards.get(target)?.() === true
}

/** Focus a single existing native workflow control. Never click, toggle, dispatch, send, or confirm. */
export function mountedWorkflowTarget(drawn: (node: Element|null|undefined) => node is HTMLElement, reachable: (node:HTMLElement) => boolean) {
  return (action: WorkflowTargetAction, before: UiDriveObservation, mayAct:()=>boolean, spotlight?: { target: WorkflowSpotlightTarget; close(): void }) => {
    const soleSpotlight = before.visible && before.owner && before.surface === 'spotlight' && before.overlay === 'spotlight' && before.overlayStack?.length === 1 && before.overlayStack[0] === 'spotlight'
    if (!isWorkflowTargetAction(action) || !mayAct() || Boolean(action.spotlightRef) !== Boolean(spotlight) || (!spotlight ? !clear(before) : !soleSpotlight) || before.screen === 'connect') return
    if (spotlight && (action.id !== spotlight.target.id || action.operation !== spotlight.target.operation || action.enabled !== spotlight.target.enabled || action.presses !== spotlight.target.presses || !isCurrentWorkflowSpotlightTarget(spotlight.target))) return
    const original = hostStore.getState(), definition = exactDefinition(action)
    if (!definition) return
    const current = () => {
      const state = hostStore.getState()
      return mayAct() && state.home === original.home && state.owner === original.owner && state.epoch === original.epoch && exactDefinition(action) === definition && (!spotlight || isCurrentWorkflowSpotlightTarget(spotlight.target))
    }
    if (spotlight) {
      spotlight.close()
      if (!current()) return
    }
    if (before.routeKey !== 'routines') {
      useView.getState().openScreen('routines')
      if (!current()) return
      useView.getState().engageCanvas()
    } else if (spotlight) useView.getState().engageCanvas()
    let owner: Element | undefined, focused: HTMLElement | undefined
    return (next: UiDriveObservation): WorkflowTargetReceipt|'pending'|'unavailable' => {
      if (!current()) return 'unavailable'
      if (spotlight && next.visible && next.overlay === 'closing-spotlight' && next.overlayStack?.every(layer => layer === 'closing-spotlight' || layer === 'spotlight')) return 'pending'
      if (!clear(next)) return 'unavailable'
      if (next.routeKey !== 'routines' || !(next.owner instanceof Element)) return 'pending'
      if (owner && owner !== next.owner) return 'unavailable'
      owner = next.owner
      const roots = [...owner.querySelectorAll('[data-workflows]')]
      if (roots.length !== 1) return 'pending'
      const rows = [...roots[0]!.querySelectorAll<HTMLElement>('[data-workflow-row]')].filter(row => row.dataset.workflowRow === action.id)
      if (rows.length !== 1) return 'pending'
      const row = rows[0]!
      if (row.dataset.workflowEnabled !== String(action.enabled) || row.dataset.workflowPressable !== String(action.presses)) return 'unavailable'
      const controls = row.querySelectorAll<HTMLElement>(`[data-workflow-control="${action.operation === 'run' ? 'run' : 'switch'}"]`)
      if (controls.length !== 1) return 'unavailable'
      const control = controls[0]!
      if (control.matches(':disabled,[aria-disabled="true"]') || control.tabIndex < 0 || control.closest('[inert],[hidden],[aria-hidden="true"],[data-base-ui-inert]')) return 'unavailable'
      if (action.operation !== 'run' && control.getAttribute('aria-checked') !== String(action.enabled)) return 'unavailable'
      if (focused && focused !== control) return 'unavailable'
      if (!focused) {
        if (!current()) return 'unavailable'
        control.scrollIntoView({ block:'center', behavior:'instant' })
        if (!drawn(control) || !reachable(control)) return 'pending'
        if (!current()) return 'unavailable'
        control.focus({ preventScroll:true })
        focused = control
      }
      if (!current() || !drawn(control) || !reachable(control) || control.ownerDocument.activeElement !== control) return 'unavailable'
      const handoff = crypto.randomUUID()
      observations.set(control,handoff)
      return { handoff, id:action.id, operation:action.operation, enabled:action.enabled, presses:action.presses, handedOff:true, executed:false, ...(action.spotlightRef ? {spotlightRef:action.spotlightRef} : {}) }
    }
  }
}
