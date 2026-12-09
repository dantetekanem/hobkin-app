import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useRoutines } from '@/features/routines/store.ts'
import { RECURRENCES } from '@/features/routines/types.ts'
import type { RoutineWindowAction, RoutineWindowReceipt } from 'hobkin/src/cli/routine-window-contract.mjs'
import type { UiDriveObservation } from './ui-drive.ts'
import { routineOutcomeSlot } from './routine-outcome.ts'

// Forget replaced selections or disconnected/changed definitions even if subsequently restored.
useRoutines.subscribe(routineOutcomeSlot.invalidate)
hostStore.subscribe(routineOutcomeSlot.invalidate)

const browseOps = ['row', 'timeline', 'sky']
const controlOps = ['run', 'enable', 'disable']
const recurrenceGroups = RECURRENCES
const isListAction = (action: RoutineWindowAction): action is Extract<RoutineWindowAction, { op: 'view' | 'group-expand' | 'group-collapse' }> =>
  action.op === 'view' || action.op === 'group-expand' || action.op === 'group-collapse'

function mountedRoutineListWindow(
  action: Extract<RoutineWindowAction, { op: 'view' | 'group-expand' | 'group-collapse' }>,
  before: UiDriveObservation,
  mayAct: () => boolean,
  drawn: (node: Element | null | undefined) => node is HTMLElement,
  reachable: (node: HTMLElement) => boolean,
) {
  const host = hostStore.getState(), state = useRoutines.getState()
  if (!isLive(host) || !host.snapshotReady || host.snapshot.connection !== 'connected' || state.sample || state.openId !== null || before.routeKey !== 'routines' || before.selection !== null || !before.owner || typeof (before.owner as HTMLElement).querySelectorAll !== 'function') return
  const owner = before.owner as HTMLElement
  const readViews = (view: string) => {
    const groups = [...owner.querySelectorAll<HTMLElement>('[role="radiogroup"][aria-label="Show"]')]
    if (groups.length !== 1 || !drawn(groups[0])) return
    const radios = [...groups[0]!.querySelectorAll<HTMLElement>('[role="radio"]')]
    const byValue = new Map(radios.map((radio) => [radio.dataset.value, radio]))
    if (radios.length !== 2 || byValue.size !== 2 || !byValue.has('all') || !byValue.has('week') || radios.some((radio) => radio.tagName !== 'BUTTON' || radio.getAttribute('type') !== 'button' || !drawn(radio))) return
    const selected = radios.filter((radio) => radio.getAttribute('aria-checked') === 'true')
    if (selected.length !== 1 || selected[0]!.dataset.value !== view) return
    return byValue
  }
  const readGroups = (view: string) => {
    if (view !== 'all') return []
    const found: { ref: string; group: typeof recurrenceGroups[number]; expanded: boolean }[] = []
    for (const node of owner.querySelectorAll<HTMLElement>('[aria-controls]')) {
      const ref = node.getAttribute('aria-controls')
      if (!ref?.startsWith('routine-group-')) continue
      const group = recurrenceGroups.find((value) => ref === `routine-group-${value}`)
      const expanded = node.getAttribute('aria-expanded')
      if (node.tagName !== 'BUTTON' || !group || (expanded !== 'true' && expanded !== 'false') || !drawn(node)) return
      found.push({ ref, group, expanded: expanded === 'true' })
    }
    if (new Set(found.map((item) => item.ref)).size !== found.length) return
    return found
  }

  const originalView = state.view
  const groupRef = action.op === 'group-expand' || action.op === 'group-collapse' ? action.id : null
  const groupName = groupRef ? recurrenceGroups.find((group) => groupRef === `routine-group-${group}`) : undefined
  if ((action.op === 'group-expand' || action.op === 'group-collapse') && !groupName) return
  let clicked = false
  return (next: UiDriveObservation): RoutineWindowReceipt | 'pending' | 'unavailable' => {
    const live = hostStore.getState(), current = useRoutines.getState()
    if (!mayAct() || !isLive(live) || live.home !== host.home || live.owner !== host.owner || live.epoch !== host.epoch || live.snapshot !== host.snapshot || current.sample || current.openId !== null || current.navigation !== state.navigation || current.data !== state.data || current.deletion || !next.visible || next.owner !== owner || next.routeKey !== 'routines' || next.selection !== null || next.overlay || next.overlayStack?.length || next.surface) return 'unavailable'
    if (action.op !== 'view' && current.view !== 'all') return 'unavailable'
    const views = readViews(current.view)
    if (!views && clicked && action.op === 'view' && current.view === action.id) return 'pending'
    const groups = views && readGroups(current.view)
    if (!views || !groups) return 'unavailable'
    const receipt = (): RoutineWindowReceipt => ({ id: action.id, op: action.op, status: 'read-only', view: current.view, groups })

    if (action.op === 'view') {
      if (action.id === null) return receipt()
      const target = views.get(action.id)
      if (!target || target.tagName !== 'BUTTON' || target.getAttribute('type') !== 'button' || target.getAttribute('aria-checked') !== String(current.view === action.id) || !drawn(target) || !reachable(target) || target.matches(':disabled,[aria-disabled=true],[aria-busy=true],[data-disabled]')) return 'unavailable'
      if (current.view === action.id) return receipt()
      if (clicked) return current.view === originalView ? 'pending' : 'unavailable'
      if (current.view !== originalView) return 'unavailable'
      if (!mayAct()) return 'unavailable'
      clicked = true
      target.click()
      return 'pending'
    }

    const target = [...owner.querySelectorAll<HTMLElement>('[aria-controls]')].filter((node) => node.getAttribute('aria-controls') === groupRef && drawn(node))
    if (target.length !== 1 || !target[0] || target[0].tagName !== 'BUTTON' || target[0].tabIndex < 0 || !reachable(target[0]) || target[0].matches(':disabled,[aria-disabled=true],[aria-busy=true],[data-disabled]')) return 'unavailable'
    const expanded = target[0].getAttribute('aria-expanded')
    if (expanded !== 'true' && expanded !== 'false') return 'unavailable'
    const wanted = action.op === 'group-expand'
    if (expanded === String(wanted)) return receipt()
    if (clicked) return current.groups[groupName!] === wanted ? 'pending' : 'unavailable'
    if (current.view !== originalView || !mayAct()) return 'unavailable'
    clicked = true
    target[0].click()
    return 'pending'
  }
}

