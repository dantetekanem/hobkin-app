import { isUiDriveScreen, type UiDriveShellAction } from '#shared/protocol/ui-drive.ts'
import { chooseDigest, digestControls } from './digest-window.ts'
import { readDigest } from '@/features/chat/digest.ts'
import { listedAgent } from '@/features/hobkins/list.ts'
import { toggleMind } from '@/features/main-agent/route.ts'
import { openRunAmong } from '@/features/proofs/open-run.ts'
import { useReports } from '@/features/reports/store.ts'
import { useRoutines } from '@/features/routines/store.ts'
import { useWorkTab } from '@/features/work/tab.ts'
import { worldAvailable } from '@/features/work/world-projects.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { requestCanvasFocus } from './focus.ts'
import { agentActivityLanding } from './agent-activity-window.ts'
import { resolveAgentOpenTarget } from './agent-open-target.ts'
import { changeIntegrationMenu, integrationDestination, openIntegration, shownIntegration } from './integration-window.ts'
import { useSettings } from '@/features/settings/store.ts'
import { windowParts } from '@/integration/registry.ts'
import { partScreens, inspectReviewedControls, chooseReviewedControl, invalidateReviewedControlRefs } from '@/integration/screens.ts'
import { currentContributionObservations, observedIntegrationCapabilities, type ObservedIndicator } from '@/integration/observed-capabilities.ts'
import { currentMenuIndicator, isCurrentMenuTab } from '@/integration/committed-menu-indicator.ts'
import { SETTINGS_SECTION_LABELS } from '@/features/settings/section-navigation.ts'
import { spotlightFields, type Destination } from './shell-spotlight.ts'
import { isCurrentWorkflowSpotlightTarget } from './workflow-target-window.ts'
import { shownTrail, stopOf } from './trail.ts'
import type { Control, ShellLanding, UiDriveObservation } from './ui-drive.ts'
import { useView } from './view-store.ts'

type Drawn = (node: Element | undefined | null) => node is HTMLElement
const clean = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, 128)
const source = () => {
  const host = hostStore.getState()
  return isLive(host) && host.snapshotReady && host.snapshot.connection === 'connected' ? host : null
}
const catalogIsCurrent = (before: ReturnType<typeof source>, parts: ReturnType<typeof windowParts>) => {
  const current = source()
  return !!before && !!current && current.epoch === before.epoch && current.owner === before.owner && current.integrationCatalog === before.integrationCatalog && current.reviewedScreens === before.reviewedScreens && windowParts() === parts
}
const driveDestination = (id: string, screen?: string) => {
  const destination = integrationDestination(id, screen)
  // These reserved route identities aren't all entries in the regular screen-menu catalog.
  return destination && destination.id !== 'connect' && !destination.id.startsWith('agent:') && !destination.id.startsWith('project:') ? destination : undefined
}
const known = ({ screen, id, setting, integration, entity }: Destination) => {
  if (integration) return driveDestination(integration.integration, screen) === integration
  if (setting) return screen === 'settings' && (setting === 'Setup' || Object.values(SETTINGS_SECTION_LABELS).some(name => name === setting))
  if (id === undefined) return isUiDriveScreen(screen) || screen === 'mind' || screen === 'world' || screen === 'memory'
  const host = source()
  if (!host) return false
  switch (screen) {
    case 'agent': {
      const rows = [...(host.snapshot.runs ?? []).filter(row => String(row.id) === id), ...(host.snapshot.hobkins ?? []).filter(row => `hobkin:${row.id}` === id)]
      return rows.length === 1 && (!entity || rows[0] === entity) && Boolean(listedAgent(host.snapshot, id))
    }
    case 'project': { const rows = host.work?.projects.filter(row => row.slug === id); return rows?.length === 1 && (!entity || rows[0] === entity) }
    case 'proof': return host.proofs?.runs.some(row => row.id === id) === true
    case 'digest': {
      const rows = host.messages.filter(row => row.id === id)
      return rows.length === 1 && rows[0]?.role === 'notice' && Boolean(readDigest(rows[0]))
    }
    case 'routines': {
      // The routine store excludes workflows, invalid definitions and duplicate IDs. Its admitted
      // row must still belong to this live snapshot, not a retained or sample list.
      const routines = useRoutines.getState()
      const rows = routines.data.routines.filter(routine => routine.id === id)
      const row = rows.length === 1 ? rows[0] : undefined
      return routines.sample === null && !!row && (!entity || row === entity) && Array.isArray(host.snapshot.schedules) && host.snapshot.schedules.includes(row)
    }
    case 'reports': {
      const rows = Array.isArray(host.snapshot.reports) ? host.snapshot.reports.filter(row => row?.id === id) : undefined, admitted = useReports.getState().inbox.reports.filter(row => row.id === id)
      return rows?.length === 1 && !useReports.getState().sample && admitted.length === 1 && (!entity || rows[0] === entity && admitted[0] === entity)
    }
    default: return false
  }
}
/** A mounted marker alone may belong to the old render while the next entity is on its way. */
const arrived = (to: Destination): ShellLanding => observed => {
  if (observed.overlay || observed.screen !== to.screen) return false
  if (to.id === undefined) return true
  const current = to.screen === 'reports' ? useReports.getState().openId : to.screen === 'routines' ? useRoutines.getState().openId : stopOf(useView.getState()).about
  return current === to.id && known(to) && observed.selection === `${to.screen}:${to.id}`
}

