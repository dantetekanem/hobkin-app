import { canApplyLayout, isUiDriveLayoutAction, matchesLayoutChange, type LayoutAction, type LayoutReceipt } from '#shared/protocol/ui-drive-layout.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { resolveAgentOpenTarget } from './agent-open-target.ts'
import { applyPlan, openPane, resizeGrid, separateAgent, useGrids } from './grid-store.ts'
import { agentsOf, dividersOf, evened, gridOf, nudged, paneRects, planDrop, rectIn, separate, shareBefore, SMALLEST, type Grid, type Rect } from './grids.ts'
import type { Control, UiDriveObservation } from './ui-drive.ts'
import { CONVERSATION_WIDTH, DIVIDER_WIDTH, useView } from './view-store.ts'

type Evidence = Pick<LayoutReceipt, 'panes' | 'focusedAgent' | 'conversationWidth' | 'dividers'>
type Usable = (node: Element | null | undefined) => boolean
export type LayoutLanding = (observed: UiDriveObservation) => { status: 'waiting' | 'unavailable' | 'stale' } | { status: 'selected'; layout: LayoutReceipt }
const source = () => {
  const host = hostStore.getState()
  return isLive(host) && host.snapshotReady && host.snapshot.connection === 'connected' ? host : null
}
const close = (a: number, b: number) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1
const matchesRect = (a: Rect, b: Rect) => close(a.left, b.left) && close(a.top, b.top) && close(a.width, b.width) && close(a.height, b.height)
const fits = (r: Rect) => r.width >= SMALLEST.row - 0.01 && r.height >= SMALLEST.column - 0.01
const sameGrid = (a: readonly Grid[], b: readonly Grid[]) => JSON.stringify(a) === JSON.stringify(b)
const membership = (host: NonNullable<ReturnType<typeof source>>) => JSON.stringify([
  host.snapshot.runs?.map(run => [run.id, run.kind, run.state]), host.snapshot.hobkins?.map(hobkin => hobkin.id),
])

/** No selector supplied by the caller. These IDs refer only to unique mounted app-owned markers. */
function unique(root: ParentNode, selector: string): HTMLElement | undefined {
  const nodes = [...root.querySelectorAll<HTMLElement>(selector)].filter(node => !node.closest('[inert], [hidden], [aria-hidden="true"]'))
  return nodes.length === 1 ? nodes[0] : undefined
}

function agentId(handle: string, host: NonNullable<ReturnType<typeof source>>): string | undefined {
  if (!/^(job|durable):/.test(handle)) return
  const destination = resolveAgentOpenTarget(host.snapshot, handle)
  return destination?.screen === 'agent' ? destination.id : undefined
}
function handleOf(id: string, host: NonNullable<ReturnType<typeof source>>): string | undefined {
  const handles = [`job:${id}`, ...(id.startsWith('hobkin:') ? [`durable:${id.slice(7)}`] : [])]
    .filter(handle => agentId(handle, host) === id)
  return handles.length === 1 ? handles[0] : undefined
}

interface Reading {
  evidence: Evidence
  owner: HTMLElement
  room: Rect
  panes: Map<string, HTMLElement>
  conversation: HTMLElement | undefined
}