export function mountedRoutineWindow(drawn:(node:Element|null|undefined)=>node is HTMLElement,reachable:(node:HTMLElement)=>boolean) {
  return (action:RoutineWindowAction,before:UiDriveObservation,mayAct:()=>boolean) => {
    if (isListAction(action)) return mountedRoutineListWindow(action, before, mayAct, drawn, reachable)
    const host = hostStore.getState(), state = useRoutines.getState(), matches = state.data.routines.filter(r=>r.id===action.id), routine=matches[0]
    const rows=Array.isArray(host.snapshot.schedules)?host.snapshot.schedules.filter(row=>row?.id===action.id):[]
    const browse = browseOps.includes(action.op), control = controlOps.includes(action.op)
    const expectedSelection = browse ? null : `routines:${action.id}`
    const expectedOpen = browse ? null : action.id
    if (!isLive(host) || !host.snapshotReady || host.snapshot.connection !== 'connected' || state.sample || !routine || matches.length!==1 || rows.length!==1 || rows[0]!==routine || !/^[a-f0-9]{64}$/.test(routine.expectedDefinition??'') || state.openId !== expectedOpen || before.routeKey !== 'routines' || before.selection !== expectedSelection || !before.owner || typeof (before.owner as HTMLElement).querySelectorAll!=='function') return
    if (action.op==='row' && state.view!=='all' || action.op==='timeline' && state.view!=='week') return
    const owner = before.owner as HTMLElement
    const canFocus = (node:HTMLElement) => drawn(node) && reachable(node) && !node.matches(':disabled,[aria-disabled=true],[aria-busy=true],[data-disabled]')
    const focus = (node:HTMLElement) => {
      if (!mayAct() || !canFocus(node)) return false
      node.focus({preventScroll:true})
      return mayAct() && node.ownerDocument.hasFocus() && node.ownerDocument.activeElement===node && canFocus(node)
    }
    return (next:UiDriveObservation):RoutineWindowReceipt|'pending'|'unavailable' => {
      const live = hostStore.getState(), current = useRoutines.getState()
      if (!mayAct() || !isLive(live) || live.home!==host.home || live.owner!==host.owner || live.epoch!==host.epoch || live.snapshot!==host.snapshot || current.sample || current.openId!==expectedOpen || current.view!==state.view || current.data!==state.data || current.deletion || current.pending[action.id] || !next.visible || next.owner!==owner || next.routeKey!=='routines' || next.selection!==expectedSelection || next.overlay || next.overlayStack?.length || next.surface) return 'unavailable'
      if (browse) {
        // Never infer an occurrence from a title or choose between multiple timeline/sky marks.
        const targets = [...owner.querySelectorAll<HTMLElement>('[data-routine-drive-target]')].filter(n=>n.dataset.routineDriveTarget===action.op && n.dataset.routineDriveId===action.id && drawn(n))
        const target=targets[0]
        if (targets.length!==1 || !target || (action.op!=='sky' && target.tabIndex<0) || !focus(target)) return 'unavailable'
        return {id:action.id,op:action.op,status:'read-only',enabled:routine.enabled,occurrences:[]}
      }
      const roots = [...owner.querySelectorAll<HTMLElement>('[data-routine-drive-detail]')].filter(n=>n.dataset.routineDriveDetail===action.id && drawn(n))
      if (roots.length !== 1) return 'unavailable'
      const root=roots[0]!
      let reportId: string|null|undefined
      let handoff: string|undefined
      if (control) {
        const controls = [...root.querySelectorAll<HTMLElement>('[data-routine-drive-control]')].filter(n=>n.dataset.routineDriveControl===(action.op==='run'?'run':'switch'))
        if (action.op==='enable' && routine.enabled || action.op==='disable' && !routine.enabled) return 'unavailable'
        const target=controls[0]
        if (controls.length!==1 || !target || action.op!=='run' && target.getAttribute('aria-checked')!==String(routine.enabled) || target.tabIndex<0 || !focus(target)) return 'unavailable'
        if ((action.op==='run'||action.op==='enable'||action.op==='disable') && target.isConnected) {
          let switchedDefinition: string | undefined
          handoff = routineOutcomeSlot.issue({id:action.id,op:action.op},target,observed => {
            const now = hostStore.getState(), selected = useRoutines.getState()
            const currentRows = Array.isArray(now.snapshot.schedules)?now.snapshot.schedules.filter(row=>row?.id===action.id):[]
            if (!target.isConnected || !owner.contains(target) || !isLive(now) || !now.snapshotReady || now.snapshot.connection!=='connected' || now.home!==host.home || now.owner!==host.owner || now.epoch!==host.epoch || selected.sample!==null || selected.openId!==expectedOpen || selected.navigation!==state.navigation || selected.view!==state.view || currentRows.length!==1) return false
            const row=currentRows[0]!
            if (row.expectedDefinition===routine.expectedDefinition) return switchedDefinition===undefined
            // A native switch can publish the new row before the response arrives. This row never establishes success;
            // only the exact native writer response can do so. A second definition (including restoration) revokes it.
            if (action.op==='run' || !row.expectedDefinition || !/^[a-f0-9]{64}$/.test(row.expectedDefinition) || row.enabled!==(action.op==='enable') || switchedDefinition!==undefined && switchedDefinition!==row.expectedDefinition) return false
            if (observed.status!=='pending' && !(observed.status==='switch-saved' && observed.definition===row.expectedDefinition && observed.enabled===row.enabled)) return false
            switchedDefinition=row.expectedDefinition
            return true
          },owner)
        }
      } else if (action.op!=='inspect') {
        const regions = [...root.querySelectorAll<HTMLElement>('[data-routine-drive-region]')].filter(n=>n.dataset.routineDriveRegion===action.op)
        if (!regions.length) return root.dataset.routineDriveLoaded==='true' ? 'unavailable' : 'pending' // A live detail may still be loading; warm memory may be absent.
        const target=regions[0]
        if (regions.length!==1 || !target || !mayAct()) return 'unavailable'
        if (action.op==='latest-report') {
          if (target.dataset.routineDriveReport===undefined || !Array.isArray(live.snapshot.reports)) return 'unavailable'
          const reports=live.snapshot.reports.filter(row=>row?.scheduleId===action.id)
          reportId=target.dataset.routineDriveReport||null
          if (reportId!==(reports[0]?.id??null) || reportId!==null && live.snapshot.reports.filter(row=>row?.id===reportId).length!==1) return 'unavailable'
        }
        const painted = ():boolean=>drawn(target)
        if (!painted()) target.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})
        if (!focus(target)) return 'unavailable'
      }
      const occurrences=[...root.querySelectorAll<HTMLElement>('[data-routine-drive-occurrence]')].filter(n=>drawn(n))
      const times=occurrences.map(n=>n.dataset.routineDriveOccurrence).filter((v):v is string=>!!v)
      return {id:action.id,op:action.op,status:control?'requires your click':'read-only',enabled:routine.enabled,occurrences:times,...(reportId===undefined?{}:{reportId}),...(handoff===undefined?{}:{handoff})}
    }
  }
}
