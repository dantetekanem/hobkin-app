/*
 * The selection menu in a page in the canvas's browser (_specs/097-canvas-selection-comments). The window shows a small
 * menu over text the user selects (ui/src/features/selection/SelectionMenu.tsx), but a page here is a native view that
 * draws over everything in the window, so that menu cannot show over it. The shell puts this script into each page the
 * browser shows instead, and it draws the same menu in the page: Comment and Copy, over the words.
 *
 * It runs in WebKit's client world (WKContentWorld.defaultClientWorld), in the main frame only. The page's scripts
 * share the DOM with it, but not its globals: they cannot see it, call it or change what it calls, and they cannot
 * reach the one handler it speaks to, webkit.messageHandlers.hobkinSelection, which the shell gives this world alone.
 * It says two things, each as JSON:
 *
 *   {type: 'menu', shown}    the menu showed or went: while it shows, an Escape in the page is the menu's
 *   {type: 'comment', text}  the user pressed Comment on these words, which the shell sends to the window
 *
 * Copy stays in the page: it copies the selection, as the page's own Copy does. Only the user's own presses and keys
 * count, and only a trusted click acts. The menu is built node by node and styled through the CSSOM and a constructed
 * stylesheet, never with markup, a style attribute or a style element, so a page's Content Security Policy and Trusted
 * Types leave it alone. Its parts are in a closed shadow root.
 *
 * With a global __hbSelectionTest object and no document, the script puts its pure rules on that object and starts
 * nothing: that is how ui/test/canvas-page-selection.test.ts evaluates this very file. A page always has a document,
 * so no page can stop the menu that way.
 */
