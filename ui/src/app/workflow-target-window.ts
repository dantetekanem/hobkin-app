import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useRoutines } from '@/features/routines/store.ts'
import { workflowRowsOf } from '@/integration/workflows.ts'
import { useView } from './view-store.ts'
import type { UiDriveObservation } from './ui-drive.ts'
import { isWorkflowTargetAction, type WorkflowTargetAction, type WorkflowTargetReceipt } from 'hobkin/src/cli/workflow-target-contract.mjs'

const observations = new WeakMap<HTMLElement, string>()
export function workflowHandoff(control: HTMLElement | null, trusted: boolean) {
  const e = control ? observations.get(control) : undefined
  if (!trusted || !control || !e) return
  // Only the first ordinary native event is correlated. Later human clicks are separate actions.
  observations.delete(control)
  return e
}
const clear = (observation: UiDriveObservation) => observation.visible && observation.owner && !observation.selection && !observation.overlay && !observation.overlayStack?.length && !observation.surface
function exactDefinition(action: WorkflowTargetAction) {
  const state = hostStore.getState()
  if (!isLive(state) || !state.snapshotReady || state.snapshot.connection !== 'connected' || useRoutines.getState().sample !== null) return null
  const owner = action.id.split('/')[0]
  if (!state.integrationCatalog?.some(item => item.id === owner && item.running)) return null
  const rows = workflowRowsOf(state.snapshot.schedules, owner).filter(row => row.id === action.id)
  if (rows.length !== 1 || rows[0]!.enabled !== action.enabled || rows[0]!.starts.some(start => start.kind === 'press') !== action.presses) return null
  const raw = (state.snapshot.schedules as unknown[]).find(row => row && typeof row === 'object' && (row as { id?:unknown }).id === action.id) as Record<string, unknown> | undefined
  if (!raw) return null
  const { nextRun: _next, lastRun: _last, ...definition } = raw
  return JSON.stringify(definition)
}

/** Focus a single existing native workflow control. Never click, toggle, dispatch, send, or confirm. */
export function mountedWorkflowTarget(drawn: (node: Element|null|undefined) => node is HTMLElement, reachable: (node:HTMLElement) => boolean) {
  return (action: WorkflowTargetAction, before: UiDriveObservation, mayAct:()=>boolean) => {
    if (!isWorkflowTargetAction(action) || !mayAct() || !clear(before) || before.screen === 'connect') return
    const original = hostStore.getState(), definition = exactDefinition(action)
    if (!definition) return
    const current = () => {
      const state = hostStore.getState()
      return mayAct() && state.home === original.home && state.owner === original.owner && state.epoch === original.epoch && exactDefinition(action) === definition
    }
    if (before.routeKey !== 'routines') {
      useView.getState().openScreen('routines')
      if (!current()) return
      useView.getState().engageCanvas()
    }
    let owner: Element | undefined, focused: HTMLElement | undefined
    return (next: UiDriveObservation): WorkflowTargetReceipt|'pending'|'unavailable' => {
      if (!current() || !clear(next)) return 'unavailable'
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
      return { handoff, id:action.id, operation:action.operation, enabled:action.enabled, presses:action.presses, handedOff:true, executed:false }
    }
  }
}