function read(page: Document, observation: UiDriveObservation, usable: Usable, host: NonNullable<ReturnType<typeof source>>): Reading | undefined {
  const view = useView.getState()
  if (!observation.visible || observation.overlay || observation.overlayStack?.length || observation.surface || view.veil || view.spotlight || view.previewFrom || view.previewReturn || page.visibilityState !== 'visible' || page.documentElement.hasAttribute('data-agent-drag') || page.querySelector('[data-resizing]')) return
  const owner = observation.owner as HTMLElement | null
  if (!owner || owner.ownerDocument !== page || !usable(owner)) return
  const section = owner.closest('[data-canvas-screen]')
  const canvas = section?.closest('[data-canvas-surface]')
  if (!section || !canvas || !usable(canvas)) return
  const room = section.getBoundingClientRect()
  if (!fits(room) || !matchesRect(room, canvas.getBoundingClientRect())) return // no outgoing slide or split
  const panes = new Map<string, HTMLElement>()
  const evidence: Evidence = { panes: [], dividers: [], focusedAgent: null, conversationWidth: null }
  const chat = unique(page, '[data-chat-side]')
  const divider = unique(page, '[data-layout-conversation-divider]')
  const conversation = chat && divider && usable(chat) && usable(divider) && !chat.matches('[data-covered], [data-under-page]') ? divider : undefined
  if (conversation && chat) {
    if (conversation.getAttribute('role') !== 'separator' || conversation.getAttribute('aria-orientation') !== 'vertical') return
    const chatRect = chat.getBoundingClientRect(), seam = conversation.getBoundingClientRect()
    if (!close(chatRect.width, view.conversationWidth) || !close(seam.left, chatRect.right) || !close(seam.right, room.left) || !close(seam.width, DIVIDER_WIDTH) || Number(conversation.getAttribute('aria-valuenow')) !== view.conversationWidth) return
    evidence.conversationWidth = view.conversationWidth
  }
  if (view.screen !== 'agent') {
    if (observation.screen !== view.screen && observation.routeKey !== view.screen || !conversation) return
    return { evidence, owner, room, panes, conversation }
  }
  const active = view.openAgent
  if (!active || observation.screen !== 'agent' || observation.routeKey !== `agent:${active}` || observation.selection !== `agent:${active}`) return
  const grid = gridOf(useGrids.getState().grids, active)
  const gridNode = unique(owner, '[data-agent-grid]')
  const only = unique(owner, '[data-ui-drive-shown-agent]')
  if (grid ? !gridNode || only : gridNode || !only) return
  const expected = grid ? paneRects(room, grid) : new Map([[active, room]])
  if (gridNode && (!usable(gridNode) || !matchesRect(gridNode.getBoundingClientRect(), room))) return
  const nodes = gridNode ? [...gridNode.querySelectorAll<HTMLElement>('[data-agent-pane]')] : only ? [only] : []
  if (nodes.length !== expected.size) return
  for (const [id, r] of expected) {
    const handle = handleOf(id, host)
    const candidates = nodes.filter(node => (node.dataset.agentPane ?? node.dataset.uiDriveShownAgent) === id)
    const node = candidates.length === 1 ? candidates[0] : undefined
    if (!handle || !node || !usable(node) || !fits(r) || !matchesRect(node.getBoundingClientRect(), r)) return
    panes.set(id, node)
    const rect = node.getBoundingClientRect()
    evidence.panes.push({ agent: handle, left: Math.round(rect.left - room.left), top: Math.round(rect.top - room.top), width: Math.round(rect.width), height: Math.round(rect.height) })
  }
  if (page.hasFocus() && usable(page.activeElement)) {
    const focused = [...panes].find(([, node]) => node.contains(page.activeElement))?.[0]
    evidence.focusedAgent = focused ? handleOf(focused, host) ?? null : null
  }
  if (grid && gridNode) {
    const lines = [...gridNode.querySelectorAll<HTMLElement>('[data-grid-line]')]
    const expected = dividersOf(grid)
    if (lines.length !== expected.length) return
    for (const line of expected) {
      const candidates = lines.filter(node => node.dataset.layoutLine === String(line.line ?? 'lines') && node.dataset.layoutAfter === String(line.after))
      const node = candidates.length === 1 ? candidates[0] : undefined
      const position = Math.round(shareBefore(grid, line) * 100)
      if (!node || !usable(node) || node.getAttribute('role') !== 'separator' || node.getAttribute('aria-orientation') !== (line.axis === 'row' ? 'vertical' : 'horizontal') || !matchesRect(node.getBoundingClientRect(), rectIn(line.place, room)) || Number(node.getAttribute('aria-valuenow')) !== position) return
      evidence.dividers.push({ line: line.line, after: line.after, axis: line.axis, position })
    }
  }
  return { evidence, owner, room, panes, conversation }
}

