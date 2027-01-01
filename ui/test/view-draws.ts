import { mock } from 'bun:test'
import { act, createElement, type ReactNode } from 'react'



/**
 * Modules a test stands in for, each by a path under ui/src (`features/home/Sections.tsx`) or a package name
 * (`motion/react`), with what it exports in their place: parts that count their draws, or that draw only their children.
 */
export type StandIns = Record<string, Record<string, unknown>>

/** Register only the test doubles. Bun reads the normal TSX and tsconfig aliases directly. */
export function readViews(standIns: StandIns = {}): void {
  for (const [key, exports] of Object.entries(standIns)) {
    mock.module(/\.[jt]sx?$/.test(key) ? `@/${key}` : key, () => exports)
  }
}

/** A stand-in that draws nothing and counts its draws in `draws` under `name`. */
export const counted = (draws: Record<string, number>, name: string) =>
  function StandIn(): null {
    draws[name] = (draws[name] ?? 0) + 1
    return null
  }

/** A stand-in that draws only its children, as a box of motion or an entrance does. */
export const passing = ({ children }: { children?: ReactNode }): ReactNode => children ?? null

/** Motion's elements, each drawing only its children. */
export const stillMotion = new Proxy({}, { get: () => passing })

/** Just enough of a page for React to put elements in: nodes that hold children, attributes and text. */
class Node {
  childNodes: Node[] = []
  attributes: Record<string, string> = {}
  style = { setProperty() {}, removeProperty() {} }
  parentNode: Node | null = null
  nodeValue: string | null = null
  nodeType: number
  nodeName: string
  ownerDocument: object
  namespaceURI = 'http://www.w3.org/1999/xhtml'

  constructor(nodeType: number, nodeName: string, ownerDocument: object) {
    this.nodeType = nodeType
    this.nodeName = nodeName
    this.ownerDocument = ownerDocument
  }

  get tagName() {
    return this.nodeName
  }
  get firstChild() {
    return this.childNodes[0] ?? null
  }
  get textContent(): string {
    return this.nodeValue ?? this.childNodes.map((child) => child.textContent).join('')
  }
  set textContent(text: string) {
    this.childNodes = []
    if (text) this.appendChild(Object.assign(new Node(3, '#text', this.ownerDocument), { nodeValue: text }))
  }
  appendChild(child: Node) {
    return this.insertBefore(child, null)
  }
  insertBefore(child: Node, before: Node | null) {
    child.parentNode?.removeChild(child)
    const at = before ? this.childNodes.indexOf(before) : -1
    this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, child)
    child.parentNode = this
    return child
  }
  removeChild(child: Node) {
    this.childNodes = this.childNodes.filter((each) => each !== child)
    child.parentNode = null
    return child
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = String(value)
  }
  removeAttribute(name: string) {
    delete this.attributes[name]
  }
  get options(): Node[] {
    return this.childNodes.flatMap(child => child.tagName === 'OPTION' ? [child] : child.options)
  }
  matches(selector:string):boolean {
    // Keep lists inside :not(...) together, e.g. the setup's text-input exceptions.
    return selector.split(/,(?![^()]*\))/).some(part => {
      part=part.trim()
      const descendant = part.match(/^(\[[^\]]+\])\s+(\[[^\]]+\])$/)
      if (descendant) return this.matches(descendant[2]!) && !!this.parentNode?.closest(descendant[1]!)
      const not = part.match(/:not\(([^()]+)\)/)
      if (not) return !this.matches(not[1]!) && this.matches(part.replace(not[0], '') || '*')
      if (part === '*') return true
      if (part.includes(':disabled') && !this.disabled) return false
      const tag=part.match(/^[a-zA-Z][\w-]*/)?.[0]
      if(tag&&this.tagName!==tag.toUpperCase())return false
      for(const [,name,quoted,unquoted] of part.matchAll(/\[([^\]=]+)(?:=(?:"([^"]*)"|([^\]"\s]+)))?\]/g)) {
        const value = quoted ?? unquoted
        if(!Object.hasOwn(this.attributes,name!)||value!==undefined&&this.attributes[name!]!==value)return false
      }
      return Boolean(tag||part.includes('[')||part===':disabled')
    })
  }
  get parentElement() { return this.parentNode }
  get isConnected() { return this.parentNode !== null }
  get disabled() { return Object.hasOwn(this.attributes,"disabled") }
  get dataset() { return Object.fromEntries(Object.entries(this.attributes).filter(([k])=>k.startsWith('data-')).map(([k,v])=>[k.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase()),v])) }
  closest(selector:string):Node|null { return this.matches(selector)?this:this.parentNode?.closest(selector)??null }
  querySelector(selector:string):Node|null { for(const child of this.childNodes){if(child.matches(selector))return child;const nested=child.querySelector(selector);if(nested)return nested}return null }
  querySelectorAll(selector:string):Node[] { const out:Node[]=[]; for(const child of this.childNodes){if(child.matches(selector))out.push(child);out.push(...child.querySelectorAll(selector))} return out }
  scrollTop = 0
  scrollHeight = 0
  clientHeight = 0
  value = ''
  files: File[] = []
  focus() {
    if (this.disabled || this.closest('[inert]')) return
    Object.assign(this.ownerDocument, { activeElement: this })
  }
  getAttribute(name: string) { return this.attributes[name] ?? null }
  hasAttribute(name: string) { return Object.hasOwn(this.attributes, name) }
  getClientRects() { return this.isConnected ? [this.getBoundingClientRect()] : [] }
  getBoundingClientRect() { return { x: 0, y: 0, left: 0, top: 0, right: 180, bottom: 32, width: 180, height: 32 } }
  setSelectionRange() {}
  scrollIntoView() {}
  contains(node: Node): boolean { return node === this || this.childNodes.some(child => child.contains(node)) }
  type = ''
  checked = false
  private listeners: Record<string, (event: object) => void> = {}
  addEventListener(type: string, listener: (event: object) => void, capture = false) {
    if (['focusin', 'focusout', 'pointerdown', 'input', 'click', 'keydown'].includes(type) || (!capture && ['change', 'paste'].includes(type))) {
      this.listeners[capture ? `capture:${type}` : type] = listener
    }
  }
  removeEventListener() {}
  press(key: string, detail: Partial<KeyboardEvent> = {}) { this.bubble('keydown', key, detail) }
  pointerDown() { this.bubble('pointerdown') }
  paste(files: File[]) { this.bubble('paste', undefined, { clipboardData: { files } }) }
  pick(files: File[]) { this.files = files; this.bubble('change') }
  // React DOM falls back to its legacy input listener when loaded without a browser.
  attachEvent() {}
  detachEvent() {}
  input() { this.bubble('input') }
  focusIn() { this.focus(); this.bubble('focusin') }
  focusOut(relatedTarget: Node | null) { this.bubble('focusout', undefined, { relatedTarget }) }
  private bubble(type: 'click' | 'change' | 'keydown' | 'paste' | 'pointerdown' | 'input' | 'focusin' | 'focusout', key?: string, extra = {}) {
    const event = { type, key, button: 0, detail: 0, target: this, preventDefault() {}, stopPropagation() {}, ...extra }
    const path: Node[] = []
    for (let node: Node | null = this; node; node = node.parentNode) path.push(node)
    for (const node of path.toReversed()) node.listeners[`capture:${type}`]?.(event)
    for (const node of path) node.listeners[type]?.(event)
  }
  click() {
    if (this.attributes.disabled !== undefined) return
    if (this.type === 'checkbox') this.checked = !this.checked
    this.bubble('click')
    // Browser default disclosure behavior; no app callback is involved.
    if(this.tagName==='SUMMARY'&&this.parentNode?.tagName==='DETAILS'){const parent=this.parentNode;if('open'in parent.attributes)parent.removeAttribute('open');else parent.setAttribute('open','')}
  }
  choose(value: string) { this.value = value; this.bubble('change') }
}