(() => {
  'use strict'

  /** Space between the selection and the menu, and the margin it keeps from the page's edges, as in the window. */
  const GAP = 8
  const EDGE = 96
  /** How long Copy says it copied before the menu goes. */
  const COPIED_MS = 700
  /** The most of the words a comment takes. The shell cuts them too. */
  const MOST = 20000
  /** Where the menu never opens: words being typed. */
  const TYPING = 'input, textarea, select, [contenteditable=""], [contenteditable="true"]'

  /** Where the menu sits: over the selection, or under it when the selection is at the top of the page. */
  function placeOf(box, width) {
    const below = box.top < GAP + 48
    const middle = (box.left + box.right) / 2
    const left = Math.min(Math.max(middle, EDGE), width - EDGE)
    return { left, top: below ? box.bottom + GAP : box.top - GAP, below }
  }

  /** The words a comment takes: well formed, and at most MOST long, never cutting a character in two. */
  function cut(text) {
    const whole = typeof text.toWellFormed === 'function' ? text.toWellFormed() : text
    if (whole.length <= MOST) return whole
    const last = whole.charCodeAt(MOST - 1)
    return whole.slice(0, last >= 0xd800 && last <= 0xdbff ? MOST - 1 : MOST)
  }

  /** What is selected that the menu can act on, or null: nothing, only space, words being typed, or the menu's own. */
  function selectedSlice(selection, active, host) {
    if (!selection || selection.isCollapsed || !selection.rangeCount) return null
    if (active && active.nodeType === 1 && active.matches(TYPING)) return null
    const text = String(selection.toString())
    if (!text.trim()) return null
    const range = selection.getRangeAt(0)
    const within = range.commonAncestorContainer
    const element = within && within.nodeType === 1 ? within : within && within.parentElement
    if (!element || element.closest(TYPING) || (host && (element === host || host.contains(element)))) return null
    const rect = range.getBoundingClientRect()
    if (!rect.width && !rect.height) return null
    return { text, box: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right } }
  }

  const hook =
    typeof document === 'undefined' && typeof __hbSelectionTest === 'object' && __hbSelectionTest !== null
      ? __hbSelectionTest
      : null
  if (hook) {
    Object.assign(hook, { placeOf, cut, selectedSlice, MOST })
    return
  }
  if (typeof document === 'undefined' || typeof window === 'undefined') return

  // Once a document: the shell runs this script for the page already there and again for each new one.
  const KEY = Symbol.for('hobkin.selection.v1')
  if (window[KEY]) return
  try {
    Object.defineProperty(window, KEY, { value: true })
  } catch {
    return
  }

  const XHTML = 'http://www.w3.org/1999/xhtml'
  const SVG = 'http://www.w3.org/2000/svg'
  /** lucide's text-quote, copy and check, as the window's menu draws them. */
  const ICONS = {
    comment: [
      ['path', { d: 'M17 5H3' }],
      ['path', { d: 'M21 12H8' }],
      ['path', { d: 'M21 19H8' }],
      ['path', { d: 'M3 12v7' }],
    ],
    copy: [
      ['rect', { width: '14', height: '14', x: '8', y: '8', rx: '2', ry: '2' }],
      ['path', { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' }],
    ],
    copied: [['path', { d: 'M20 6 9 17l-5-5' }]],
  }
  /** What every icon has, as lucide draws it. */
  const STROKE = {
    width: '14',
    height: '14',
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': '2',
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
  }
  /** The host's own look, important and inline, so no rule of the page's reaches it. Only the pill takes a pointer. */
  const HOST = [
    'all: initial',
    'display: block',
    'position: fixed',
    'z-index: 2147483647',
    'left: 0',
    'top: 0',
    'width: max-content',
    'margin: 0',
    'pointer-events: none',
    'direction: ltr',
    'unicode-bidi: isolate',
  ]
    .map((rule) => `${rule} !important`)
    .join('; ')
  /** The pill and its buttons, as the window's menu looks, in the app's light and dark colors. */
  const STYLE = `
.bar {
  --surface: #f8f4e8;
  --surface-2: #e7dec4;
  --text: #16181f;
  --muted: #5a5648;
  --border: #dcd2b6;
  --shadow: 0 1px 2px rgb(22 24 31 / 0.06), 0 8px 24px rgb(22 24 31 / 0.08);
  display: flex;
  align-items: center;
  gap: 2px;
  box-sizing: border-box;
  margin: 0;
  padding: 4px;
  border: 1px solid var(--border);
  border-radius: 9999px;
  background: var(--surface);
  color: var(--text);
  box-shadow: var(--shadow);
  font: 500 12.5px/16px -apple-system, system-ui, sans-serif;
  white-space: nowrap;
  cursor: default;
  pointer-events: auto;
  -webkit-user-select: none;
  user-select: none;
  transform-origin: 50% 100%;
  animation: hobkin-selection-in 140ms ease-out;
}
.bar[data-below] {
  transform-origin: 50% 0;
}
@media (prefers-color-scheme: dark) {
  .bar {
    --surface: #17191f;
    --surface-2: #20232b;
    --text: #f0ead6;
    --muted: #a8a291;
    --border: #2c303a;
    --shadow: 0 1px 2px rgb(0 0 0 / 0.4), 0 12px 32px rgb(0 0 0 / 0.45);
  }
}
button {
  all: unset;
  display: flex;
  align-items: center;
  gap: 6px;
  box-sizing: border-box;
  height: 28px;
  padding: 0 10px;
  border-radius: 9999px;
  color: inherit;
  font: inherit;
  cursor: default;
  transition: transform 140ms ease-out, background-color 140ms ease-out;
}
button:hover {
  background: var(--surface-2);
}
button:active {
  transform: scale(0.97);
}
button:focus-visible {
  outline: 2px solid var(--muted);
  outline-offset: 1px;
}
svg {
  flex-shrink: 0;
  width: 14px;
  height: 14px;
  color: var(--muted);
}
@keyframes hobkin-selection-in {
  from {
    opacity: 0;
    transform: scale(0.96);
  }
}
@media (prefers-reduced-motion: reduce) {
  .bar {
    animation: none;
  }
  button {
    transition: none;
  }
}
`

  /** The menu's nodes, made the first time it shows, or false where this page cannot have them. */
  let parts = null
  /** What the menu shows now: the words it acts on, as they were when it showed, and where they are. */
  let current = null
  /** Whether the shell was last told that the menu shows. */
  let told = false
  let timer = 0
  let frame = 0
  let copiedTimer = 0

  function tell(message) {
    try {
      window.webkit.messageHandlers.hobkinSelection.postMessage(JSON.stringify(message))
    } catch {}
  }

  function say(shown) {
    if (told === shown) return
    told = shown
    tell({ type: 'menu', shown })
  }

  function icon(name) {
    const svg = document.createElementNS(SVG, 'svg')
    for (const [key, value] of Object.entries(STROKE)) svg.setAttribute(key, value)
    for (const [tag, shape] of ICONS[name]) {
      const part = document.createElementNS(SVG, tag)
      for (const [key, value] of Object.entries(shape)) part.setAttribute(key, value)
      svg.append(part)
    }
    return svg
  }

  function button(name, label) {
    const node = document.createElementNS(XHTML, 'button')
    node.type = 'button'
    const shape = icon(name)
    const text = document.createElementNS(XHTML, 'span')
    text.textContent = label
    node.append(shape, text)
    return { node, shape, text, copied: false }
  }

  function build() {
    const host = document.createElementNS(XHTML, 'hobkin-selection-menu')
    host.style.cssText = HOST
    const root = host.attachShadow({ mode: 'closed' })
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(STYLE)
    root.adoptedStyleSheets = [sheet]
    const bar = document.createElementNS(XHTML, 'div')
    bar.className = 'bar'
    bar.setAttribute('role', 'toolbar')
    bar.setAttribute('aria-label', 'Selected text')
    const comment = button('comment', 'Comment')
    comment.node.title = 'Quote it in your next message'
    const copy = button('copy', 'Copy')
    copy.node.setAttribute('aria-live', 'polite')
    bar.append(comment.node, copy.node)
    root.append(bar)
    // Pressing the menu keeps the selection and the page's focus: the words stay chosen until an action uses them.
    const keep = (event) => {
      event.preventDefault()
      event.stopPropagation()
    }
    bar.addEventListener('pointerdown', keep)
    bar.addEventListener('mousedown', keep)
    comment.node.addEventListener('click', onComment)
    copy.node.addEventListener('click', onCopy)
    return { host, bar, copy }
  }

  function copiedLook(on) {
    const copy = parts && parts.copy
    if (!copy || copy.copied === on) return
    const shape = icon(on ? 'copied' : 'copy')
    copy.shape.replaceWith(shape)
    copy.shape = shape
    copy.text.textContent = on ? 'Copied' : 'Copy'
    copy.copied = on
  }

  function place(box) {
    const at = placeOf(box, window.innerWidth)
    const style = parts.host.style
    style.setProperty('left', `${at.left}px`, 'important')
    style.setProperty('top', `${at.top}px`, 'important')
    style.setProperty('transform', `translate(-50%, ${at.below ? '0%' : '-100%'})`, 'important')
    parts.bar.toggleAttribute('data-below', at.below)
  }

  function show(slice) {
    if (!slice) return hide()
    if (parts === null) {
      try {
        parts = build()
      } catch {
        parts = false
      }
    }
    const root = document.documentElement
    if (!parts || !root) return hide()
    clearTimeout(copiedTimer)
    copiedLook(false)
    current = { text: cut(slice.text), box: slice.box }
    place(slice.box)
    if (parts.host.parentNode !== root) root.append(parts.host)
    say(true)
  }

  function hide() {
    clearTimeout(copiedTimer)
    cancelAnimationFrame(frame)
    current = null
    if (parts && parts.host.parentNode) parts.host.remove()
    say(false)
  }

  function selected() {
    try {
      return selectedSlice(document.getSelection(), document.activeElement, parts && parts.host)
    } catch {
      return null
    }
  }

  function onComment(event) {
    event.stopPropagation()
    if (!event.isTrusted || !current) return
    tell({ type: 'comment', text: current.text })
    try {
      document.getSelection().removeAllRanges()
    } catch {}
    hide()
  }

  function onCopy(event) {
    event.stopPropagation()
    if (!event.isTrusted || !current) return
    let copied = false
    try {
      copied = document.execCommand('copy')
    } catch {}
    if (!copied) return hide()
    copiedLook(true)
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(hide, COPIED_MS)
  }

  /**
   * Only what the user and WebKit do counts: a page's made-up events neither show the menu nor hide it. The other ways
   * it goes (the selection ending, scrolling away, the page hidden) look at the page as it is.
   */
  const trusted = (handle) => (event) => {
    if (event.isTrusted) handle(event)
  }
  const pressesMenu = (event) => Boolean(parts) && event.target === parts.host

  // Read once the pointer or the keys that select let go, after the browser settled the selection.
  const read = () => {
    clearTimeout(timer)
    timer = setTimeout(() => show(selected()), 10)
  }
  // The page's own scripts can stop an event on its way down or up, so the menu listens at the window, first.
  window.addEventListener(
    'pointerdown',
    trusted((event) => {
      if (!pressesMenu(event)) hide()
    }),
    true,
  )
  // A press on the menu itself is an action on the words it shows, not a new selection.
  window.addEventListener(
    'pointerup',
    trusted((event) => {
      if (!pressesMenu(event)) read()
    }),
    true,
  )
  window.addEventListener(
    'keyup',
    trusted((event) => {
      const key = typeof event.key === 'string' ? event.key : ''
      if (event.shiftKey || key === 'Shift' || ((event.metaKey || event.ctrlKey) && key.toLowerCase() === 'a')) read()
    }),
    true,
  )
  // Escape hides the menu: the shell left that one to the page. Without a menu it says so again, so that word from a
  // page already gone can never keep Escape from the window.
  window.addEventListener(
    'keydown',
    trusted((event) => {
      if (event.key !== 'Escape') return
      if (current) hide()
      else tell({ type: 'menu', shown: false })
    }),
    true,
  )
  // A selection that ends goes with its menu.
  document.addEventListener('selectionchange', () => {
    if (!current) return
    const selection = document.getSelection()
    if (!selection || selection.isCollapsed) hide()
  })
  // The menu follows its words as the page scrolls, and goes when they leave the page's view.
  const follow = () => {
    if (!current) return
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => {
      if (!current) return
      const next = selected()
      if (next && next.box.bottom > 0 && next.box.top < window.innerHeight) {
        current.box = next.box
        place(next.box)
      } else {
        hide()
      }
    })
  }
  window.addEventListener('scroll', follow, true)
  window.addEventListener('resize', follow)
  // The page losing the keyboard, being hidden or left takes the menu with it.
  window.addEventListener('blur', trusted(() => hide()))
  window.addEventListener('pagehide', trusted(() => hide()))
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') hide()
  })
})()