/** Only explicitly reviewed app operations. A Spotlight row's arbitrary `go` function is never called. */
function go(to: Destination, enter = false): ShellLanding | undefined {
  if (!known(to)) return
  const view = useView.getState()
  if (to.id !== undefined) {
    switch (to.screen) {
      case 'agent': view.openAgentCanvas(to.id); break
      case 'project': view.openProject(to.id); break
      case 'proof': openRunAmong(to.id); break
      case 'digest': view.openDigest(to.id); break
      case 'routines': useRoutines.getState().open(to.id, `routine-${to.id}`); view.openScreen('routines'); break
      case 'reports': useReports.getState().open(to.id); view.openScreen('reports'); break
      default: return
    }
  } else if (isUiDriveScreen(to.screen)) {
    if (to.screen === 'settings') { if (view.screen !== 'settings') view.toggleSettings() }
    else if (to.screen === 'integrations') { if (view.screen !== 'integrations') view.toggleIntegrations() }
    else view.openMenuScreen(to.screen)
  } else if (to.screen === 'memory') { if (view.screen !== 'memory') view.togglePage('memory') }
  else if (to.screen === 'mind') { if (view.screen !== 'mind') toggleMind() }
  else if (to.screen === 'world') { useWorkTab.getState().choose('work'); view.openScreen('world') }
  else return
  if (enter) { useView.getState().engageCanvas(); requestCanvasFocus() }
  return arrived(to)
}