/**
 * Mounts a view with React's own client renderer on a page of plain nodes, so its own elements draw and a test counts
 * how often the parts it stands in for draw. Parts that need a real page are stood in for (`readViews`).
 */
export async function mountView(tree: () => ReactNode, useDocument = false) {
  const global = globalThis as unknown as { window?: Record<string, unknown>; IS_REACT_ACT_ENVIRONMENT?: boolean }
  global.IS_REACT_ACT_ENVIRONMENT = true
  global.window ??= {}
  const pageWindow = global.window!
  pageWindow.HTMLIFrameElement ??= class {}
  pageWindow.HTMLElement ??= Node
  pageWindow.Element ??= Node
  pageWindow.innerWidth ??= 1024
  pageWindow.innerHeight ??= 768
  pageWindow.getComputedStyle ??= () => ({ visibility: 'visible', display: 'block', opacity: '1', overflowX: 'visible', overflowY: 'visible' })
  const page: Record<string, unknown> = { nodeType: 9, HTMLIFrameElement: pageWindow.HTMLIFrameElement, defaultView: pageWindow, addEventListener() {}, removeEventListener() {} }
  const createNode = (tag: string) => new Node(1, tag.toUpperCase(), page)
  page.createElement = createNode
  page.createElementNS = (_space: string, tag: string) => new Node(1, tag, page)
  page.createTextNode = (text: string) => Object.assign(new Node(3, '#text', page), { nodeValue: text })
  const container = new Node(1, 'DIV', page)
  const before = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const beforeElement = Object.getOwnPropertyDescriptor(globalThis, 'Element')
  const beforeHTMLElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement')
  const beforeWindowDocument = Object.getOwnPropertyDescriptor(pageWindow, 'document')
  if (useDocument) {
    page.body = new Node(1, 'BODY', page)
    page.getElementById = () => null
    pageWindow.document = page
    Object.defineProperty(globalThis, 'document', { configurable:true, value:page })
    Object.defineProperty(globalThis, 'Element', { configurable:true, value:Node })
    Object.defineProperty(globalThis, 'HTMLElement', { configurable:true, value:Node })
  } else {
    delete pageWindow.document
  }
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(container as never)
  await act(async () => root.render(createElement(() => tree())))
  return {
    container,
    body: page.body as Node,
    createElement: createNode,
    /** Runs a change, such as a host message into the store, and lets React draw what it causes. */
    async change(run: () => void) {
      await act(async () => run())
    },
    async unmount() {
      await act(async () => root.unmount())
      if (useDocument) {
        if (before) Object.defineProperty(globalThis, 'document', before); else Reflect.deleteProperty(globalThis, 'document')
        if (beforeElement) Object.defineProperty(globalThis, 'Element', beforeElement); else Reflect.deleteProperty(globalThis, 'Element')
        if (beforeHTMLElement) Object.defineProperty(globalThis, 'HTMLElement', beforeHTMLElement); else Reflect.deleteProperty(globalThis, 'HTMLElement')
      }
      if (beforeWindowDocument) Object.defineProperty(pageWindow, 'document', beforeWindowDocument); else Reflect.deleteProperty(pageWindow, 'document')
    },
  }
}
