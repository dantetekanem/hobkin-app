import { targetOfReviewId, reviewIdOf } from '#shared/review/ids.ts'
import { UI_DRIVE_OBSERVED_CONTROLS, UI_DRIVE_OVERLAYS, type UiDriveView } from '#shared/protocol/ui-drive.ts'

type Drawn = (node: HTMLElement | null | undefined) => node is HTMLElement
type Reachable = (node: HTMLElement, disabledPresentation?: boolean) => boolean
type Overlay = NonNullable<UiDriveView['overlayStack']>[number]
type ObservedControl = NonNullable<UiDriveView['controlStates']>[number]
type Tab = NonNullable<UiDriveView['selectedTab']>
type Entity = NonNullable<UiDriveView['selectedEntity']>

const PORTALS: readonly Overlay[] = ['dialog','menu','submenu','popover','select','detail-workload','detail-queue','detail-new-project','detail-decided','detail-try-it']
const SHELL_TABS: readonly Tab[] = ['home','reports','routines','actions','work']
const WORK_TABS: readonly Tab[] = ['work','reviews','numbers']

function marker<T extends string>(id: string | null, allowed: readonly T[]): T | undefined {
  return allowed.find(key => key === id)
}

type Layer = {node: HTMLElement; z: number}

/** The reviewed shell layers use positioned z-index, Motion transforms and isolation. Compare
 * siblings within their outer stacking context before considering descendants' local z-index. */
function stackPath(node: HTMLElement): Layer[] {
  const levels: Layer[] = []
  for (let current: HTMLElement | null = node; current; current = current.parentElement) {
    const style = current.ownerDocument.defaultView?.getComputedStyle(current)
    if (!style) continue
    const z = Number(style.zIndex)
    const context = Number.isFinite(z) || style.position === 'fixed' || style.position === 'sticky' || style.isolation === 'isolate' ||
      Boolean(style.transform && style.transform !== 'none') || Boolean(style.translate && style.translate !== 'none') ||
      Boolean(style.filter && style.filter !== 'none') || Number(style.opacity) < 1
    if (current === node || context) levels.unshift({node: current, z: Number.isFinite(z) ? z : 0})
  }
  return levels
}

export function observedOverlays(scope: ParentNode, drawn: Drawn) {
  const entries: {kind: Overlay; node: HTMLElement; order: number; layers: Layer[]}[] = []
  for (const node of scope.querySelectorAll<HTMLElement>('[data-ui-drive-overlay], [data-canvas-browser-area], [data-detail]')) {
    const kind = marker(node.getAttribute('data-ui-drive-overlay'), UI_DRIVE_OVERLAYS) ??
      (node.hasAttribute('data-canvas-browser-area') ? 'native-browser' : node.hasAttribute('data-detail') ? 'detail' : undefined)
    if (!kind || (PORTALS.includes(kind) && (!node.hasAttribute('data-open') || node.hasAttribute('data-closed'))) || !drawn(node)) continue
    entries.push({kind, node, order: entries.length, layers: stackPath(node)})
  }
  entries.sort((left, right) => {
    for (let i = 0; i < Math.min(left.layers.length, right.layers.length); i++) {
      const a = left.layers[i]!, b = right.layers[i]!
      if (a.node === b.node) continue
      if (a.z !== b.z) return a.z - b.z
      const relation = a.node.compareDocumentPosition?.(b.node) ?? 0
      // Node.DOCUMENT_POSITION_FOLLOWING / PRECEDING; no dependency on globals in the fixture.
      return relation & 4 ? -1 : relation & 2 ? 1 : left.order - right.order
    }
    return left.layers.length - right.layers.length || left.order - right.order
  })
  const top = entries.at(-1)
  return {stack: entries.slice(-16).map(entry => entry.kind), top}
}

const ariaBoolean = (element: HTMLElement, key: string) => {
  const value = element.getAttribute(key)
  return value === 'true' ? true : value === 'false' ? false : undefined
}

export function observedControls(scope: ParentNode, drawn: Drawn, reachable: Reachable, active?: Element | null) {
  const found: {state: ObservedControl; node: HTMLElement}[] = []
  const ids = new Set<ObservedControl['id']>()
  const duplicates = new Set<ObservedControl['id']>()
  for (const node of scope.querySelectorAll<HTMLElement>('[data-ui-drive-control]')) {
    const id = marker(node.getAttribute('data-ui-drive-control'), UI_DRIVE_OBSERVED_CONTROLS)
    if (!id || !drawn(node)) continue
    const enabled = !node.matches(':disabled') && ariaBoolean(node, 'aria-disabled') !== true
    // Disabled native buttons intentionally have pointer-events:none; test their paint owner
    // without treating them as actionable, and omit a covered or clipped control.
    if (!reachable(node, !enabled)) continue
    if (ids.has(id)) { duplicates.add(id); continue }
    ids.add(id)
    const state: ObservedControl = {id, enabled}
    const nativeCheck = node.matches('input[type="checkbox"]') || node.matches('input[type="radio"]')
    if (nativeCheck) {
      const input = node as HTMLInputElement
      state.checked = input.indeterminate ? 'mixed' : input.checked
    } else {
      const checked = node.getAttribute('aria-checked')
      if (checked === 'true' || checked === 'false' || checked === 'mixed') state.checked = checked === 'mixed' ? 'mixed' : checked === 'true'
    }
    const expanded = ariaBoolean(node, 'aria-expanded')
    if (expanded !== undefined) state.expanded = expanded
    const selected = ariaBoolean(node, 'aria-selected')
    if (selected !== undefined) state.selected = selected
    found.push({state, node})
  }
  const unique = found.filter(entry => !duplicates.has(entry.state.id))
  return {states: unique.map(entry => entry.state), focus: unique.find(entry => entry.node === active)?.state.id}
}

export function observedTab(nav: HTMLElement | null | undefined, owner: HTMLElement, screen: string, drawn: Drawn, reachable: Reachable): Tab | undefined {
  const active = (scope: HTMLElement | null | undefined, allowed: readonly Tab[], attribute: string, value: string) => {
    const nodes = [...(scope?.querySelectorAll<HTMLElement>('[data-ui-drive-tab]') ?? [])].filter(node => drawn(node) && reachable(node) && node.getAttribute(attribute) === value)
    return nodes.length === 1 ? marker(nodes[0]!.getAttribute('data-ui-drive-tab'), allowed) : undefined
  }
  return (screen === 'work' && active(owner, WORK_TABS, 'aria-selected', 'true')) || active(nav, SHELL_TABS, 'aria-current', 'page')
}

/** Entity markers are only placed on the successful mounted route root; legacy selection remains
 * an internal identity, including screens where no reviewed exact ID marker exists. */
export function observedEntity(owner: HTMLElement, screen: string, selection: string | null, drawn: Drawn): Entity | undefined {
  const root = owner.firstElementChild as HTMLElement | null
  const expected = ({reports:'report', routines:'routine', actions:'action', project:'project', proof:'proof', digest:'digest', review:'review'} as const)[screen as 'reports' | 'routines' | 'actions' | 'project' | 'proof' | 'digest' | 'review']
  if (!expected || !drawn(root) || root.getAttribute('data-ui-drive-entity-kind') !== expected) return
  const id = root.getAttribute('data-ui-drive-entity-id')
  if (expected==='review' && id) {
    const target=targetOfReviewId(id)
    return target && reviewIdOf(target)===id && selection===`review:${id}` ? {kind:'review',id} : undefined
  }
  if (id && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(id) && selection === `${screen}:${id}`) return {kind: expected, id}
}
