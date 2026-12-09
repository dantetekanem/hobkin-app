import { isProjectWindowDestination, type ProjectWindowDestination, type ProjectWindowReceipt } from 'hobkin/src/cli/work/project-window-contract.mjs'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { worldAvailable } from '@/features/work/world-projects.ts'
import { SECTION_ID } from '@/features/project/model.ts'
import { useView } from './view-store.ts'
import { projectHandoff } from './project-offers.ts'
import type { ShellLanding, UiDriveObservation } from './ui-drive.ts'

export type ProjectWindowLanding = ShellLanding & { receipt?: ProjectWindowReceipt }
type Drawn = (node: Element | null | undefined) => node is HTMLElement
const source = () => {
  const host = hostStore.getState()
  return isLive(host) && host.snapshotReady && host.snapshot.connection === 'connected' && host.work ? host : null
}
const sections = { queue: SECTION_ID.queue, working: SECTION_ID.atWork, waiting: SECTION_ID.waiting, merged: SECTION_ID.merged, models: SECTION_ID.models, goals: SECTION_ID.goals, readiness: SECTION_ID.readiness, 'run-guide': SECTION_ID.runGuide }
const unique = (owner: ParentNode, selector: string, match: (node: HTMLElement) => boolean = () => true) => {
  const nodes = [...owner.querySelectorAll<HTMLElement>(selector)].filter(match)
  return nodes.length === 1 ? nodes[0] : undefined
}
const clear = (observation: UiDriveObservation) => observation.visible && observation.owner && !observation.overlay && !observation.overlayStack?.length && !observation.surface