/** A one-use receipt belongs to this adapter, host and exact committed layout. The actual application primitives
 * change presentation only; no agent is created, stopped, sent a message, or given another canvas. */
export function createMountedLayout(page: Document, usable: Usable, takeover: () => number = () => 0) {
  let issued: { receipt: LayoutReceipt; owner: HTMLElement; source: NonNullable<ReturnType<typeof source>>; signature: string; intent: number } | undefined
  const signature = (reading: Reading, host: NonNullable<ReturnType<typeof source>>) => JSON.stringify([
    reading.evidence, reading.room.left, reading.room.top, reading.room.width, reading.room.height,
    useView.getState().screen, useView.getState().openAgent, useGrids.getState().grids, membership(host),
  ])
  const sameSource = (before: NonNullable<ReturnType<typeof source>>, now: NonNullable<ReturnType<typeof source>>) => before.epoch === now.epoch && before.home === now.home && before.owner === now.owner
  const open = (action: LayoutAction, before: UiDriveObservation, mayAct: () => boolean): LayoutLanding | undefined => {
    if (!isUiDriveLayoutAction(action)) return
    const previous = issued, intent = takeover()
    issued = undefined
    if (action.op !== 'show' && (!previous || action.ref !== previous.receipt.ref || intent !== previous.intent)) return () => ({ status: 'stale' })
    const host = source()
    if (!host || !mayAct()) return
    const current = read(page, before, usable, host)
    if (!current) return
    if (action.op !== 'show' && (!previous || previous.owner !== current.owner || !sameSource(previous.source, host) || previous.signature !== signature(current, host))) return () => ({ status: 'stale' })
    if (!canApplyLayout(action, previous?.receipt ?? null)) return
    const view = useView.getState(), grids = useGrids.getState().grids
    let expectedGrids = grids, expectedActive = view.screen === 'agent' ? view.openAgent : null
    let expectedWidth = view.conversationWidth
    let apply = () => {}
    let focus = false, focused = false
    const shown = gridOf(grids, expectedActive)
    if (action.op === 'join' || action.op === 'move' || action.op === 'swap') {
      const agent = agentId(action.agent, host), target = agentId(action.target, host)
      if (!agent || !target || !current.panes.has(target) || (action.op === 'join') === current.panes.has(agent)) return
      const plan = planDrop({ grids, page: expectedActive, dragged: agent, target: action.op === 'swap' ? { kind: 'replace', agent: target } : { kind: 'side', agent: target, side: action.side } })
      if (!plan || [...paneRects(current.room, plan.grid).values()].some(rect => !fits(rect))) return
      expectedGrids = plan.grids; expectedActive = plan.active; focus = true
      apply = () => applyPlan(plan, false)
    } else if (action.op === 'focus' || action.op === 'separate') {
      const agent = agentId(action.agent, host)
      if (!agent || !current.panes.has(agent)) return
      focus = true
      if (action.op === 'focus') {
        expectedActive = agent
        apply = () => openPane(agent)
      } else {
        const apart = separate(grids, agent, id => Boolean(handleOf(id, host)))
        if (!shown || !apart) return
        expectedGrids = apart.grids; expectedActive = expectedActive === agent ? apart.show : expectedActive
        apply = () => { separateAgent(agent, false) }
      }
    } else if (action.op === 'resize' || action.op === 'reset') {
      if (action.target === 'conversation') {
        if (!current.conversation) return
        expectedWidth = action.op === 'reset' ? CONVERSATION_WIDTH.initial : action.width
        const resizedRoom = { ...current.room, width: current.room.width + view.conversationWidth - expectedWidth }
        if (!fits(resizedRoom) || shown && [...paneRects(resizedRoom, shown).values()].some(rect => !fits(rect))) return
        apply = () => view.resizeConversation(expectedWidth)
      } else {
        if (!shown || !expectedActive) return
        const divider = dividersOf(shown).find(line => line.line === action.line && line.after === action.after)
        if (!divider) return
        const changed = action.op === 'reset' ? evened(shown, divider) : nudged(shown, divider, action.direction === 'less' ? -0.05 : 0.05, divider.axis === 'row' ? current.room.width : current.room.height)
        if ([...paneRects(current.room, changed).values()].some(rect => !fits(rect))) return
        if (action.op === 'resize') {
          const prior = Math.round(shareBefore(shown, divider) * 100), next = Math.round(shareBefore(changed, divider) * 100)
          if (action.direction === 'more' ? next <= prior : next >= prior) return
        }
        expectedGrids = grids.map(grid => grid === shown ? { ...shown, lines: changed.lines } : grid)
        const active = expectedActive
        apply = () => resizeGrid(active, shown, changed)
      }
    }
    if (!mayAct() || takeover() !== intent || (focus && !page.hasFocus())) return
    apply()
    return observed => {
      const latest = source(), after = useView.getState()
      if (!mayAct() || takeover() !== intent || !latest || !sameSource(host, latest) || membership(host) !== membership(latest) || !observed.visible || observed.overlay || observed.overlayStack?.length || observed.surface || after.screen !== view.screen || (after.screen === 'agent' && after.openAgent !== expectedActive) || after.conversationWidth !== expectedWidth || !sameGrid(expectedGrids, useGrids.getState().grids) || observed.owner !== current.owner) return { status: 'unavailable' }
      if (expectedActive && !handleOf(expectedActive, latest) || expectedActive && gridOf(expectedGrids, expectedActive) && agentsOf(gridOf(expectedGrids, expectedActive)!).some(agent => !handleOf(agent, latest))) return { status: 'unavailable' }
      let rendered = read(page, observed, usable, latest)
      if (!rendered) return { status: 'waiting' }
      const delta = expectedWidth - view.conversationWidth
      const expectedRoom = { ...current.room, width: current.room.width - delta, left: current.room.left + delta }
      if (!matchesRect(rendered.room, expectedRoom)) return { status: 'unavailable' }
      if (focus && expectedActive) {
        if (!page.hasFocus()) return { status: 'unavailable' }
        const pane = rendered.panes.get(expectedActive)
        const inputs = pane && [...pane.querySelectorAll<HTMLElement>('[data-agent-input]')].filter(node => node.dataset.agentInput === expectedActive && usable(node))
        const input = inputs?.length === 1 ? inputs[0] : undefined
        if (!input) return { status: 'waiting' }
        if (page.activeElement !== input) {
          if (focused || !mayAct()) return { status: 'unavailable' }
          input.focus({ preventScroll: true })
          if (page.activeElement !== input || !mayAct()) return { status: 'unavailable' }
        }
        focused = true
        rendered = read(page, observed, usable, latest)
        if (!rendered || rendered.evidence.focusedAgent !== handleOf(expectedActive, latest)) return { status: 'waiting' }
      }
      if (!mayAct() || takeover() !== intent) return { status: 'unavailable' }
      const layout: LayoutReceipt = { action, ref: crypto.randomUUID(), ...rendered.evidence }
      if (!matchesLayoutChange(action, previous?.receipt ?? null, layout)) return { status: 'waiting' }
      issued = { receipt: layout, owner: rendered.owner, source: latest, signature: signature(rendered, latest), intent }
      return { status: 'selected', layout }
    }
  }
  type GestureEntry = {control: Control; agent: string; side?: 'left'|'right'|'top'|'bottom'; tab?: boolean}
  const gestureEntries = (observed: UiDriveObservation): GestureEntry[] => {
    const host = source(), current = host && read(page, observed, usable, host)
    if (!host || !current || !current.panes.size) return []
    const entries:GestureEntry[] = [], stamp = signature(current,host)
    const make=(owner:HTMLElement,agent:string,label:string,side?:GestureEntry['side'],tab=false):GestureEntry=>({agent,side,tab,control:{
      key:JSON.stringify(['layout',agent,side,tab,stamp]),owner,role:tab?'button':'region',label,disabled:false,gestures:['drag'],
    }})
    // The agents row is the native drag handle source. Never offer ordinary screen tabs.
    const nav = page.querySelector('[data-active-canvas-screen]')?.querySelector('[data-screen-menu] nav[aria-label="Agents"]')
    const tabs = [...(nav?.querySelectorAll<HTMLElement>('button[data-ui-drive-agent]')??[])].filter(node=>usable(node)&&!node.matches(':disabled,[aria-disabled="true"]'))
    const active=useView.getState().openAgent, grids=useGrids.getState().grids
    const valid=(agent:string,target:string,side:GestureEntry['side'])=>{
      if(!side||agent===target)return false
      const plan=planDrop({grids,page:active,dragged:agent,target:{kind:'side',agent:target,side}})
      return Boolean(plan&&[...paneRects(current.room,plan.grid).values()].every(fits))
    }
    const availableTabs=tabs.slice(0,32).flatMap((node,index)=>{
      const agent=node.dataset.uiDriveAgent
      if(!agent||tabs.filter(tab=>tab.dataset.uiDriveAgent===agent).length!==1||!handleOf(agent,host)||current.panes.has(agent))return []
      return [make(node,agent,`Agent tab ${index+1} (drag to split)`,undefined,true)]
    })
    const sourceAgents=[...current.panes.keys(), ...availableTabs.map(entry=>entry.agent)]
    entries.push(...availableTabs.filter(entry=>[...current.panes].some(([target])=>(['left','right','top','bottom'] as const).some(side=>valid(entry.agent,target,side)))))
    for(const [index,[agent,owner]] of [...current.panes].entries()){
      if(current.panes.size>1)entries.push(make(owner,agent,`Agent pane ${index+1} (swap)`))
      for(const side of ['left','right','top','bottom'] as const){
        if(sourceAgents.some(from=>valid(from,agent,side)))entries.push(make(owner,agent,`Drop ${side} of agent pane ${index+1}`,side))
      }
    }
    return entries.slice(0,64)
  }
  const gestureControls = (observed:UiDriveObservation) => gestureEntries(observed).map(entry=>entry.control)
  const drag = (before: UiDriveObservation, from: Control, to: Control, mayAct: () => boolean) => {
    const host = source(), current = host && read(page,before,usable,host)
    if (!host || !current || !mayAct()) return
    const entries=gestureEntries(before), find=(ref:Control)=>entries.find(entry=>entry.control.owner===ref.owner&&entry.control.key===ref.key)
    const origin=find(from), destination=find(to)
    if(!origin||!destination||origin.side||destination.tab||origin.agent===destination.agent||origin.tab&&!destination.side)return
    const agent=handleOf(origin.agent,host),target=handleOf(destination.agent,host)
    if(!agent||!target)return
    const shown = open({kind:'layout',op:'show'},before,mayAct)?.(before)
    if (shown?.status !== 'selected') return
    const args = {kind:'layout' as const,ref:shown.layout.ref,agent,target}
    const action:LayoutAction=destination.side?{...args,op:origin.tab?'join':'move',side:destination.side}:{...args,op:'swap'}
    const landed = open(action,before,mayAct)
    return landed && ((obs:UiDriveObservation) => landed(obs).status==='selected')
  }
  // Invalidate even if an obscuring sheet or different layout is later restored.
  return Object.assign(open, {
    gestureControls, drag,
    hasReference: () => issued !== undefined,
    verify: (observed: UiDriveObservation) => {
      if (!issued) return
      const host = source(), current = host && read(page, observed, usable, host)
      if (!host || !current || issued.intent !== takeover() || issued.owner !== current.owner || !sameSource(issued.source, host) || issued.signature !== signature(current, host)) issued = undefined
    },
  })
}
