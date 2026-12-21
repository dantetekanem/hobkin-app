import { spotlightFields, spotlightRows, type SpotlightPort } from '../src/app/shell-spotlight.ts'

import { searchSpotlight } from '../src/app/spotlight-search.ts'
import type { SpotlightTarget } from '../src/app/spotlight-entries.ts'

/** A tiny mounted document, not a drive port: CSS selectors, hit tests, geometry and owner identity
 * are consumed by the production mounted reader. Only rendering/painting and DOM events are simulated. */
export function mountedPage() {
  interface Node {
    dataset: Record<string, string>; selectors: Map<string, Node>; attrs: Map<string, string>
    disabled: boolean; isConnected: boolean; parentElement: Node | null; firstElementChild: Node | null
    checked?: boolean; indeterminate?: boolean; textContent?: string
    ownerDocument: EventTarget; querySelector(s: string): Node | null; querySelectorAll(s: string): (Node | undefined)[]
    getAttribute(s: string): string | null; hasAttribute(s: string): boolean; matches(s: string): boolean; closest(s: string): Node | null
    focus(): void; contains(other: unknown): boolean; getBoundingClientRect(): object; getClientRects(): object[]
  }
  const page = new EventTarget()
  const window = new EventTarget()
  const watchers = new Set<() => void>()
  const changed = () => watchers.forEach(watch => watch())
  const rect = { top: 0, left: 0, bottom: 20, right: 20 }
  let mounted = 'home'
  let hit: Node
  let focusCalls = 0
  let marked: Node[] = []
  let overlays: Node[] = []
  const byMarker = (nodes: Node[], selector: string) => nodes.filter(node => node.matches(selector))
  function element(dataset: Record<string, string> = {}): Node {
    const selectors = new Map<string, Node>()
    const attrs = new Map<string, string>()
    const node = {
      dataset, selectors, attrs, disabled: false, isConnected: true, parentElement: null as Node | null, firstElementChild: null as Node | null,
      ownerDocument: page,
      querySelector: (s: string) => selectors.get(s) ?? null,
      querySelectorAll: (s: string) => selectors.has(s) ? [selectors.get(s)] : [],
      getAttribute: (s: string) => attrs.get(s) ?? (s.startsWith('data-') ? dataset[s.slice(5).replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase())] ?? null : null),
      hasAttribute: (s: string) => node.getAttribute(s) !== null,
      matches: (selector: string) => selector.split(',').some(part => {
        const attributes = [...part.matchAll(/\[([\w-]+)(?:="([^"]+)")?\]/g)]
        if (attributes.length === 0) return part.trim() === ':disabled' && node.disabled
        return attributes.every(([, name, value]) => value === undefined ? node.hasAttribute(name!) : node.getAttribute(name!) === value)
      }),
      closest: (selector: string): Node | null => node.matches(selector) ? node : node.parentElement?.closest(selector) ?? null,
      focus: () => { focusCalls++; document.activeElement = node; changed() },
      contains: (other: unknown) => node === other || node.firstElementChild === other || (other !== null && typeof other === 'object' && 'parentElement' in other && other.parentElement === node),
      getBoundingClientRect: () => { hit = node; return rect },
      getClientRects: () => [rect],
    }
    return node
  }
  const main = element({ activeCanvasScreen: mounted })
  let section = element({ canvasScreen: mounted })
  let content = element()
  const nav = element()
  const work = element()
  const tabs = ['home','reports','routines','actions','reviews','work'].map(id => {
    const tab = id === 'work' ? work : element()
    tab.dataset.uiDriveTab = id
    nav.selectors.set(`button[data-ui-drive-tab="${id}"]`, tab)
    return tab
  })
  nav.querySelectorAll = s => byMarker(tabs, s)
  main.selectors.set('[data-screen-menu] nav[aria-label="Screens"]', nav)
  const dock = element()
  const twins = ['run-one','run-two'].map(id => element({agentRow:id}))
  dock.querySelectorAll = key => key === '[role="option"][data-agent-row]' ? twins : []
  const panel = element(), field = element(), list = Object.assign(element(), {scrollHeight:40, clientHeight:20, scrollTop:0})
  let rows = [element({spotlightKey:'screen:work'}),element({spotlightKey:'screen:home'}),element({spotlightKey:'tip:fixture'}),element({spotlightKey:'workflow:effect'})]
  panel.selectors.set('input[role="combobox"]', field)
  panel.selectors.set('[role="listbox"][aria-label="Found"]', list)
  panel.selectors.set('[role="listbox"]', list)
  panel.querySelectorAll = key => key.includes('[data-spotlight-key]') ? rows : []
  let showPanel = false
  let originalFocus: Node | undefined
  let replaceSpotRows: (() => void) | undefined
  const spot = (open: boolean, close: () => void, targets?: () => readonly SpotlightTarget[]) => {
    showPanel = open
    if (open) {
      originalFocus = document.activeElement
      const port: SpotlightPort = {text:'', chosen:'screen:work', rows:[{key:'screen:work',title:'Work',destination:{screen:'work'}},{key:'screen:home',title:'Home',destination:{screen:'home'}},{key:'tip:fixture',title:'Tip title',tip:'Read here'},{key:'workflow:effect',title:'Run something'}],
        close, filter: text => { port.text = text; port.chosen = 'screen:work'; replaceSpotRows?.(); changed() }, point: key => { port.chosen = key; changed() }}
      if (targets) {
        replaceSpotRows = () => {
          port.rows = spotlightRows(searchSpotlight(targets(), port.text).flatMap(group => group.entries))
          rows = port.rows.map(row => element({spotlightKey:row.key}))
          port.chosen = port.rows[0]?.key
        }
        replaceSpotRows()
      }
      spotlightFields.set(field, port)
      field.focus()
    } else {
      spotlightFields.delete(field); replaceSpotRows = undefined
      originalFocus?.focus()
    }
    changed()
  }
  const chat = element()
  chat.closest = selector => selector === '[data-chat-side]' ? chat : null
  dock.closest = selector => selector === '[data-agents-dock]' ? dock : null
  const body = element()
  const dialog = element()
  let showDialog = false
  Object.assign(window, { innerWidth: 100, innerHeight: 100, getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1', overflowX: 'visible', overflowY: 'visible' }) })
  const document = Object.assign(page, {
    defaultView: window, visibilityState: 'visible', body, documentElement: body, activeElement: body,
    getElementById: () => null, hasFocus: () => true, elementFromPoint: () => hit,
    querySelector: (s: string) => s === '[data-active-canvas-screen]' ? main : s === '[data-chat-side] [data-part="composer"] textarea[aria-label="Message hobkin"]' ? chat : s === '[data-chat-side] [data-agents-dock]' ? dock : s === '[data-spotlight][role="dialog"]' && showPanel ? panel : null,
    querySelectorAll: (s: string) => [...(s.includes('[role="dialog"]') ? [...(showPanel ? [panel] : []), ...(showDialog ? [dialog] : [])] : []), ...byMarker([...overlays, ...marked], s)],
  })
  const mount = (screen: string, mountedId?: string) => {
    mounted = screen
    content.isConnected = false
    section.isConnected = false
    main.dataset.activeCanvasScreen = screen
    for (const tab of tabs) {
      if (tab.dataset.uiDriveTab === screen) tab.attrs.set('aria-current', 'page')
      else tab.attrs.delete('aria-current')
    }
    section = element({ canvasScreen: screen })
    content = element()
    marked = []
    const selection = element()
    selection.parentElement = content
    content.parentElement = section
    const contentQuery = content.querySelectorAll
    content.querySelectorAll = s => [...contentQuery(s), ...byMarker([selection, ...marked], s)]
    const contentOne = content.querySelector
    content.querySelector = s => contentOne(s) ?? byMarker([selection, ...marked], s)[0] ?? null
    if (screen.startsWith('agent:')) {
      const id = screen.slice(6), input = element({ agentInput: id })
      input.attrs.set('data-agent-input', id)
      input.closest = selector => selector === '[data-agent-input]' ? input : null
      input.matches = selector => selector.startsWith('input, textarea,')
      section.selectors.set('[data-agent-input]', input)
      content.selectors.set('[data-ui-drive-shown-agent], [data-agent-pane]', element({ uiDriveShownAgent: id }))
    } else {
      selection.attrs.set('data-ui-drive-selection', mountedId ?? 'private-fixture-entity')
      if (screen === 'routines' && mountedId) {
        Object.assign(selection.dataset, { uiDriveEntityKind: 'routine', uiDriveEntityId: mountedId })
      }
    }
    if (screen === 'settings') {
      const card = Object.assign(element(), {scrollIntoView: () => {}})
      card.attrs.set('aria-label', 'Movement'); card.parentElement = content
      const control = element(); control.parentElement = card; card.selectors.set('[data-stop]:not(:disabled)', control)
      content.selectors.set('section[aria-label]', card)
      section.contains = other => other === control || other === card || other === selection || other === section
    }
    content.firstElementChild = selection
    section.selectors.set(':scope > [data-ui-drive-content]', content)
    if (screen !== 'settings') section.contains = other => other === section || other === selection
    content.closest = selector => selector === '[data-canvas-screen]' ? section : null
    main.selectors.set('[data-canvas-screen]', section)
    document.activeElement = selection
    changed()
  }
  mount('home')
  class Observer {
    readonly callback: () => void
    constructor(callback: () => void) { this.callback = callback }
    observe() { watchers.add(this.callback) }
    disconnect() { watchers.delete(this.callback) }
  }
  return {
    document: document as unknown as Document, Observer, mount, spot, refreshSpot: () => { replaceSpotRows?.(); changed() }, mounted: () => mounted,
    content: () => content, nav, element, changed,
    addFrame: (src: string, sandbox: string) => {
      const frame = element({ uiDriveReviewedFrame: "" })
      frame.attrs.set("src", src); frame.attrs.set("sandbox", sandbox)
      frame.parentElement = content
      content.selectors.set(":scope > iframe[data-ui-drive-reviewed-frame]", frame)
      changed()
      return frame
    },
    enableWork: (enabled: boolean) => { work.disabled = !enabled; changed() },
    workRole: (role: string | null) => { if (role === null) work.attrs.delete('role'); else work.attrs.set('role', role); changed() },
    hide: (hidden: boolean) => { document.visibilityState = hidden ? 'hidden' : 'visible'; page.dispatchEvent(new Event('visibilitychange')) },
    dialog: (open: boolean) => { showDialog = open; changed() },
    mark: (id: string, role: string, attrs: Record<string, string>, tab = false) => {
      const control = element(tab ? { uiDriveTab: id } : { uiDriveControl: id })
      control.parentElement = content
      control.attrs.set('role', role)
      for (const [name, value] of Object.entries(attrs)) control.attrs.set(name, value)
      control.textContent = 'private-fixture-control-text'
      marked.push(control)
      changed()
      return control
    },
    manualState: (element: Node, name: string, value: string) => { element.attrs.set(name, value); changed() },
    overlayStack: (...kinds: string[]) => {
      overlays.forEach(node => { node.isConnected = false })
      overlays = kinds.map(kind => {
        const root = element({ uiDriveOverlay: kind })
        root.attrs.set('role', kind === 'dialog' ? 'dialog' : 'menu')
        root.attrs.set('data-open', '')
        root.textContent = 'private-fixture-overlay-text'
        return root
      })
      changed()
      return overlays
    },
    focusCalls: () => focusCalls,
    activeElement: () => document.activeElement,
  }
}