/** A row lens lives only for this window seat. Inspecting the always-visible menu never activates its first item. */
export function mountedShell(page: Document, drawn: Drawn, reachable: (node: HTMLElement) => boolean) {
  let lens: { id: string; row: HTMLElement; owner: object } | null = null
  const reset = () => { lens = null }
  const usable = (node: Element | null | undefined): node is HTMLElement => drawn(node) && reachable(node) && !node.matches(':disabled, [aria-disabled="true"]')
  const main = () => page.querySelector<HTMLElement>('[data-active-canvas-screen]')
  const rowOf = (id: string) => {
    switch (id) {
      case 'screens': return main()?.querySelector<HTMLElement>('[data-screen-menu] nav[aria-label="Screens"]')
      case 'agents': return main()?.querySelector<HTMLElement>('[data-screen-menu] nav[aria-label="Agents"]')
      case 'dock': return page.querySelector<HTMLElement>('[data-chat-side] [data-agents-dock]')
      default: return null
    }
  }
  const panel = () => page.querySelector<HTMLElement>('[data-spotlight][role="dialog"]')
  const spotlight = () => {
    const root = panel(), field = root?.querySelector<HTMLElement>('input[role="combobox"]')
    const port = field && spotlightFields.get(field)
    return drawn(root) && field && port && (port.current?.() ?? true) && usable(field) ? { root, field, port } : null
  }
  /** Only the exact committed and still-mounted workflow option may feed the B21 focus-only adapter. */
  function workflowSpotlight(before: UiDriveObservation, control: Control) {
    const spot = spotlight()
    if (!spot || !source() || !before.visible || before.owner !== spot.root || before.overlay !== 'spotlight' || before.surface !== 'spotlight' || before.overlayStack?.length !== 1 || before.overlayStack[0] !== 'spotlight' || control.disabled) return
    const rows = spot.port.rows.filter(row => row.key === control.key)
    if (rows.length !== 1 || !rows[0]!.workflow || !rows[0]!.binding || rows[0]!.binding !== control.binding || !isCurrentWorkflowSpotlightTarget(rows[0]!.workflow)) return
    const nodes = [...spot.root.querySelectorAll<HTMLElement>('[role="option"][data-spotlight-key]')].filter(node => node.dataset.spotlightKey === control.key)
    if (nodes.length !== 1 || nodes[0] !== control.owner || !usable(nodes[0])) return
    return { target: rows[0]!.workflow, close: spot.port.close }
  }
  function inspect(obs: UiDriveObservation): UiDriveObservation {
    if (!obs.visible || !obs.owner || obs.screen === 'connect' || !source()) { reset(); return obs }
    if (obs.overlay) {
      reset()
      const spot = obs.overlay === 'spotlight' ? spotlight() : null
      if (!spot || obs.overlayStack?.some(layer => layer !== 'spotlight') || (obs.overlayStack?.length ?? 0) > 1) return obs
      const { root, field, port } = spot
      const controls: Control[] = [{key: 'filter', owner: field, role: 'combobox', label: 'Search', disabled: false, gestures: ['type','press']}]
      const list = root.querySelector<HTMLElement>('[role="listbox"]')
      if (list && usable(list) && list.scrollHeight > list.clientHeight) controls.push({ key: 'results', role: 'listbox', owner: list, label: 'Results', disabled: false, gestures: ['scroll'] })
      // Contributions may accidentally reuse a built-in ID. Neither copy is safe to resolve by that key.
      const offered = new Map<string, typeof port.rows[number] | null>()
      for (const row of port.rows) offered.set(row.key, offered.has(row.key) ? null : row)
      const nodes = [...root.querySelectorAll<HTMLElement>('[role="option"][data-spotlight-key]')]
      for (const node of nodes) {
        const key = node.dataset.spotlightKey!, row = offered.get(key)
        if (nodes.filter(candidate => candidate.dataset.spotlightKey === key).length !== 1 || !row || (!row.tip && !row.destination && !row.workflow) || !usable(node)) continue
        const disabled = row.workflow ? !isCurrentWorkflowSpotlightTarget(row.workflow) : !row.destination || !known(row.destination)
        if (row.destination?.id && !row.destination.entity && row.binding) continue
        const label = clean(row.workflow ? `Workflow: ${row.title} · opens native Run control` : row.tip ? `Tip: ${row.title} — ${row.tip}` : row.title)
        if (label) controls.push({key, owner: node, binding: row.binding, role: 'option', label, disabled, gestures: disabled ? [] : ['choose','hover'], ...(row.workflow && !disabled ? {workflowId:row.workflow.id} : {}), ...(row.destination?.integration && !disabled ? {integrationTarget:{id:row.destination.integration.integration,screen:row.destination.integration.id}} : {})})
        if (controls.length >= 64) break
      }
      return {...obs, owner: root, surface: 'spotlight', filter: port.text, pointed: port.chosen, controls}
    }
    const integration = !obs.overlayStack?.length && shownIntegration(obs, drawn)
    if (integration) obs = {...obs, selection: `integration-screen:${integration.id}`, integrationRoute: {id: integration.integration, screen: integration.id}}
    const menus = [{ id: 'screens', label: 'Screens' }, { id: 'agents', label: 'Agents' }, { id: 'dock', label: 'Agents dock' }].filter(row => drawn(rowOf(row.id)))
    const trail = shownTrail(useView.getState()).map(stop => ({screen: stop.screen === useView.getState().screen ? obs.screen : stop.screen, about: stop.about}))
    if (lens && (lens.owner !== obs.owner || rowOf(lens.id) !== lens.row || !drawn(lens.row))) reset()
    if (!lens) return {...obs, menus, trail, controls:[...obs.controls, ...digestControls(obs, usable)]}
    let controls: Control[]
    if (lens.id === 'screens') controls = obs.controls.filter(c => isUiDriveScreen(c.key) && c.key !== 'settings' && c.key !== 'integrations').map(c => ({...c, gestures: ['choose']}))
    else {
      const dock = lens.id === 'dock', host = source()
      controls = []
      for (const node of lens.row.querySelectorAll<HTMLElement>(dock ? '[role="option"][data-agent-row]' : 'button[data-ui-drive-agent]')) {
        const id = dock ? node.dataset.agentRow : node.dataset.uiDriveAgent
        const agent = host && id && listedAgent(host.snapshot, id)
        if (!agent || !drawn(node)) continue
        const disabled = node.matches(':disabled, [aria-disabled="true"]')
        if (!disabled && !reachable(node)) continue
        const label = clean(agent.title)
        if (label) controls.push({key:`agent:${id}`, owner:node, role:dock ? 'option' : 'button', label, disabled, gestures:['choose']})
        if (controls.length >= 64) break
      }
    }
    return {...obs, menus, trail, menu:lens.id, surface:'menu', controls}
  }
  function integrationCapabilities(id: string, observed: UiDriveObservation) {
    const host = source()
    if (!host || !observed.visible || !observed.owner || observed.routeKey !== main()?.dataset.activeCanvasScreen) return
    const spot = observed.overlay === 'spotlight' && observed.surface === 'spotlight' && observed.overlayStack?.length === 1 && observed.overlayStack[0] === 'spotlight' ? spotlight() : null
    if (!spot && (observed.overlay || observed.overlayStack?.length || observed.surface)) return
    const entries = host.integrationCatalog?.filter(entry => entry.id === id)
    if (entries?.length !== 1 || !entries[0]?.running) return
    const registrations = windowParts()
    const parts = registrations.filter(part => part.manifest.id === id)
    if (parts.length > 1) return
    const registration = parts[0] ?? entries[0]
    const generation = observed.owner
    const contributions = currentContributionObservations(id, generation)
    if (spot) {
      if (spot.root !== observed.owner || !contributions.spotlight || source() !== host || windowParts() !== registrations) return
      const projected = observedIntegrationCapabilities(id, {registration, generation}, {integration:id, running:true, registration, generation, screens:[], spotlight:contributions.spotlight})
      return projected && {...projected, scope:'spotlight' as const}
    }
    const nav = rowOf('screens')
    if (!drawn(nav)) return
    const preferences = useSettings.getState().screensOutOfMenu
    const tabs = [...nav.querySelectorAll<HTMLElement>('button[data-ui-drive-integration-tab]')]
    const admitted = partScreens().filter(screen => screen.integration === id)
    const evidence: Parameters<typeof observedIntegrationCapabilities>[2] = {integration: id, running: true, registration, generation, screens: [], ...(observed.screen === 'home' ? {home:contributions.home} : {})}
    const screens = []
    const indicators = new Map<string, ObservedIndicator | null>()
    for (const screen of admitted) {
      if (!driveDestination(id, screen.id)) return
      const matches = tabs.filter(tab => tab.dataset.uiDriveIntegrationTab === screen.id)
      if (matches.length > 1 || matches.some(tab => tab.dataset.uiDriveIntegration !== id)) return
      const tab = matches[0]
      if (tab && !isCurrentMenuTab(id, screen.id, tab, nav)) return
      const pinned = !preferences.includes(screen.id)
      // An outgoing tab cannot certify an unpinned state before the shell removes it.
      if (!pinned && tab) return
      const rendered = pinned && drawn(tab)
      if (rendered) {
        const indicator = currentMenuIndicator(id, screen.id, tab, nav)
        if ((indicator?.rows.length ?? 0) > 32) return
        if (indicator !== undefined) indicators.set(screen.id, indicator)
      }
      screens.push({id: screen.id, pinned, rendered, kind: screen.reviewedUrl ? 'reviewed' as const : 'bundled' as const})
    }
    if (tabs.some(tab => tab.dataset.uiDriveIntegration === id && !admitted.some(screen => screen.id === tab.dataset.uiDriveIntegrationTab))) return
    if (source() !== host || windowParts() !== registrations || rowOf('screens') !== nav || useSettings.getState().screensOutOfMenu !== preferences) return
    const projected = observedIntegrationCapabilities(id, {registration, generation}, {...evidence, screens})
    return projected && {...projected, screens:projected.screens.map(screen => {
      const indicator = indicators.get(screen.id)
      return indicator === undefined ? screen : {...screen, indicator}
    })}
  }
  async function integrationControls(action: Extract<UiDriveShellAction,{op:'integration-controls'|'integration-choose'}>, before:UiDriveObservation, current:()=>UiDriveObservation|undefined) {
    const host = source(), parts = windowParts(), target = driveDestination(action.id,action.screen)
    if (!host || !target || shownIntegration(before,drawn)?.component !== target.component || !before.owner) return
    const frame = (before.owner as HTMLElement).querySelector(':scope > iframe[data-ui-drive-reviewed-frame]')
    const isCurrent = (observedFrame?: HTMLIFrameElement) => {
      if (observedFrame && observedFrame !== frame) return false
      const after = current()
      return !!after && after.owner === before.owner && catalogIsCurrent(host, parts) && shownIntegration(after,drawn)?.component === target.component && (before.owner as HTMLElement).querySelector(':scope > iframe[data-ui-drive-reviewed-frame]') === frame
    }
    if (!isCurrent()) return
    if (action.op === 'integration-controls') {
      const view = target.reviewedUrl ? inspectReviewedControls(action.id,action.screen,isCurrent) : {id:action.id,screen:action.screen,status:'not-opted-in' as const,controls:[]}
      return isCurrent() ? {view} : undefined
    }
    if (!target.reviewedUrl) return
    const receipt = await chooseReviewedControl(action.id,action.screen,action.ref,isCurrent)
    return isCurrent() && receipt.status === 'acknowledged' ? {view: receipt.view, navigation:{ref:action.ref,status:'acknowledged' as const}} : undefined
  }
  function shell(action: UiDriveShellAction, before: UiDriveObservation, control?: Control): ShellLanding | undefined {
    const view = useView.getState()
    if (!source() || view.screen === 'connect' || (view.screen === 'routines' && useRoutines.getState().deletion)) return
    if (before.screen === 'digest' && !before.surface && action.op === 'choose' && action.value === 'open' && control) return chooseDigest(before, control, usable, drawn)
    const same = (obs: UiDriveObservation) => obs.screen === before.screen && obs.routeKey === before.routeKey
    const spot = before.surface === 'spotlight' && !before.overlayStack?.some(layer => layer !== 'spotlight') && (before.overlayStack?.length ?? 0) <= 1 ? spotlight() : null
    const searching = action.op === 'search'
    if (action.op === 'spotlight' || searching || (action.op === 'open-target' && action.target === 'spotlight')) {
      if (!spot && (before.overlay || before.surface || before.screen === 'connect')) return
      if (!spot) view.openSpotlight()
      let applied = false, panelOwner = spot?.root as object | undefined
      return obs => {
        if (!same(obs) || obs.surface !== 'spotlight' || !obs.owner) return false
        panelOwner ??= obs.owner
        if (obs.owner !== panelOwner) return false
        if (!searching || obs.filter === action.text) return true
        if (!applied) { applied = true; spotlight()?.port.filter(action.text) }
        return false
      }
    }
    if (spot) {
      if (action.op === 'leave' || action.op === 'back' || action.op === 'menu-close' || (action.op === 'press' && control?.key === 'filter' && action.key === 'Escape')) {
        spot.port.close(); return obs => same(obs) && !obs.overlay && !viewActiveSpotlight()
      }
      if (action.op === 'type' && control?.key === 'filter' && action.text.length <= 256) {
        spot.port.filter(action.text); return obs => obs.owner === spot.root && obs.surface === 'spotlight' && obs.filter === action.text
      }
      if (action.op === 'scroll' && control?.key === 'results' && (action.direction === 'down' || action.direction === 'up')) {
        const list = spot.root.querySelector<HTMLElement>('[role="listbox"]')
        if (!list || list !== control.owner) return
        const top = list.scrollTop, sign = action.direction === 'down' ? 1 : -1
        if (sign > 0 ? top + list.clientHeight >= list.scrollHeight : top <= 0) return
        list.scrollTop += sign * list.clientHeight
        return obs => obs.owner === spot.root && obs.surface === 'spotlight' && list.isConnected && (list.scrollTop - top) * sign > 0
      }
      if (action.op === 'hover' && control?.workflowId && workflowSpotlight(before,control)) {
        spot.port.point(control.key)
        return obs => obs.owner===spot.root && obs.surface==='spotlight' && obs.pointed===control.key
      }
      const rows = spot.port.rows.filter(row => row.key === control?.key)
      const row = rows.length === 1 ? rows[0] : undefined
      if (!row?.destination || !known(row.destination) || row.binding !== control?.binding || before.owner !== spot.root) return
      const nodes = [...spot.root.querySelectorAll<HTMLElement>('[role="option"][data-spotlight-key]')].filter(node => node.dataset.spotlightKey === row.key)
      if (nodes.length !== 1 || nodes[0] !== control?.owner || !usable(nodes[0])) return
      if (action.op === 'hover') { spot.port.point(row.key); return obs => obs.owner === spot.root && obs.surface === 'spotlight' && obs.pointed === row.key }
      if (action.op === 'menu-choose' || (action.op === 'choose' && action.value === 'open')) {
        const seat = source()
        spot.port.close()
        const current = source()
        if (!seat || !current || seat.home !== current.home || seat.owner !== current.owner || seat.epoch !== current.epoch || !known(row.destination)) return
        if (row.destination.setting) {
          const name = row.destination.setting
          if (view.screen !== 'settings') view.toggleSettings()
          useView.getState().engageCanvas()
          return observed => {
            if (observed.overlay || observed.surface || observed.screen !== 'settings' || !observed.owner) return false
            const tiles = [...(observed.owner as HTMLElement).querySelectorAll<HTMLElement>('section[aria-label]')].filter(tile => tile.getAttribute('aria-label') === name)
            if (tiles.length !== 1 || !tiles[0]!.isConnected) return false
            const tile = tiles[0]!
            if (tile.contains(page.activeElement) && usable(tile)) return true
            tile.scrollIntoView({block:'center',behavior:'instant'})
            const stop = tile.querySelector<HTMLElement>('[data-stop]:not(:disabled)')
            const target = usable(stop) ? stop : usable(tile) ? tile : undefined
            target?.focus({preventScroll:true})
            return !!target && page.activeElement === target && tile.contains(target)
          }
        }
        if (row.destination.integration) {
          const target = row.destination.integration
          if (driveDestination(target.integration, target.id) !== target) return
          const landed = openIntegration(target.integration, target.id, drawn)
          useView.getState().engageCanvas(); requestCanvasFocus()
          return landed && (observed => driveDestination(target.integration, target.id) === target && landed(observed))
        }
        return go(row.destination, true)
      }
      return
    }
    if (before.overlay) return
    if (action.op === 'menu-open') {
      const row = rowOf(action.id)
      if (row && drawn(row) && before.owner) { lens = {id:action.id, row, owner:before.owner}; return obs => obs.menu === action.id }
      return
    }
    if (lens) {
      if (action.op === 'menu-close' || action.op === 'back' || action.op === 'leave') { reset(); return obs => same(obs) && !obs.surface }
      if (control && (action.op === 'menu-choose' || (action.op === 'choose' && action.value === 'open'))) {
        const to = lens.id === 'screens' ? {screen:control.key} : {screen:'agent',id:control.key.slice('agent:'.length)}
        const enter = lens.id !== 'dock'
        reset(); return go(to, enter)
      }
      return
    }
    if (action.op === 'integration-menu') {
      const host = source(), parts = windowParts(), nav = rowOf('screens')
      if (!host || !driveDestination(action.id, action.screen)) return
      const exactTab = () => {
        if (!drawn(nav) || rowOf('screens') !== nav) return false
        const matches = [...nav.querySelectorAll<HTMLElement>('button[data-ui-drive-integration-tab]')].filter(tab => tab.dataset.uiDriveIntegrationTab === action.screen)
        return matches.length <= 1 && matches.every(tab => tab.dataset.uiDriveIntegration === action.id && isCurrentMenuTab(action.id, action.screen, tab, nav))
      }
      if (!exactTab()) return
      const landed = changeIntegrationMenu(action.id, action.screen, action.visible, before, () => rowOf('screens'), drawn)
      return landed && (observed => catalogIsCurrent(host, parts) && exactTab() && landed(observed))
    }
    if (action.op === 'open-target') {
      if (action.target === 'integration') {
        const host = source(), parts = windowParts()
        if (!host || !driveDestination(action.id, action.screen)) return
        const landed = openIntegration(action.id, action.screen, drawn)
        return landed && (observed => catalogIsCurrent(host, parts) && landed(observed))
      }
      if (action.target === 'agent') {
        const host = source()
        if (!host) return
        const to = resolveAgentOpenTarget(host.snapshot, action.id)
        if (!to) return
        const detail = action.detail && agentActivityLanding(page, drawn, action.id, action.detail, reachable)
        if (action.detail && !detail) return
        const landed = go(to)
        if (detail) return landed && detail
        return landed && (observed => {
          const current = source()
          if (!current || current.epoch !== host.epoch || current.owner !== host.owner) return false
          const liveTarget = resolveAgentOpenTarget(current.snapshot, action.id)
          return liveTarget?.screen === to.screen && liveTarget.id === to.id && landed(observed)
        })
      }
      if (isUiDriveScreen(action.target) && !before.controls.some(c => !c.disabled && c.key === action.target) && !before.shortcuts?.some(s => s === action.target)) return
      if (action.target === 'world' && (!worldAvailable(source()?.work?.projects) || before.screen !== 'work' || !usable((before.owner as HTMLElement).querySelector('button[data-opens="world"]')))) return
      if (action.target === 'mind' && !source()) return
      return go({screen:action.target === 'report' ? 'reports' : action.target === 'routine' ? 'routines' : action.target, id:action.id})
    }
    if (action.op === 'focus') {
      const active = (before.owner as HTMLElement).closest<HTMLElement>('[data-canvas-screen]')
      const target = action.pane === 'chat' ? page.querySelector<HTMLElement>('[data-chat-side] [data-part="composer"] textarea[aria-label="Message hobkin"]') : action.pane === 'dock' ? rowOf('dock') :
        action.pane === 'agent' ? [...(active?.querySelectorAll<HTMLElement>('[data-agent-input]') ?? [])].find(node => node.dataset.agentInput === view.openAgent && drawn(node)) : active
      if (!drawn(target) || !usable(target)) return
      if (action.pane === 'canvas' && (!isUiDriveScreen(before.screen) && !['project','digest','mind','world','proof','agent'].includes(before.screen))) return
      const focus = action.pane === 'chat' ? 'chat' : action.pane === 'agent' ? 'agent-chat' : action.pane === 'dock' ? 'agents' : 'screen'
      target.focus({preventScroll:true})
      return obs => !obs.overlay && obs.screen === useView.getState().screen && (obs.focus === focus || (action.pane === 'canvas' && obs.focus === 'canvas'))
    }
    if (action.op === 'back' || action.op === 'leave') {
      // A page-specific Escape handler might own a draft, subpanel or a destructive exit. Never bypass it.
      const active = page.activeElement
      // Main and agent composers keep their drafts outside the mounted screen. Other editors
      // may own an uncommitted draft. Never read their values to try to decide for them.
      const retainedComposer = active?.matches('[data-chat-side] [data-part="composer"] textarea[aria-label="Message hobkin"]') ||
        (view.screen === 'agent' && active?.getAttribute('data-agent-input') === view.openAgent && view.openAgent !== null)
      const reportBack = action.op === 'back' && view.screen === 'reports'
      const reportSeat = reportBack ? source() : null
      const reportState = reportBack ? useReports.getState() : null
      const reportId = reportState?.openId ?? null
      const reportOwner = reportBack && before.owner ? before.owner as HTMLElement : null
      const readers = reportOwner?.querySelectorAll<HTMLElement>('[data-reader]') ?? []
      const homeStop = (stop: {screen:string;about?:string} | undefined) => stop?.screen === 'home' && stop.about === undefined
      if ((active?.matches('input, textarea, [contenteditable="true"], iframe') && !retainedComposer) || before.focus === 'canvas' || before.focus === 'web-page' || (!['world','agent','digest','project','proof','mind','settings','integrations'].includes(view.screen) && !reportBack)) return
      if (action.op === 'back' && view.screen !== 'mind' && !view.trail.length) return
      if (reportBack && (
        !reportSeat || reportSeat.home === null || !reportState || reportState.sample || !reportId || !known({screen:'reports',id:reportId}) ||
        before.screen !== 'reports' || before.routeKey !== 'reports' || before.selection !== `reports:${reportId}` ||
        before.selectedEntity?.kind !== 'report' || before.selectedEntity?.id !== reportId ||
        !homeStop(view.trail.at(-1)) ||
        before.overlay || before.overlayStack?.length || before.surface || readers.length !== 1 ||
        readers[0]!.getAttribute('data-reader') !== reportId || readers[0]!.querySelectorAll('[data-saved-run]').length > 0
      )) return
      const destination = view.screen === 'mind' ? view.mindReturn : view.trail.at(-1)
      if (destination && 'about' in destination && destination.about && !known({screen:destination.screen, id:destination.about})) return
      const sameReportSeat = () => {
        const current = source()
        return !!reportSeat && !!current && current.home === reportSeat.home && current.owner === reportSeat.owner && current.epoch === reportSeat.epoch
      }
      if (reportBack && !sameReportSeat()) return
      if (view.screen === 'mind') toggleMind()
      else if (action.op === 'back') view.back()
      else view.leave()
      const to = stopOf(useView.getState())
      const landed = arrived({screen:to.screen,id:to.about})
      if (!reportBack) return landed
      return observed => sameReportSeat() && observed.visible && observed.screen === 'home' && observed.routeKey === 'home' &&
        observed.owner !== null && (observed.owner as HTMLElement).getAttribute('data-ui-drive-content') === 'home' &&
        !observed.overlay && !observed.overlayStack?.length && !observed.surface && landed(observed)
    }
    return
  }
  return { inspect, shell, workflowSpotlight, reset, integrationCapabilities, integrationControls, invalidateReviewedControlRefs }
}
const viewActiveSpotlight = () => useView.getState().spotlight