/** Navigation only. Exact source, rendered destination and native control must all agree. */
export function openMountedProject(action: ProjectWindowDestination, before: UiDriveObservation, page: Document, drawn: Drawn, reachable: (node: HTMLElement) => boolean, mayAct = () => true): ProjectWindowLanding | undefined {
  const {kind: _kind,...destination} = action as ProjectWindowDestination & {kind?: string}
  if (!isProjectWindowDestination(destination)) return
  const origin = source()
  const rowAction=action.screen==='project' && (action.inspect || action.follow)
  if (rowAction && (before.screen!=='project' || before.routeKey!==`project:${action.project}` || before.selection!==`project:${action.project}`)) return
  if (!origin || !clear(before) || !mayAct()) return
  const slug = action.screen === 'world' ? action.island : action.project
  const project = slug === undefined ? undefined : origin.work!.projects.filter(row => row.slug === slug)
  if (project && project.length !== 1 || action.screen === 'world' && (!worldAvailable(origin.work!.projects) || project && project[0]?.state !== 'chosen') || action.screen === 'project' && action.section && project?.[0]?.state !== 'chosen') return
  const worker = action.screen === 'world' ? action.worker : undefined
  const matchesWorker = (host: NonNullable<ReturnType<typeof source>>) => action.screen === 'world' && host.snapshot.runs?.filter(run => run.id === worker && run.startedAt === action.startedAt && run.work?.slug === slug && run.state === 'running' && run.kind !== 'main').length === 1 && host.snapshot.runs?.filter(run => run.id === worker).length === 1
  if (worker && !matchesWorker(origin)) return
  const current = () => {
    const host = source()
    if (!mayAct() || !host || host.home !== origin.home || host.epoch !== origin.epoch || action.screen === 'world' && !worldAvailable(host.work!.projects) || worker && !matchesWorker(host)) return
    if (slug) {
      const rows = host.work!.projects.filter(row => row.slug === slug)
      if (rows.length !== 1 || rows[0]?.state !== project?.[0]?.state) return
    }
    return host
  }
  const present = (node: HTMLElement) => {
    if (!current() || !node.isConnected || node.closest('[hidden],[inert],[aria-hidden="true"],[data-base-ui-inert],[data-ending-style]')) return false
    if (!drawn(node) || !reachable(node)) node.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})
    return !!current() && drawn(node) && reachable(node)
  }
  const view = useView.getState()
  if (action.screen === 'world') {
    if (view.screen !== 'work' && view.screen !== 'world') view.openScreen('work')
  } else if (!rowAction) view.openProject(action.project)
  if (!current()) return
  if (!rowAction) useView.getState().engageCanvas()
  let handoff:ProjectWindowReceipt|undefined
  let visited = false, worldOpened = view.screen === 'world', worldOwner: HTMLElement | undefined, projectOwner: HTMLElement | undefined, sectionOwner: HTMLElement | undefined
  const verify: ShellLanding = observed => {
    if (!current() || !clear(observed)) return false
    if (action.screen === 'world' && !worldOpened && !visited) {
      if (observed.screen !== 'work' || !observed.owner) return false
      const control = unique(observed.owner as HTMLElement, 'button[data-opens="world"]')
      if (!control || !present(control) || control.matches(':disabled,[aria-disabled="true"]')) return false
      worldOpened = true; control.click(); return false
    }
    if (action.screen === 'world' && !visited) {
      if (observed.screen !== 'world' || observed.routeKey !== 'world' || !observed.owner) return false
      const root = unique(observed.owner as HTMLElement, '[data-world-drive-root]', node => node.getAttribute('data-world-drive-root') === JSON.stringify([origin.home,origin.epoch]))
      if (!root || !drawn(root) || worldOwner && root !== worldOwner) return false
      worldOwner ??= root
      if (!slug) return true
      const target = worker ? unique(root, 'button[data-world-agent]', node => node.dataset.worldAgent === worker && node.dataset.worldSlug === slug && node.dataset.worldStartedAt === action.startedAt) : unique(root, 'button[data-world-island]', node=>node.dataset.worldIsland === slug)
      if (!target || !present(target) || target.matches(':disabled,[aria-disabled="true"]')) return false
      visited = true; target.click(); return false
    }
    if (worker) return observed.screen === 'agent' && observed.routeKey === `agent:${worker}` && observed.selection === `agent:${worker}` && useView.getState().openAgent === worker
    if (!slug || observed.screen !== 'project' || observed.routeKey !== `project:${slug}` || !observed.owner) return false
    const root = unique(observed.owner as HTMLElement, '[data-project-drive-slug]', node => node.dataset.projectDriveSlug === slug && node.dataset.projectDriveKind === (project?.[0]?.state === 'chosen' ? 'taken' : 'not-taken'))
    if (!root || !drawn(root) || projectOwner && root !== projectOwner) return false
    projectOwner ??= root
    if (action.screen !== 'project' || !action.section) return true
    const section = unique(root, 'section[id]', node=>node.id===sections[action.section!])
    if (!section || sectionOwner && section !== sectionOwner) return false
    sectionOwner ??= section
    if (rowAction) {
      if (observed.owner!==before.owner || observed.selection!==before.selection || !origin.work || !origin.owner) return false
      handoff=projectHandoff(page,destination as Extract<ProjectWindowDestination,{screen:'project'}>,{home:origin.home,epoch:origin.epoch,owner:origin.owner,work:origin.work},root,section,()=>!!current() && source()?.owner===origin.owner && source()?.work===origin.work && useView.getState().project===slug,present)
      return Boolean(handoff)
    }
    section.scrollIntoView({block:'start',behavior:'instant'})
    if (!current() || !drawn(section)) return false
    const first = section.querySelector<HTMLElement>('[data-stop]:not(:disabled):not([aria-disabled="true"])')
    if (first) {
      if (!present(first)) return false
      if (page.activeElement !== first) {first.focus({preventScroll:true});return false}
    }
    return !!current() && drawn(section)
  }
  const landing: ProjectWindowLanding = observed => {
    landing.receipt=undefined
    if (!verify(observed)) return false
    landing.receipt=handoff ?? (action.screen==='project' ? {screen:'project',project:action.project,...(action.section?{section:action.section}:{})} : {screen:'world',...(action.island?{island:action.island}:{}),...(action.worker?{worker:action.worker,startedAt:action.startedAt}:{})})
    return true
  }
  return landing
}
