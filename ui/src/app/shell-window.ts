import { isUiDriveScreen, type UiDriveShellAction } from '#shared/protocol/ui-drive.ts'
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
import { spotlightFields, type Destination } from './shell-spotlight.ts'
import { shownTrail, stopOf } from './trail.ts'
import type { Control, ShellLanding, UiDriveObservation } from './ui-drive.ts'
import { useView } from './view-store.ts'

type Drawn = (node: Element | undefined | null) => node is HTMLElement
const clean = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, 128)
const source = () => {
  const host = hostStore.getState()
  return isLive(host) && host.snapshotReady && host.snapshot.connection === 'connected' ? host : null
}
const known = ({ screen, id }: Destination) => {
  if (id === undefined) return isUiDriveScreen(screen) || screen === 'mind' || screen === 'world'
  const host = source()
  if (!host) return false
  switch (screen) {
    case 'agent': return Boolean(listedAgent(host.snapshot, id))
    case 'project': return host.work?.projects.some(row => row.slug === id) === true
    case 'proof': return host.proofs?.runs.some(row => row.id === id) === true
    case 'digest': return host.messages.some(row => row.id === id && row.role === 'notice' && readDigest(row))
    case 'routines': {
      // The routine store excludes workflows, invalid definitions and duplicate IDs. Its admitted
      // row must still belong to this live snapshot, not a retained or sample list.
      const routines = useRoutines.getState()
      const row = routines.data.routines.find(routine => routine.id === id)
      return routines.sample === null && !!row && Array.isArray(host.snapshot.schedules) && host.snapshot.schedules.includes(row)
    }
    case 'reports': return Array.isArray(host.snapshot.reports) && host.snapshot.reports.some(row => row?.id === id) && !useReports.getState().sample && useReports.getState().inbox.reports.some(row => row.id === id)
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
  } else if (to.screen === 'mind') { if (view.screen !== 'mind') toggleMind() }
  else if (to.screen === 'world') { useWorkTab.getState().choose('work'); view.openScreen('world') }
  else return
  if (enter) { useView.getState().engageCanvas(); requestCanvasFocus() }
  return arrived(to)
}

/** A row lens lives only for this window seat. Inspecting the always-visible menu never activates its first item. */
export function mountedShell(page: Document, drawn: Drawn, reachable: (node: HTMLElement) => boolean) {
  let lens: { id: string; row: HTMLElement; owner: object } | null = null
  const reset = () => { lens = null }
  const usable = (node: Element | null | undefined) => drawn(node) && reachable(node) && !node.matches(':disabled, [aria-disabled="true"]')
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
    return drawn(root) && field && port && usable(field) ? { root, field, port } : null
  }
  function inspect(obs: UiDriveObservation): UiDriveObservation {
    if (!obs.visible || !obs.owner || obs.screen === 'connect' || !source()) { reset(); return obs }
    if (obs.overlay) {
      reset()
      const spot = obs.overlay === 'spotlight' ? spotlight() : null
      if (!spot) return obs
      const { root, field, port } = spot
      const controls: Control[] = [{key: 'filter', owner: field, role: 'combobox', label: 'Search', disabled: false, gestures: ['type','press']}]
      const list = root.querySelector<HTMLElement>('[role="listbox"]')
      if (list && usable(list) && list.scrollHeight > list.clientHeight) controls.push({ key: 'results', role: 'listbox', owner: list, label: 'Results', disabled: false, gestures: ['scroll'] })
      // Contributions may accidentally reuse a built-in ID. Neither copy is safe to resolve by that key.
      const offered = new Map<string, typeof port.rows[number] | null>()
      for (const row of port.rows) offered.set(row.key, offered.has(row.key) ? null : row)
      for (const node of root.querySelectorAll<HTMLElement>('[role="option"][data-spotlight-key]')) {
        const key = node.dataset.spotlightKey!, row = offered.get(key)
        if (!row || (!row.tip && !row.destination) || !usable(node)) continue
        const disabled = !row.destination || !known(row.destination)
        const label = clean(row.tip ? `Tip: ${row.title} — ${row.tip}` : row.title)
        if (label) controls.push({key, owner: node, role: 'option', label, disabled, gestures: disabled ? [] : ['choose','hover']})
        if (controls.length >= 64) break
      }
      return {...obs, owner: root, surface: 'spotlight', filter: port.text, pointed: port.chosen, controls}
    }
    const menus = [{ id: 'screens', label: 'Screens' }, { id: 'agents', label: 'Agents' }, { id: 'dock', label: 'Agents dock' }].filter(row => drawn(rowOf(row.id)))
    const trail = shownTrail(useView.getState()).map(stop => ({screen: stop.screen === useView.getState().screen ? obs.screen : stop.screen, about: stop.about}))
    if (lens && (lens.owner !== obs.owner || rowOf(lens.id) !== lens.row || !drawn(lens.row))) reset()
    if (!lens) return {...obs, menus, trail}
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
  function shell(action: UiDriveShellAction, before: UiDriveObservation, control?: Control): ShellLanding | undefined {
    const view = useView.getState()
    if (!source() || view.screen === 'connect' || (view.screen === 'routines' && useRoutines.getState().deletion)) return
    const same = (obs: UiDriveObservation) => obs.screen === before.screen && obs.routeKey === before.routeKey
    const spot = before.surface === 'spotlight' ? spotlight() : null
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
      const row = spot.port.rows.find(row => row.key === control?.key)
      if (!row?.destination || !known(row.destination)) return
      if (action.op === 'hover') { spot.port.point(row.key); return obs => obs.owner === spot.root && obs.surface === 'spotlight' && obs.pointed === row.key }
      if (action.op === 'menu-choose' || (action.op === 'choose' && action.value === 'open')) { spot.port.close(); return go(row.destination, true) }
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
    if (action.op === 'open-target') {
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
      if ((active?.matches('input, textarea, [contenteditable="true"], iframe') && !retainedComposer) || before.focus === 'canvas' || before.focus === 'web-page' || !['world','agent','digest','project','proof','mind','settings','integrations'].includes(view.screen)) return
      if (action.op === 'back' && view.screen !== 'mind' && !view.trail.length) return
      const destination = view.screen === 'mind' ? view.mindReturn : view.trail.at(-1)
      if (destination && 'about' in destination && destination.about && !known({screen:destination.screen, id:destination.about})) return
      if (view.screen === 'mind') toggleMind()
      else if (action.op === 'back') view.back()
      else view.leave()
      const to = stopOf(useView.getState())
      return arrived({screen:to.screen,id:to.about})
    }
    return
  }
  return { inspect, shell, reset }
}
const viewActiveSpotlight = () => useView.getState().spotlight
