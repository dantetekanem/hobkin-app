// Evaluated in a private WKContentWorld. Arguments are serialized data, never executable source.
(action, expectedURL) => {
  // Only the fixed routine click program can return this receipt, before any
  // scrolling, focus or input. Retire all numbers without resetting the counter.
  function declineRoutineClick(previous) {
    if (previous) {
      previous.byId.clear()
      previous.byElement = new WeakMap()
      delete previous.enabledAtRead
      delete previous.readURL
      delete previous.readId
    }
    return 'routine:stale-click'
  }

  // Native code binds readId to an issued number on this lease and origin.
  // A full load replaces the private world even when the URL stays the same.
  const routineClick = action.routine && action.do === '__bg_pointer' && action.kind === 'click'
  if (routineClick) {
    const previous = globalThis.__hobkinCanvasRefs
    const replaced = action.readId && previous?.readId !== action.readId
    const moved = previous?.readURL && previous.byId.has(action.on) &&
      (location.href !== expectedURL || previous.readURL !== location.href) &&
      new URL(previous.readURL).origin === location.origin
    if ((replaced || moved) && location.protocol === 'https:' && new URL(expectedURL).origin === location.origin) {
      return declineRoutineClick(previous)
    }
  }
  if (location.href !== expectedURL) throw Error('The canvas page changed. Read it again.')

  const INTERACTIVE_QUERY = [
    'a[href]', 'button', 'input:not([type=hidden])', 'select', 'textarea', 'summary', 'label',
    '[contenteditable=""]', '[contenteditable=true]', '[draggable=true]',
    '[tabindex]:not([tabindex="-1"])',
    '[role=button]', '[role=link]', '[role=textbox]', '[role=searchbox]', '[role=combobox]',
    '[role=listbox]', '[role=option]', '[role=checkbox]', '[role=radio]', '[role=switch]',
    '[role=tab]', '[role=menuitem]', '[role=menuitemcheckbox]', '[role=menuitemradio]',
    '[role=slider]', '[role=spinbutton]', '[role=treeitem]', '[role=gridcell]',
    '[onclick]',
  ].join(',')

  const CONTEXT_QUERY = [
    INTERACTIVE_QUERY,
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'iframe', 'canvas', 'dialog[open]',
    '[role=heading]', '[role=dialog]', '[role=alertdialog]', '[role=alert]', '[role=status]',
  ].join(',')

  const DIALOG_QUERY = 'dialog[open],[role=dialog],[role=alertdialog]'
  const POINTER_TAGS = new Set(['div', 'span', 'figure', 'picture', 'li', 'img', 'svg'])
  const READ_QUERY = `${CONTEXT_QUERY},${[...POINTER_TAGS].join(',')}`
  const LANDMARK_TAGS = new Set(['main', 'nav', 'header', 'footer', 'aside', 'dialog', 'form', 'section', 'article', 'table'])
  const LANDMARK_ROLES = new Set(['main', 'navigation', 'banner', 'contentinfo', 'complementary', 'dialog', 'alertdialog', 'region', 'form', 'search', 'alert', 'status', 'tablist', 'tabpanel', 'menu', 'menubar', 'table'])
  const INTERACTIVE_ROLES = new Set(['button', 'link', 'textbox', 'searchbox', 'combobox', 'listbox', 'option', 'checkbox', 'radio', 'switch', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'slider', 'spinbutton', 'treeitem', 'gridcell'])
  const FIELD_ROLES = new Set(['textbox', 'searchbox', 'password', 'combobox', 'spinbutton', 'slider', 'email', 'text', 'search', 'tel', 'url', 'number', 'date', 'time', 'textarea'])
  const OVERLAY_ID = '__hobkin_canvas_annotate_overlay__'
  const VISUAL_ID = '__hobkin_canvas_visual_v1__'

  const clean = (value, max = 200) => String(value ?? '').trim().replace(/\s+/g, ' ').slice(0, max)
  const plain = value => clean(value, 400).toLowerCase()
  const vw = () => (typeof innerWidth === 'number' && innerWidth > 0 ? innerWidth : 1000)
  const vh = () => (typeof innerHeight === 'number' && innerHeight > 0 ? innerHeight : 800)

  const getAttr = (el, attr) => (typeof el?.getAttribute === 'function' ? el.getAttribute(attr) : null)
  const matches = (el, selector) => {
    if (!el || typeof el.matches !== 'function') return false
    try { return el.matches(selector) } catch { return false }
  }
  const styleOf = el => {
    if (!el || typeof getComputedStyle !== 'function') return null
    try { return getComputedStyle(el) } catch { return null }
  }
  const hostOrParent = el => {
    if (!el) return null
    if (el.parentElement) return el.parentElement
    const root = typeof el.getRootNode === 'function' ? el.getRootNode() : null
    return root && root !== el && root.host ? root.host : null
  }
  const isAriaHidden = el => {
    for (let cur = el; cur; cur = hostOrParent(cur)) {
      if (getAttr(cur, 'aria-hidden') === 'true') return true
    }
    return false
  }
  const subtreeHidden = el => {
    if (!el || el.nodeType !== 1) return false
    if (el.id === OVERLAY_ID || el.id === VISUAL_ID) return true
    if (getAttr(el, 'aria-hidden') === 'true') return true
    const style = styleOf(el)
    if (style && (style.display === 'none' || parseFloat(style.opacity) <= 0.01 || style.contentVisibility === 'hidden')) return true
    return false
  }

  const visible = el => {
    if (!el || typeof el.getClientRects !== 'function') return false
    if (el.id === OVERLAY_ID || el.id === VISUAL_ID) return false
    if (typeof el.closest === 'function' && (el.closest(`#${OVERLAY_ID}`) || el.closest(`#${VISUAL_ID}`))) return false
    if (!el.getClientRects().length) return false
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false
    const style = styleOf(el)
    if (style && (style.visibility === 'hidden' || style.visibility === 'collapse' || parseFloat(style.opacity) <= 0.01)) return false
    return true
  }

  const isDialogElement = el => {
    if (!el) return false
    const role = getAttr(el, 'role')
    if (role === 'dialog' || role === 'alertdialog') return true
    return el.localName === 'dialog' && (Boolean(el.open) || Boolean(el.hasAttribute?.('open')))
  }
  const isModalDialog = el => {
    if (!isDialogElement(el)) return false
    if (getAttr(el, 'aria-modal') === 'true') return true
    return el.localName === 'dialog' && matches(el, ':modal')
  }

  const checkLink = el => {
    if (!matches(el, 'a[href]') || ['https:', 'http:'].includes(el.protocol)) return
    // A page can export a file from memory. Allow the download, not navigation to that URL.
    if (!action.routine && el.hasAttribute('download') &&
        (el.protocol === 'data:' || (el.protocol === 'blob:' && el.origin === location.origin))) return
    throw Error('Not a web link.')
  }

  const choiceControl = el => {
    const input = el.localName === 'label' ? el.control : null
    return input?.localName === 'input' && ['checkbox', 'radio'].includes(input.type) ? input : null
  }

  const hasArea = el => {
    const box = el.getBoundingClientRect()
    return box.width > 0 && box.height > 0
  }
  const choiceLabel = el => choiceControl(el) && visible(el) && hasArea(el) && styleOf(el)?.pointerEvents !== 'none'
  const inert = el => {
    if (el.closest?.('[inert]')) return true
    for (let cur = hostOrParent(el); cur; cur = hostOrParent(cur)) {
      if (typeof cur.hasAttribute === 'function' ? cur.hasAttribute('inert') : getAttr(cur, 'inert') !== null) return true
    }
    return false
  }
  const disabled = el => matches(el, ':disabled,[aria-disabled=true]') || inert(el)
  const controlDisabled = el => disabled(el) || Boolean(choiceControl(el) && disabled(el.control))

  // In WebKit, a Shadow DOM button/heading wrapping `<slot>` reports empty innerText and textContent.
  const slottedText = el => {
    if (!el || typeof el.querySelectorAll !== 'function') return ''
    const parts = []
    for (const slot of el.querySelectorAll('slot')) {
      if (typeof slot.assignedNodes !== 'function') continue
      for (const node of slot.assignedNodes({ flatten: true })) {
        if (node.nodeType === 1) {
          if (subtreeHidden(node)) continue
          const text = node.innerText || node.textContent || ''
          if (text.trim()) parts.push(text.trim())
        } else if (node.nodeType === 3 && node.nodeValue?.trim()) {
          parts.push(node.nodeValue.trim())
        }
      }
    }
    return parts.join(' ')
  }

  const labelledBy = el => {
    const ids = (getAttr(el, 'aria-labelledby') || '').trim()
    if (!ids) return ''
    const root = typeof el.getRootNode === 'function' ? el.getRootNode() : document
    const doc = el.ownerDocument || document
    return ids.split(/\s+/).map(id => {
      const target = (typeof root?.getElementById === 'function' ? root.getElementById(id) : null)
        || (typeof doc?.getElementById === 'function' ? doc.getElementById(id) : null)
      return target?.innerText || target?.textContent || slottedText(target) || ''
    }).join(' ').trim()
  }

  const nameOf = el => {
    const labelText = el.labels ? [...el.labels].map(label => label.innerText || label.textContent || '').join(' ') : ''
    const isButtonInput = matches(el, 'input:is([type=button],[type=submit],[type=reset])')
    return clean(
      labelledBy(el)
      || getAttr(el, 'aria-label')
      || labelText
      || getAttr(el, 'alt')
      || el.placeholder
      || (isButtonInput ? el.value : '')
      || el.innerText
      || el.textContent
      || slottedText(el)
      || el.title
    )
  }

  const roleOf = el => {
    const explicit = getAttr(el, 'role')
    if (explicit) return explicit
    const tag = el.localName || ''
    if (tag === 'a' && el.href) return 'link'
    if (tag === 'button' || tag === 'summary') return 'button'
    if (tag === 'textarea') return 'textbox'
    if (tag === 'select') return 'combobox'
    if (tag === 'label' && choiceControl(el)) return el.control.type
    if (tag === 'iframe') return 'iframe'
    if (tag === 'img') return 'img'
    if (/^h[1-6]$/.test(tag)) return `heading[level=${tag[1]}]`
    if (tag === 'input') {
      const type = (el.type || 'text').toLowerCase()
      if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image') return 'button'
      if (type === 'search') return 'searchbox'
      if (type === 'range') return 'slider'
      if (type === 'number') return 'spinbutton'
      if (type === 'checkbox' || type === 'radio' || type === 'file' || type === 'password' || type === 'text' || type === 'email') return type
      return type || 'textbox'
    }
    return tag || 'element'
  }

  const isNativeOrRoleInteractive = el => {
    const tag = el.localName || ''
    if (tag === 'a' || tag === 'button' || tag === 'input' || tag === 'select' || tag === 'textarea' || tag === 'summary' || tag === 'label') return true
    if (el.isContentEditable) return true
    const role = getAttr(el, 'role')
    if (role && INTERACTIVE_ROLES.has(role)) return true
    if (getAttr(el, 'draggable') === 'true') return true
    if (typeof el.hasAttribute === 'function' && el.hasAttribute('onclick')) return true
    return false
  }

  const isInteractive = el => {
    if (isNativeOrRoleInteractive(el)) return true
    const tag = el.localName || ''
    const role = getAttr(el, 'role')
    // Focusable landmarks (e.g., dialog/region with tabindex="0" for focus trapping or scrolling) are containers, not buttons.
    if (LANDMARK_TAGS.has(tag) || (role && LANDMARK_ROLES.has(role))) return false
    const tab = getAttr(el, 'tabindex')
    if (tab !== null && tab !== '-1') return true
    return false
  }

  // A pointer cursor can signal a custom control without HTML/ARIA semantics. Surface
  // the boundary where it starts, rather than every child inheriting that cursor.
  const pointerControl = el => {
    if (!POINTER_TAGS.has(el.localName) || !visible(el) || !hasArea(el) || el.closest?.('[inert],[aria-hidden=true]')) return false
    const style = styleOf(el)
    if (style?.cursor !== 'pointer' || style.pointerEvents === 'none') return false
    return styleOf(el.parentElement)?.cursor !== 'pointer'
  }
  const isRefControl = el => isInteractive(el) || pointerControl(el)

  const isClickableElement = el => {
    if (isInteractive(el)) return true
    if (typeof el.closest === 'function' && el.closest(INTERACTIVE_QUERY)) return true
    if (typeof getComputedStyle === 'function') {
      try {
        if (getComputedStyle(el)?.cursor === 'pointer') return true
      } catch { /* ignore detached/mock nodes */ }
    }
    return false
  }

  const activeInDoc = doc => {
    let active = doc?.activeElement || null
    while (active) {
      let nested = null
      try {
        nested = active.shadowRoot?.activeElement
          || (active.localName === 'iframe' ? active.contentDocument?.activeElement : null)
      } catch {
        break
      }
      if (!nested) break
      active = nested
    }
    return active
  }

  const describe = (el, refId) => {
    const inferred = refId && !isInteractive(el)
    const role = inferred ? 'clickable' : roleOf(el)
    const image = () => Array.from(el.querySelectorAll?.('img') || []).find(visible)
    const label = nameOf(el) || (inferred || role === 'button' ? clean(image()?.alt) : '')
    const parts = [refId ? `${refId} ${role}` : role]
    if (label) parts.push(JSON.stringify(label))

    const tag = el.localName || ''
    const type = (el.type || '').toLowerCase()
    if (tag === 'input' && type === 'file') {
      parts.push(`(${el.files?.length ?? 0} selected)`)
    } else if (tag === 'input' && type === 'password') {
      if (el.value) parts.push('= "•••"')
    } else if (tag === 'textarea' || (tag === 'input' && !['checkbox', 'radio', 'button', 'submit', 'reset', 'image', 'file'].includes(type))) {
      const val = clean(el.value, 160)
      if (val) parts.push(`= ${JSON.stringify(val)}`)
    } else if (tag === 'select' && el.options) {
      const opt = el.options[el.selectedIndex]
      const val = clean(opt?.label || opt?.text || opt?.value, 120)
      if (val) parts.push(`= ${JSON.stringify(val)}`)
    } else if (el.isContentEditable) {
      const val = clean(el.innerText, 120)
      if (val && val !== label) parts.push(`= ${JSON.stringify(val)}`)
    }

    const states = []
    const stateControl = choiceControl(el) || el
    const ariaChecked = getAttr(stateControl, 'aria-checked')
    if (type === 'checkbox' || type === 'radio' || role === 'checkbox' || role === 'radio' || role === 'switch') {
      const checked = ariaChecked !== null ? ariaChecked === 'true' : Boolean(stateControl.checked)
      states.push(checked ? 'checked' : 'not checked')
    }
    const box = el.getBoundingClientRect?.()
    const off = refs.offsets.get(el) || { x: 0, y: 0 }
    if (controlDisabled(el)) states.push('disabled')
    else if (refId && action.do === 'read' && refs.enabledAtRead) {
      // A banner can be visible behind an unrelated backdrop. Keep its context,
      // but do not issue a number for a point that cannot reach the control.
      const rect = box && viewportRect(box, off, vw(), vh())
      const hit = rect?.inView ? hitsControl(el, off, rect, true) : undefined
      if (hit === false || hit === null) {
        states.push(hit === false ? 'covered' : 'hit unknown')
        refs.byId.delete(refId)
        refs.byElement.delete(el)
        parts[0] = role
        refId = null
      } else if (stateControl === el) {
        // Offscreen controls still support scrolling, not a no-scroll receipt.
        refs.enabledAtRead.set(el, hit === true ? 'exposed' : 'enabled')
      }
    }
    if (el.readOnly || getAttr(el, 'aria-readonly') === 'true') states.push('readonly')
    if (el.required || getAttr(el, 'aria-required') === 'true') states.push('required')
    if (getAttr(el, 'aria-invalid') === 'true') states.push('invalid')
    if (getAttr(el, 'aria-selected') === 'true') states.push('selected')
    const expanded = getAttr(el, 'aria-expanded')
    if (expanded === 'true') states.push('expanded')
    else if (expanded === 'false') states.push('collapsed')
    if (getAttr(el, 'aria-pressed') === 'true') states.push('pressed')
    if (activeInDoc(el.ownerDocument || document) === el) states.push('focused')
    if (states.length) parts.push(`[${states.join(', ')}]`)

    if (tag === 'a' && typeof el.href === 'string' && /^https?:\/\//i.test(el.href)) {
      parts.push(`href=${JSON.stringify(clean(el.href, 200))}`)
    }
    if (box && box.width > 0 && box.height > 0) {
      const cx = Math.round(box.left + off.x + box.width / 2)
      const cy = Math.round(box.top + off.y + box.height / 2)
      if (cx >= 0 && cy >= 0 && cx <= vw() && cy <= vh()) {
        if (tag === 'canvas') parts.push(`@(${cx},${cy}) ${Math.round(box.width)}x${Math.round(box.height)}`)
        else if (refId) parts.push(`@(${cx},${cy})`)
      }
    }
    return parts.join(' ')
  }

  const refs = globalThis.__hobkinCanvasRefs ??= {
    next: 1,
    byElement: new WeakMap(),
    byId: new Map(),
    offsets: new WeakMap(),
  }
  if (!refs.offsets) refs.offsets = new WeakMap()

  function ref(el, offset = { x: 0, y: 0 }) {
    if (!refs.byElement.has(el)) refs.byElement.set(el, `e${refs.next++}`)
    const id = refs.byElement.get(el)
    refs.byId.set(id, el)
    refs.offsets.set(el, offset)
    return id
  }

  /** Collects visible elements matching `selector` across shadow roots, slots, and same-origin iframes. */
  function collect(root, selector, offset = { x: 0, y: 0 }, depth = 0, seen = new Set(), seenRoots = new Set()) {
    if (!root || typeof root.querySelectorAll !== 'function' || depth > 12 || seenRoots.has(root)) return []
    seenRoots.add(root)
    const items = []
    const maybeAdd = el => {
      if (!visible(el) || isAriaHidden(el) || seen.has(el)) return
      if (isDialogElement(el) && typeof el.getBoundingClientRect === 'function' && !hasArea(el)) return
      if (selector === READ_QUERY && POINTER_TAGS.has(el.localName) && !matches(el, CONTEXT_QUERY) && !isRefControl(el)) return
      seen.add(el)
      items.push({ el, offset })
    }
    if (root.shadowRoot && !subtreeHidden(root)) {
      items.push(...collect(root.shadowRoot, selector, offset, depth + 1, seen, seenRoots))
    }
    for (const el of root.querySelectorAll(selector)) {
      maybeAdd(el)
    }
    for (const node of root.querySelectorAll('*')) {
      if (node.id === OVERLAY_ID || node.id === VISUAL_ID) continue
      if (node.shadowRoot && !subtreeHidden(node)) {
        items.push(...collect(node.shadowRoot, selector, offset, depth + 1, seen, seenRoots))
      }
      if (node.localName === 'slot' && typeof node.assignedElements === 'function') {
        for (const assigned of node.assignedElements({ flatten: true })) {
          if (subtreeHidden(assigned)) continue
          if (matches(assigned, selector)) maybeAdd(assigned)
          items.push(...collect(assigned, selector, offset, depth + 1, seen, seenRoots))
        }
      }
      if (node.localName === 'iframe' && visible(node) && !isAriaHidden(node)) {
        try {
          const doc = node.contentDocument
          if (doc && doc.body) {
            const box = node.getBoundingClientRect()
            const childOffset = { x: offset.x + box.left, y: offset.y + box.top }
            items.push(...collect(doc, selector, childOffset, depth + 1, seen, seenRoots))
          }
        } catch {
          // Cross-origin iframe: keep the iframe element itself in context.
        }
      }
    }
    return items
  }

  /** Collects all elements matching `selector` (visible or hidden) across shadow roots and same-origin iframes. */
  function collectMatches(root, selector, offset = { x: 0, y: 0 }, depth = 0, seen = new Set(), seenRoots = new Set()) {
    if (!root || typeof root.querySelectorAll !== 'function' || depth > 12 || seenRoots.has(root)) return []
    seenRoots.add(root)
    const items = []
    for (const el of root.querySelectorAll(selector)) {
      if (el.id === OVERLAY_ID || el.id === VISUAL_ID || seen.has(el)) continue
      seen.add(el)
      items.push({ el, offset })
    }
    for (const node of root.querySelectorAll('*')) {
      if (node.id === OVERLAY_ID || node.id === VISUAL_ID) continue
      if (node.shadowRoot && !subtreeHidden(node)) {
        items.push(...collectMatches(node.shadowRoot, selector, offset, depth + 1, seen, seenRoots))
      }
      if (node.localName === 'iframe' && visible(node) && !isAriaHidden(node)) {
        try {
          const doc = node.contentDocument
          if (doc && doc.body) {
            const box = node.getBoundingClientRect()
            const childOffset = { x: offset.x + box.left, y: offset.y + box.top }
            items.push(...collectMatches(doc, selector, childOffset, depth + 1, seen, seenRoots))
          }
        } catch { /* cross-origin */ }
      }
    }
    return items
  }

  function findVisibleDialogs(root = document, offset = { x: 0, y: 0 }, includeAlerts = false) {
    // An on-screen notice may come after thousands of characters of results.
    // Surface it in the same traversal as dialogs, without making it modal.
    const query = includeAlerts ? `${DIALOG_QUERY},[role=alert]` : DIALOG_QUERY
    return collect(root, query, offset).filter(({ el, offset }) => {
      if (isDialogElement(el)) return typeof el.getBoundingClientRect !== 'function' || hasArea(el)
      return includeAlerts && getAttr(el, 'role') === 'alert' && viewportRect(el.getBoundingClientRect(), offset, vw(), vh()).inView
    })
  }

  function activeModalEntry(root = document) {
    const modals = findVisibleDialogs(root).filter(item => isModalDialog(item.el))
    return modals.length ? modals[modals.length - 1] : null
  }

  function findWithinRoot(selector) {
    let first
    try {
      first = document.querySelector(selector)
    } catch {
      throw Error(`Invalid CSS selector ${JSON.stringify(selector)}.`)
    }
    // Lightweight unit-test fixtures return custom scope objects without DOM layout methods.
    if (first && typeof first.getClientRects !== 'function') {
      return { el: first, offset: { x: 0, y: 0 } }
    }
    const isReachable = el => !subtreeHidden(el) && ((visible(el) && (typeof el.getBoundingClientRect !== 'function' || hasArea(el))) || styleOf(el)?.display === 'contents')
    if (first && isReachable(first)) {
      return { el: first, offset: { x: 0, y: 0 } }
    }
    // `first` was null (e.g. inside Shadow DOM or same-origin iframe) or hidden (e.g. closed earlier dialog).
    const all = collectMatches(document, selector)
    for (let i = all.length - 1; i >= 0; i--) {
      if (isReachable(all[i].el)) return all[i]
    }
    if (first) return { el: first, offset: { x: 0, y: 0 } }
    return all[0] || null
  }

  function collectText(root, depth = 0, seen = new Set()) {
    if (!root || depth > 12 || seen.has(root)) return ''
    if (root.nodeType === 1 && subtreeHidden(root)) return ''
    seen.add(root)
    const chunks = []
    if (root.nodeType === 11) {
      // ShadowRoot has no innerText; avoid dumping <style>/<script> text via raw textContent.
      for (const child of root.childNodes || []) {
        if (child.nodeType === 3 && child.nodeValue?.trim()) chunks.push(child.nodeValue.trim())
        else if (child.nodeType === 1 && !['script', 'style', 'noscript', 'template'].includes(child.localName)) {
          const t = collectText(child, depth + 1, seen)
          if (t) chunks.push(t)
        }
      }
      return chunks.join('\n\n')
    }
    if (root.shadowRoot) {
      const shadow = collectText(root.shadowRoot, depth + 1, seen)
      if (shadow) chunks.push(shadow)
      return chunks.join('\n\n')
    }
    const base = typeof root.innerText === 'string' ? root.innerText : (root.textContent || '')
    if (base.trim()) chunks.push(base.trim())
    if (typeof root.querySelectorAll === 'function') {
      for (const node of root.querySelectorAll('*')) {
        if (node.id === OVERLAY_ID || node.id === VISUAL_ID || subtreeHidden(node)) continue
        if (node.shadowRoot) {
          const shadow = collectText(node.shadowRoot, depth + 1, seen)
          if (shadow) chunks.push(shadow)
        }
        if (node.localName === 'slot' && typeof node.assignedNodes === 'function') {
          for (const assigned of node.assignedNodes({ flatten: true })) {
            if (assigned.nodeType === 3 && assigned.nodeValue?.trim()) {
              chunks.push(assigned.nodeValue.trim())
            } else if (assigned.nodeType === 1) {
              const t = collectText(assigned, depth + 1, seen)
              if (t) chunks.push(t)
            }
          }
        }
        if (node.localName === 'iframe' && visible(node) && !isAriaHidden(node)) {
          try {
            const doc = node.contentDocument
            if (doc?.body) {
              const framed = collectText(doc.body, depth + 1, seen)
              if (framed) chunks.push(framed)
            }
          } catch { /* cross-origin */ }
        }
      }
    }
    return chunks.join('\n\n')
  }

  function renderedPhotoSource(el, offset) {
    // Read the chosen, loaded raster image only. Never read lazy attributes, srcset,
    // app state, CSS URLs or make a request. Omit URLs carrying query data or credentials.
    const src = el.currentSrc
    if (!el.complete || !(el.naturalWidth > 0) || !src || src.length > 1024 || !visible(el)) return ''
    if (el.closest?.('[inert],[aria-hidden=true]')) return ''
    const box = el.getBoundingClientRect()
    let left = Math.max(box.left, -offset.x), right = Math.min(box.right, vw() - offset.x)
    let top = Math.max(box.top, -offset.y), bottom = Math.min(box.bottom, vh() - offset.y)
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      const style = styleOf(parent)
      if (style?.display === 'none' || parseFloat(style?.opacity) <= 0.01 || style?.contentVisibility === 'hidden') return ''
      if (!style || style.display === 'contents') continue
      const clip = parent.getBoundingClientRect()
      if (style.overflowX && style.overflowX !== 'visible') {
        left = Math.max(left, clip.left)
        right = Math.min(right, clip.right)
      }
      if (style.overflowY && style.overflowY !== 'visible') {
        top = Math.max(top, clip.top)
        bottom = Math.min(bottom, clip.bottom)
      }
    }
    if (!(right > left && bottom > top)) return ''
    try {
      const url = new URL(src)
      // Limit the readout to ordinary HTTPS media paths on DNS names, not loopback,
      // local hosts, literal IPs, non-web schemes or arbitrary application routes.
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port) return ''
      const host = url.hostname.replace(/\.$/, '')
      if (!/\.[a-z]{2,}$/i.test(host) || /\.(?:local|localhost|internal|lan|home|corp|arpa|onion|test|invalid|example)$/i.test(host)) return ''
      if (!/\.(?:avif|gif|jpe?g|png|webp)$/i.test(url.pathname)) return ''
      return url.href
    } catch { return '' }
  }

  function buildA11yTree(root, offset = { x: 0, y: 0 }, maxChars = 16000, prioritize = []) {
    const lines = []
    let chars = 0
    let truncated = false
    const pushLine = (indent, text) => {
      const line = `${'  '.repeat(Math.min(indent, 6))}${text}`
      if (chars + line.length + 1 > maxChars) {
        truncated = true
        return false
      }
      lines.push(line)
      chars += line.length + 1
      return true
    }
    const pushControl = (indent, el, offset, prefix = '') => {
      const id = isRefControl(el) ? ref(el, offset) : null
      if (pushLine(indent, `${prefix}${describe(el, id)}`)) return true
      if (id) refs.byId.delete(id)
      return false
    }

    const photoLine = (el, offset) => {
      const alt = clean(getAttr(el, 'alt') || getAttr(el, 'aria-label'), 160)
      const src = renderedPhotoSource(el, offset)
      return alt || src ? `img${alt ? ` ${JSON.stringify(alt)}` : ''}${src ? ` src=${JSON.stringify(src)}` : ''}` : ''
    }

    // Fallback for lightweight unit-test fixtures that do not implement childNodes.
    if (!root || (!root.childNodes && !root.shadowRoot)) {
      for (const item of dedupeEntries(collect(root || document, READ_QUERY, offset))) {
        if (!pushControl(0, item.el, item.offset)) break
      }
      if (truncated) lines.push('… (truncated; pass `within` CSS selector to narrow)')
      return lines.join('\n')
    }

    const seenChoices = new Set()
    const visited = new Set()
    const hasChildElements = el => {
      if (el.shadowRoot) return true
      for (const child of el.childNodes || []) {
        if (child.nodeType === 1) return true
      }
      return false
    }

    const walk = (node, indent, curOffset, depth, textVisible = true) => {
      if (truncated || !node || depth > 64) return
      if (node.nodeType === 3) {
        if (!textVisible) return
        const text = clean(node.nodeValue, 300)
        if (text) pushLine(indent, text)
        return
      }
      if (node.nodeType !== 1) return
      if (visited.has(node)) return
      if (subtreeHidden(node)) return
      const tag = node.localName || ''
      if (tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template') return
      visited.add(node)

      // `<slot>` uses `display: contents` so it has no CSS boxes of its own; walk its assigned flat-tree nodes.
      if (tag === 'slot') {
        const assigned = typeof node.assignedNodes === 'function' ? node.assignedNodes({ flatten: true }) : []
        const slotChildren = assigned.length ? assigned : (node.childNodes || [])
        for (const child of slotChildren) walk(child, indent, curOffset, depth + 1, textVisible)
        return
      }

      const style = styleOf(node)
      const isDisplayContents = style?.display === 'contents'
      const nodeVisible = visible(node)
      const childTextVisible = isDisplayContents
        ? (textVisible && style?.visibility !== 'hidden' && style?.visibility !== 'collapse')
        : nodeVisible

      const explicitRole = getAttr(node, 'role')
      const isHeading = /^h[1-6]$/.test(tag) || explicitRole === 'heading'
      const isLandmark = LANDMARK_TAGS.has(tag) || (explicitRole && LANDMARK_ROLES.has(explicitRole))

      if (nodeVisible && isRefControl(node)) {
        // A generic scrollable/focusable container with only tabindex="0" (e.g. mat-dialog-content) must not swallow child controls.
        const isTabOnlyContainer = !isNativeOrRoleInteractive(node) && !pointerControl(node) && hasChildElements(node)
        if (!isTabOnlyContainer) {
          if (tag === 'input' && [...node.labels || []].some(label => choiceLabel(label) && root.contains?.(label))) return
          const choice = choiceControl(node)
          if (choice) {
            if (!choiceLabel(node) || seenChoices.has(choice)) return
            seenChoices.add(choice)
          }
          if (!pushControl(indent, node, curOffset, '- ')) return
          const photos = tag === 'img' ? [node] : node.querySelectorAll?.('img') || []
          for (const photo of photos) {
            if (!visible(photo)) continue
            const line = photoLine(photo, curOffset)
            if (line && !pushLine(indent + 1, `- ${line}`)) break
          }
          return
        }
      }
      if (nodeVisible && isHeading) {
        const headingText = nameOf(node)
        if (headingText) pushLine(indent, `- ${roleOf(node)} ${JSON.stringify(headingText)}`)
        return
      }
      if (nodeVisible && tag === 'img') {
        const line = photoLine(node, curOffset)
        if (line) pushLine(indent, `- ${line}`)
        return
      }
      if (nodeVisible && tag === 'canvas') {
        pushLine(indent, `- ${describe(node, null)}`)
        return
      }
      if (nodeVisible && tag === 'iframe') {
        const title = clean(node.title || getAttr(node, 'aria-label') || node.src, 160)
        pushLine(indent, `- iframe ${JSON.stringify(title || 'frame')}`)
        try {
          if (node.contentDocument?.body) {
            const box = node.getBoundingClientRect()
            walk(node.contentDocument.body, indent + 1, { x: curOffset.x + box.left, y: curOffset.y + box.top }, depth + 1, true)
          }
        } catch { /* cross-origin */ }
        return
      }

      let nextIndent = indent
      if (nodeVisible && isLandmark) {
        const label = clean(labelledBy(node) || getAttr(node, 'aria-label'), 120)
        const role = explicitRole || roleOf(node)
        pushLine(indent, `- ${role}${label ? ` ${JSON.stringify(label)}` : ''}`)
        nextIndent = indent + 1
      }

      if (node.shadowRoot) {
        for (const child of node.shadowRoot.childNodes || []) walk(child, nextIndent, curOffset, depth + 1, childTextVisible)
        return
      }
      for (const child of node.childNodes || []) walk(child, nextIndent, curOffset, depth + 1, childTextVisible)
    }

    for (let i = prioritize.length - 1; i >= 0; i--) {
      walk(prioritize[i].el, 0, prioritize[i].offset, 0, true)
    }
    walk(root, 0, offset, 0, true)
    if (truncated) lines.push('… (truncated; pass `within` CSS selector to narrow)')
    return lines.join('\n')
  }

  function pageHeader() {
    const page = location.origin + location.pathname
    const title = typeof document.title === 'string' && document.title.trim() ? ` "${clean(document.title, 120)}"` : ''
    const scrollEl = document.scrollingElement || document.documentElement || document.body
    const sx = typeof window !== 'undefined' && typeof window.scrollX === 'number' ? Math.round(window.scrollX) : 0
    const sy = typeof window !== 'undefined' && typeof window.scrollY === 'number' ? Math.round(window.scrollY) : 0
    const sh = typeof scrollEl?.scrollHeight === 'number' ? Math.round(scrollEl.scrollHeight) : vh()
    return `${page}${title} [viewport ${vw()}x${vh()} scroll ${sx},${sy}/${sh}]`
  }

  function dedupeEntries(entries) {
    const labelledChoices = new Set(entries.filter(item => choiceLabel(item.el)).map(item => item.el.control))
    const seen = new Set()
    const out = []
    for (const item of entries) {
      const choice = choiceControl(item.el)
      if (labelledChoices.has(item.el) || (choice && !choiceLabel(item.el))) continue
      const el = !choice && item.el.control && visible(item.el.control) ? item.el.control : item.el
      const key = choice || el
      if (seen.has(key)) continue
      seen.add(key)
      out.push({ el, offset: item.offset })
    }
    if (out.length > 1 && out.every(item => matches(item.el, 'a[href]') && item.el.href === out[0].el.href)) {
      return out.slice(0, 1)
    }
    return out
  }

  function candidateList(pool, queryText) {
    const words = new Set(plain(queryText).split(' ').filter(Boolean))
    const scored = [...pool].sort((a, b) => {
      const sa = plain(nameOf(a.el)).split(' ').filter(w => words.has(w)).length
      const sb = plain(nameOf(b.el)).split(' ').filter(w => words.has(w)).length
      return sb - sa
    }).slice(0, 5)
    return scored.map(item => describe(item.el, ref(item.el, item.offset))).join('\n')
  }

  function resolveTarget(on, preferFields = false, enabledAtRead = null) {
    let entries = []
    if (/^@?e\d+$/.test(on.trim())) {
      const id = on.trim().replace(/^@/, '')
      const el = refs.byId.get(id)
      if (el?.isConnected && visible(el)) {
        entries = [{ el, offset: refs.offsets.get(el) || { x: 0, y: 0 } }]
      }
    } else if (on.startsWith('css:')) {
      const selector = on.slice(4).trim()
      try {
        entries = collect(document, selector)
      } catch {
        throw Error(`Invalid CSS selector ${JSON.stringify(selector)}.`)
      }
    } else {
      const wanted = plain(on)
      const modal = activeModalEntry(document)
      const modalInteractive = modal ? dedupeEntries(collect(modal.el, INTERACTIVE_QUERY, modal.offset)) : []
      const matchIn = list => {
        const pool = preferFields
          ? list.filter(item => FIELD_ROLES.has(roleOf(item.el)) || item.el.isContentEditable)
          : list
        const searchPool = pool.length ? pool : list
        const exact = searchPool.filter(item => plain(nameOf(item.el)) === wanted)
        const matched = exact.length ? exact : searchPool.filter(item => plain(nameOf(item.el)).includes(wanted))
        return { matched, searchPool }
      }
      let result = modalInteractive.length ? matchIn(modalInteractive) : { matched: [], searchPool: [] }
      if (!result.matched.length) {
        const allInteractive = dedupeEntries(collect(document, INTERACTIVE_QUERY))
        result = matchIn(allInteractive)
      }
      entries = result.matched
      const searchPool = result.searchPool
      if (entries.length !== 1) {
        const candidates = entries.length > 1
          ? entries.slice(0, 5).map(item => describe(item.el, ref(item.el, item.offset))).join('\n')
          : candidateList(searchPool, on)
        const why = entries.length > 1
          ? `Several controls (${entries.length}) match ${JSON.stringify(on)}. Use the ref of the one you mean:`
          : `No visible control matches ${JSON.stringify(on)}. Read the page again.`
        throw Error(candidates ? `${why}\n${candidates}` : why)
      }
    }

    if (entries.length !== 1) {
      throw Error(entries.length ? 'Several controls match. Read and use a ref.' : 'No visible control matches. Read the page again.')
    }
    const found = entries[0]
    if (controlDisabled(found.el)) {
      // Only a live control that changed since its bound read can decline.
      // Inert backgrounds, hidden controls and disabled labels stay errors.
      const { el } = found
      if (enabledAtRead?.has(el) && !choiceControl(el) && !inert(el) && !isAriaHidden(el) && isRefControl(el)) return null
      throw Error('That control is disabled.')
    }
    return found
  }

  function viewportRect(box, offset, w, h) {
    const left = box.left + offset.x, right = box.right + offset.x
    const top = box.top + offset.y, bottom = box.bottom + offset.y
    const visibleLeft = Math.max(0, left), visibleRight = Math.min(w, right)
    const visibleTop = Math.max(0, top), visibleBottom = Math.min(h, bottom)
    const inView = visibleRight > visibleLeft && visibleBottom > visibleTop
    return { left, right, top, bottom, x: (visibleLeft + visibleRight) / 2, y: (visibleTop + visibleBottom) / 2, inView }
  }

  function hitsControl(el, offset, pt, strict) {
    const root = typeof el.getRootNode === 'function' ? el.getRootNode() : document
    const hit = root?.elementFromPoint?.(pt.x - offset.x, pt.y - offset.y)
    if (!hit) return null
    if (!strict) return Boolean(hit === el || el.contains?.(hit) || hit.control === el || hit.contains?.(el))
    if (hit === el) return true
    if (!el.contains?.(hit)) return false
    const innerControl = hit.closest?.(INTERACTIVE_QUERY)
    return !(innerControl && innerControl !== el && el.contains?.(innerControl))
  }

  function viewportPointOf(entry, requireControlHit = false, exposedAtRead = false) {
    const { el, offset } = entry
    const w = vw(), h = vh()
    const measure = () => viewportRect(el.getBoundingClientRect(), offset, w, h)
    const strict = requireControlHit || exposedAtRead
    const isCovered = pt => {
      const hit = hitsControl(el, offset, pt, strict)
      return hit === false || (hit === null && strict)
    }

    let rect = measure()
    if (exposedAtRead && rect.inView) {
      // Only a definite change on the issued, still-live control can decline.
      // Once we scroll, any failure below stays terminal, even with identical text.
      const hit = hitsControl(el, offset, rect, true)
      if (hit === null) throw Error('The control cannot be hit.')
      if (!hit) return null
      return [rect.x / w, rect.y / h]
    }
    let centered = false
    if (!rect.inView || rect.top < 0 || rect.bottom > h || rect.left < 0 || rect.right > w) {
      if (typeof el.scrollIntoView === 'function') {
        el.scrollIntoView({ block: 'center', inline: 'center' })
        centered = true
      }
      rect = measure()
    }
    // Fixed/sticky top headers (e.g. Google's search header bar) can hide above the top edge when scrolled down.
    if (!rect.inView && rect.bottom <= 0 && typeof window !== 'undefined' && typeof window.scrollTo === 'function' && window.scrollY > 0) {
      window.scrollTo(0, 0)
      rect = measure()
    }
    if (!rect.inView) {
      throw Error('The control is outside the visible canvas. Scroll to it first.')
    }
    if (isCovered(rect) && !centered && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'center', inline: 'center' })
      rect = measure()
    }
    if (!rect.inView) {
      throw Error('The control is outside the visible canvas. Scroll to it first.')
    }
    if (isCovered(rect)) {
      throw Error('The control is covered. Nothing was clicked.')
    }
    return [rect.x / w, rect.y / h]
  }

  function normCoord(x, y) {
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) {
      throw Error('Coordinates x and y must be finite numbers.')
    }
    const w = vw(), h = vh()
    if (x < 0 || y < 0 || x > w || y > h) {
      throw Error(`Coordinates (${x}, ${y}) are outside the viewport (${w}x${h}).`)
    }
    return [x / w, y / h]
  }

  /** Framework-safe value setting for React/Vue/Angular/plain inputs and contenteditable. */
  function setFieldValue(el, text, replace) {
    if (el.readOnly) throw Error('That field is read-only.')
    if (typeof el.focus === 'function') el.focus()

    if (el.isContentEditable) {
      if (replace && typeof document.createRange === 'function' && typeof getSelection === 'function') {
        const range = document.createRange()
        range.selectNodeContents(el)
        getSelection().removeAllRanges()
        getSelection().addRange(range)
      }
      if (typeof document.execCommand === 'function' && document.execCommand(text ? 'insertText' : 'delete', false, text)) {
        return
      }
      el.textContent = replace ? text : `${el.textContent || ''}${text}`
      el.dispatchEvent(new Event('input', { bubbles: true }))
      return
    }

    if (replace && matches(el, 'input:is([type=date],[type=time],[type=month],[type=week],[type=datetime-local],[type=color],[type=range],[type=number])')) {
      if (typeof el.cloneNode === 'function') {
        const probe = el.cloneNode()
        probe.value = text
        if (probe.value !== text) throw Error('The field does not accept that value.')
      }
      el.value = text
      for (const type of ['input', 'change']) el.dispatchEvent(new Event(type, { bubbles: true }))
      return
    }

    if (replace && typeof el.select === 'function') el.select()
    const before = String(el.value ?? '')
    const expected = replace ? text : before + text
    let edited = false
    if (typeof document.execCommand === 'function') {
      try {
        edited = Boolean(document.execCommand(text ? 'insertText' : 'delete', false, text))
      } catch {
        edited = false
      }
    }
    if (!edited || String(el.value ?? '') !== expected) {
      const proto = el.localName === 'textarea'
        ? (typeof HTMLTextAreaElement !== 'undefined' ? HTMLTextAreaElement.prototype : null)
        : (typeof HTMLInputElement !== 'undefined' ? HTMLInputElement.prototype : null)
      const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : null
      if (setter) setter.call(el, expected)
      else el.value = expected
      try {
        el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: text ? 'insertText' : 'deleteContentBackward' }))
      } catch {
        el.dispatchEvent(new Event('input', { bubbles: true }))
      }
      el.dispatchEvent(new Event('change', { bubbles: true }))
    }
  }

  // ── Internal: Hobkin live pointer cursor, click ripples & top-edge glow ─────────────────────
  function ensureVisual() {
    if (typeof document.getElementById !== 'function' || typeof document.createElement !== 'function' || !document.documentElement) {
      return null
    }
    let layer = document.getElementById(VISUAL_ID)
    if (!layer) {
      layer = document.createElement('div')
      layer.id = VISUAL_ID
      layer.setAttribute('aria-hidden', 'true')
      layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;overflow:hidden;'

      // Seamless top-of-page golden aurora wash extending Hobkin's header glow into the viewport.
      const glow = document.createElement('div')
      glow.id = '__hobkin_page_glow__'
      glow.style.cssText = [
        'position:fixed',
        'inset:0 0 auto 0',
        'height:48px',
        'pointer-events:none',
        'background:radial-gradient(75% 100% at 50% -20%, rgba(255,201,64,0.26) 0%, rgba(124,148,255,0.11) 52%, transparent 100%)',
        'transition:opacity 240ms ease-out',
      ].join(';')
      layer.appendChild(glow)

      // Smooth animated Hobkin pointer cursor.
      const ptr = document.createElement('div')
      ptr.id = '__hobkin_cursor_ptr__'
      const startX = refs.cursor?.x ?? Math.round(vw() * 0.5)
      const startY = refs.cursor?.y ?? 24
      refs.cursor = { x: startX, y: startY }
      ptr.style.cssText = [
        'position:fixed',
        'left:0',
        'top:0',
        'pointer-events:none',
        `transform:translate3d(${startX}px,${startY}px,0)`,
        'will-change:transform',
        'transition:transform 180ms cubic-bezier(0.22,1,0.36,1),opacity 180ms ease-out',
        'opacity:0',
        'filter:drop-shadow(0 3px 10px rgba(0,0,0,0.42))',
      ].join(';')
      if (typeof document.createElementNS === 'function') {
        const svgNS = 'http://www.w3.org/2000/svg'
        const svg = document.createElementNS(svgNS, 'svg')
        svg.setAttribute('width', '24')
        svg.setAttribute('height', '24')
        svg.setAttribute('viewBox', '0 0 24 24')
        svg.setAttribute('fill', 'none')
        svg.style.cssText = 'display:block;transform:translate(-2px,-2px)'
        const path = document.createElementNS(svgNS, 'path')
        path.setAttribute('d', 'M4.5 2.5L20 11.2L12.6 13.4L9.8 20.6L4.5 2.5Z')
        path.setAttribute('fill', '#16181f')
        path.setAttribute('stroke', '#ffc940')
        path.setAttribute('stroke-width', '1.8')
        path.setAttribute('stroke-linejoin', 'round')
        svg.appendChild(path)
        ptr.appendChild(svg)
      }
      const badge = document.createElement('span')
      badge.textContent = 'Hobkin'
      badge.style.cssText = 'position:absolute;left:16px;top:16px;padding:1px 6px;border-radius:9999px;background:rgba(22,24,31,0.92);color:#ffc940;border:1px solid rgba(255,201,64,0.68);font:600 10px/14px -apple-system,BlinkMacSystemFont,sans-serif;letter-spacing:0.01em;white-space:nowrap;box-shadow:0 2px 8px rgba(0,0,0,0.35);'
      ptr.appendChild(badge)
      layer.appendChild(ptr)
      document.documentElement.appendChild(layer)
    }
    return layer
  }

  function moveVisualCursor(nx, ny, fast) {
    const layer = ensureVisual()
    if (!layer) return 0
    const ptr = typeof document.getElementById === 'function' ? document.getElementById('__hobkin_cursor_ptr__') : null
    const x = Math.round(Math.max(0, Math.min(vw(), nx * vw())))
    const y = Math.round(Math.max(0, Math.min(vh(), ny * vh())))
    const prev = refs.cursor || { x: Math.round(vw() * 0.5), y: 24 }
    const dist = Math.hypot(x - prev.x, y - prev.y)
    const dur = fast
      ? Math.round(Math.max(40, Math.min(140, dist * 0.22)))
      : Math.round(Math.max(100, Math.min(240, dist * 0.36)))
    refs.cursor = { x, y }
    if (ptr && ptr.style) {
      ptr.style.transition = `transform ${dur}ms cubic-bezier(0.22,1,0.36,1),opacity 160ms ease-out`
      ptr.style.opacity = '1'
      void ptr.offsetWidth
      ptr.style.transform = `translate3d(${x}px,${y}px,0)`
    }
    return dist < 6 ? 20 : dur
  }

  function clickVisualRipple(nx, ny, right) {
    const layer = ensureVisual()
    if (!layer) return
    const x = Math.round(Math.max(0, Math.min(vw(), nx * vw())))
    const y = Math.round(Math.max(0, Math.min(vh(), ny * vh())))
    const ptr = typeof document.getElementById === 'function' ? document.getElementById('__hobkin_cursor_ptr__') : null
    if (ptr && ptr.style) {
      ptr.style.opacity = '1'
      ptr.style.transform = `translate3d(${x}px,${y}px,0) scale(0.86)`
      if (typeof setTimeout === 'function') {
        setTimeout(() => {
          if (ptr.isConnected && refs.cursor) {
            ptr.style.transform = `translate3d(${refs.cursor.x}px,${refs.cursor.y}px,0) scale(1)`
          }
        }, 90)
      }
    }
    const ring = document.createElement('div')
    const color = right ? '#8b6cf6' : '#ffc940'
    ring.style.cssText = [
      'position:fixed',
      `left:${x}px`,
      `top:${y}px`,
      'width:28px',
      'height:28px',
      'margin-left:-14px',
      'margin-top:-14px',
      'border-radius:9999px',
      `border:2px solid ${color}`,
      `background:radial-gradient(circle, ${right ? 'rgba(139,108,246,0.28)' : 'rgba(255,201,64,0.34)'} 0%, transparent 72%)`,
      `box-shadow:0 0 14px ${color}`,
      'pointer-events:none',
      'transform:scale(0.35)',
      'opacity:0.95',
    ].join(';')
    layer.appendChild(ring)
    if (typeof ring.animate === 'function') {
      const anim = ring.animate(
        [
          { transform: 'scale(0.35)', opacity: 0.95 },
          { transform: 'scale(2.15)', opacity: 0 },
        ],
        { duration: 380, easing: 'cubic-bezier(0.22,1,0.36,1)', fill: 'forwards' },
      )
      anim.onfinish = () => ring.remove()
    } else if (typeof setTimeout === 'function') {
      setTimeout(() => ring.remove(), 380)
    } else {
      ring.remove()
    }
  }

  if (action.do === '__visual') {
    if (action.mode === 'clear') {
      const existing = typeof document.getElementById === 'function' ? document.getElementById(VISUAL_ID) : null
      if (existing) existing.remove()
      refs.cursor = null
      return 'ok'
    }
    if (action.mode === 'hide' || action.mode === 'show') {
      const existing = typeof document.getElementById === 'function' ? document.getElementById(VISUAL_ID) : null
      if (existing) existing.style.display = action.mode === 'hide' ? 'none' : ''
      return 'ok'
    }
    if (action.mode === 'glow') {
      ensureVisual()
      return 'ok'
    }
    if (action.mode === 'move') {
      const dur = moveVisualCursor(Number(action.nx ?? 0.5), Number(action.ny ?? 0.5), Boolean(action.fast))
      return String(dur)
    }
    if (action.mode === 'click') {
      clickVisualRipple(Number(action.nx ?? 0.5), Number(action.ny ?? 0.5), Boolean(action.right))
      return 'ok'
    }
    return 'ok'
  }

  const validateEditable = (el, replace = false) => {
    if (el.readOnly) throw Error('That field is read-only.')
    if (matches(el, ':disabled,[aria-disabled=true]') || el.closest?.('[inert]')) throw Error('That control is disabled.')
    const isDateLike = matches(el, 'input:is([type=date],[type=time],[type=month],[type=week],[type=datetime-local],[type=color],[type=range],[type=number])')
    const isTextLike = el.isContentEditable || matches(el, 'textarea,input:not([type]),input:is([type=text],[type=email],[type=password],[type=search],[type=tel],[type=url],[type=number])')
    if (!isTextLike && !(replace && isDateLike)) throw Error('Not an editable text field.')
    return isDateLike
  }

  function clearTyping() {
    refs.typingCleanup?.()
    refs.typingCleanup = null
    refs.typingEl = null
    refs.typingReady = false
  }

  function focusedTypingField() {
    const el = refs.typingEl
    if (!el?.isConnected || activeInDoc(document) !== el) {
      clearTyping()
      throw Error('The input field lost focus.')
    }
    validateEditable(el)
    return el
  }

  // ── Internal: incremental editing through the ordinary canvas click and current caret ──
  if (action.do === '__type_prepare') {
    clearTyping()
    if (refs.readURL !== location.href) throw Error('Read this canvas page before interacting with it.')
    const entry = action.on ? resolveTarget(action.on, true) : null
    const el = entry?.el || activeInDoc(document)
    if (!el || el === document.body) throw Error('No focused field to type into. Pass `on` or click a field first.')
    const isDateLike = validateEditable(el, action.replace)
    refs.typingReplace = action.replace

    if (!action.replace) {
      const point = entry ? viewportPointOf(entry) : null
      refs.typingEl = el
      return JSON.stringify({ instant: false, point })
    }

    // Explicit fill retains its replacement path, including non-text input types.
    if (isDateLike) return JSON.stringify({ instant: true })
    const offset = entry?.offset || { x: 0, y: 0 }
    if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    const box = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null
    const nx = box && box.width > 0 ? Math.max(0, Math.min(1, (box.left + offset.x + Math.min(box.width * 0.5, 120)) / vw())) : 0.5
    const ny = box && box.height > 0 ? Math.max(0, Math.min(1, (box.top + offset.y + box.height / 2) / vh())) : 0.5
    const moveMs = moveVisualCursor(nx, ny, false)
    if (typeof el.focus === 'function') el.focus()
    setFieldValue(el, '', true)
    refs.typingEl = el
    return JSON.stringify({ instant: false, nx, ny, moveMs })
  }

  if (action.do === '__type_start') {
    const el = focusedTypingField()
    const lostFocus = () => clearTyping()
    el.addEventListener?.('blur', lostFocus)
    refs.typingCleanup = () => el.removeEventListener?.('blur', lostFocus)
    refs.typingReady = true
    return 'ok'
  }

  if (action.do === '__type_finish') {
    clearTyping()
    return 'ok'
  }

  if (action.do === '__type_chunk') {
    const chunk = String(action.text ?? '')
    if (!refs.typingReplace) {
      const el = focusedTypingField()
      if (!refs.typingReady) throw Error('The input field lost focus.')
      // Only the browser's editing command may insert at the caret. Never append by
      // assignment after a canceled or failed edit, or move the selection ourselves.
      const key = [...chunk].length === 1 ? { key: chunk, bubbles: true, cancelable: true, composed: true } : null
      const accepted = !key || el.dispatchEvent(new KeyboardEvent('keydown', key))
      focusedTypingField() // A key handler can move focus or replace the field.
      if (accepted && chunk && !(el.ownerDocument || document).execCommand?.('insertText', false, chunk)) {
        throw Error('The field did not accept typed text.')
      }
      focusedTypingField()
      if (key) el.dispatchEvent(new KeyboardEvent('keyup', key))
      return 'ok'
    }
    const el = (refs.typingEl && refs.typingEl.isConnected) ? refs.typingEl : activeInDoc(document)
    if (!el || el === document.body) throw Error('The input field lost focus.')
    if (chunk.length === 1) el.dispatchEvent(new KeyboardEvent('keydown', { key: chunk, bubbles: true }))
    setFieldValue(el, chunk, false)
    if (chunk.length === 1) el.dispatchEvent(new KeyboardEvent('keyup', { key: chunk, bubbles: true }))
    return 'ok'
  }

  // ── Internal: annotated screenshot overlay ──────────────────────────────────────────────────
  if (action.do === '__annotate') {
    const existing = typeof document.getElementById === 'function' ? document.getElementById(OVERLAY_ID) : null
    if (existing) existing.remove()
    if (!action.show) return 'ok'
    refs.readURL = location.href
    refs.byId.clear()
    const modal = activeModalEntry(document)
    const rawItems = modal
      ? collect(modal.el, INTERACTIVE_QUERY, modal.offset)
      : (() => {
          const dialogs = findVisibleDialogs(document)
          if (!dialogs.length) return collect(document, INTERACTIVE_QUERY)
          const seen = new Set()
          const combined = []
          for (let i = dialogs.length - 1; i >= 0; i--) {
            combined.push(...collect(dialogs[i].el, INTERACTIVE_QUERY, dialogs[i].offset, 0, seen))
          }
          combined.push(...collect(document, INTERACTIVE_QUERY, { x: 0, y: 0 }, 0, seen))
          return combined
        })()
    const entries = dedupeEntries(rawItems).slice(0, 150)
    const legend = []
    const overlay = typeof document.createElement === 'function' ? document.createElement('div') : null
    if (overlay) {
      overlay.id = OVERLAY_ID
      overlay.setAttribute('aria-hidden', 'true')
      overlay.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;'
    }
    const w = vw(), h = vh()
    for (const item of entries) {
      const box = item.el.getBoundingClientRect()
      const left = box.left + item.offset.x
      const top = box.top + item.offset.y
      const right = box.right + item.offset.x
      const bottom = box.bottom + item.offset.y
      if (right <= 0 || bottom <= 0 || left >= w || top >= h) continue
      const id = ref(item.el, item.offset)
      legend.push(describe(item.el, id))
      if (overlay) {
        const badge = document.createElement('span')
        badge.textContent = id
        badge.style.cssText = [
          'position:fixed',
          `left:${Math.max(2, Math.min(w - 34, Math.round(left)))}px`,
          `top:${Math.max(2, Math.min(h - 18, Math.round(top)))}px`,
          'background:#111827',
          'color:#fef08a',
          'border:1px solid #facc15',
          'border-radius:4px',
          'padding:0 4px',
          'font:700 10px/15px ui-monospace,SFMono-Regular,Menlo,monospace',
          'box-shadow:0 1px 2px rgba(0,0,0,0.45)',
          'white-space:nowrap',
        ].join(';')
        overlay.appendChild(badge)
      }
    }
    if (overlay && document.documentElement) document.documentElement.appendChild(overlay)
    return [pageHeader(), ...legend].join('\n')
  }

  // ── Internal: 1Password credential injection (never returns secret values) ──────────────────
  if (action.do === '__fill_credentials') {
    const inputs = collect(document, 'input:not([type=hidden]):not([type=submit]):not([type=button]):not([type=checkbox]):not([type=radio]):not([type=file])')
      .map(item => item.el)
      .filter(el => !el.disabled && !el.readOnly)

    const attrText = el => `${getAttr(el, 'autocomplete') || ''} ${el.name || ''} ${el.id || ''} ${el.placeholder || ''} ${nameOf(el)}`.toLowerCase()
    const passwordField = inputs.find(el => (el.type || '').toLowerCase() === 'password' || /current-password|new-password/.test(getAttr(el, 'autocomplete') || ''))
    const otpSingleFields = inputs.filter(el => el.maxLength === 1 && (/otp|code|token|pin|verify|digit/i.test(attrText(el)) || (el.inputMode === 'numeric')))
    const otpField = inputs.find(el => (getAttr(el, 'autocomplete') || '').toLowerCase() === 'one-time-code' || /\b(otp|totp|2fa|mfa|passcode|verification.?code|one.?time)\b/i.test(attrText(el)))

    let usernameField = inputs.find(el => {
      if (el === passwordField || el === otpField) return false
      const type = (el.type || 'text').toLowerCase()
      if (!['text', 'email', 'tel', ''].includes(type)) return false
      return type === 'email' || /username|email|login|account|identifier|userid/i.test(attrText(el))
    })
    if (!usernameField && passwordField) {
      const idx = inputs.indexOf(passwordField)
      for (let i = idx - 1; i >= 0; i--) {
        const prev = inputs[i]
        const type = (prev.type || 'text').toLowerCase()
        if (['text', 'email', 'tel', ''].includes(type) && (!passwordField.form || prev.form === passwordField.form)) {
          usernameField = prev
          break
        }
      }
    }

    const filled = []
    let lastFilled = null
    if (action.username && usernameField) {
      setFieldValue(usernameField, action.username, true)
      filled.push('username')
      lastFilled = usernameField
    }
    if (action.password && passwordField) {
      setFieldValue(passwordField, action.password, true)
      filled.push('password')
      lastFilled = passwordField
    }
    if (action.totp) {
      if (otpField) {
        setFieldValue(otpField, action.totp, true)
        filled.push('totp')
        lastFilled = otpField
      } else if (otpSingleFields.length >= 6 && action.totp.length >= 6) {
        for (let i = 0; i < 6; i++) setFieldValue(otpSingleFields[i], action.totp[i], true)
        filled.push('totp')
        lastFilled = otpSingleFields[5]
      }
    }

    let submitted = false
    if (action.submit && filled.length > 0) {
      const form = (passwordField || usernameField || otpField)?.form
      let submitBtn = null
      if (form && typeof form.querySelectorAll === 'function') {
        const btns = [...form.querySelectorAll('button[type=submit],input[type=submit],button:not([type])')].filter(visible)
        submitBtn = btns[0] || null
      }
      if (!submitBtn) {
        submitBtn = collect(document, 'button,input[type=submit]')
          .map(item => item.el)
          .find(el => /^(sign in|log in|login|continue|next|submit|verify)$/i.test(nameOf(el)))
      }
      if (submitBtn && typeof submitBtn.click === 'function') {
        submitBtn.click()
        submitted = true
      } else if (form && typeof form.requestSubmit === 'function') {
        form.requestSubmit()
        submitted = true
      } else if (lastFilled) {
        lastFilled.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
        submitted = true
      }
    }

    return JSON.stringify({
      filled,
      submitted,
      needsOtp: Boolean((otpField || otpSingleFields.length >= 6) && !action.totp),
    })
  }

  // ── Internal: background/routine DOM dispatch (no AppKit NSEvent / OS input) ────────────────
  if (action.do === '__bg_pointer') {
    const kind = action.kind || 'click'
    const mods = new Set((action.modifiers || []).map(m => String(m).toLowerCase()))
    const modInit = {
      shiftKey: mods.has('shift'),
      ctrlKey: mods.has('ctrl') || mods.has('control'),
      altKey: mods.has('alt') || mods.has('option'),
      metaKey: mods.has('meta') || mods.has('cmd') || mods.has('command'),
    }
    let el
    let clientX
    let clientY
    if (typeof action.x === 'number' && typeof action.y === 'number') {
      normCoord(action.x, action.y)
      clientX = action.x
      clientY = action.y
      el = (typeof document.elementFromPoint === 'function' ? document.elementFromPoint(clientX, clientY) : null) || document.body || document.documentElement
    } else {
      if (refs.readURL !== location.href) throw Error('Read this canvas page before interacting with it.')
      const byRef = /^e\d+$/.test(action.on)
      const issued = routineClick && byRef && action.readId && action.readId === refs.readId
      const entry = resolveTarget(action.on, false, issued ? refs.enabledAtRead : null)
      if (entry === null) return declineRoutineClick(refs)
      el = entry.el
      if (byRef && (!isRefControl(el) || (choiceControl(el) && !choiceLabel(el)))) {
        throw Error('That control is no longer clickable. Read the page again.')
      }
      if ((kind === 'click' || kind === 'dblclick' || kind === 'rightclick') && typeof action.on === 'string' && action.on.startsWith('css:') && !isClickableElement(el)) {
        const candidates = dedupeEntries(collect(document, INTERACTIVE_QUERY))
          .slice(0, 6)
          .map(item => describe(item.el, ref(item.el, item.offset)))
          .join('\n')
        const msg = `Element ${roleOf(el)} is not interactive. Use a clickable control ref or navigate instead.`
        throw Error(candidates ? `${msg}\n${candidates}` : msg)
      }
      checkLink(el)
      const exposed = issued && refs.enabledAtRead?.get(el) === 'exposed'
      if (exposed && isAriaHidden(el)) throw Error('That control is no longer visible.')
      const pt = viewportPointOf(entry, byRef && (Boolean(choiceControl(el)) || !isInteractive(el)), exposed)
      if (pt === null) return declineRoutineClick(refs)
      clientX = pt[0] * vw()
      clientY = pt[1] * vh()
    }
    if (!el) throw Error('The control cannot be hit.')
    const buttonName = kind === 'rightclick' ? 'right' : String(action.button || 'left').toLowerCase()
    const button = buttonName === 'right' ? 2 : buttonName === 'middle' ? 1 : 0
    const buttonsMask = button === 2 ? 2 : button === 1 ? 4 : 1
    const baseInit = {
      ...modInit,
      clientX,
      clientY,
      screenX: clientX,
      screenY: clientY,
      button,
      bubbles: true,
      cancelable: true,
      composed: true,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
    }
    const fire = (type, extra = {}) => {
      const Ctor = type.startsWith('pointer') && typeof PointerEvent === 'function' ? PointerEvent : MouseEvent
      el.dispatchEvent(new Ctor(type, { ...baseInit, ...extra }))
    }
    fire('pointerover', { buttons: 0 })
    fire('mouseover', { buttons: 0 })
    fire('pointerenter', { bubbles: false, buttons: 0 })
    fire('mouseenter', { bubbles: false, buttons: 0 })
    fire('pointermove', { buttons: 0 })
    fire('mousemove', { buttons: 0 })
    if (kind === 'hover') return 'Hovered over the control.'

    const clicks = kind === 'dblclick' ? 2 : Math.max(1, Math.min(3, Number(action.clicks ?? 1)))
    for (let detail = 1; detail <= clicks; detail++) {
      fire('pointerdown', { buttons: buttonsMask, detail })
      fire('mousedown', { buttons: buttonsMask, detail })
      if (detail === 1 && typeof el.focus === 'function') {
        try { el.focus({ preventScroll: true }) } catch { el.focus() }
      }
      fire('pointerup', { buttons: 0, detail })
      fire('mouseup', { buttons: 0, detail })
      if (button === 0) {
        if (detail === 1 && clicks === 1 && !modInit.shiftKey && !modInit.ctrlKey && !modInit.altKey && !modInit.metaKey && typeof el.click === 'function') {
          el.click()
        } else {
          fire('click', { buttons: 0, detail })
        }
      } else if (button === 1) {
        fire('auxclick', { buttons: 0, detail })
      } else if (button === 2) {
        fire('contextmenu', { buttons: 0, detail })
      }
    }
    if (button === 0 && clicks >= 2) fire('dblclick', { buttons: 0, detail: 2 })
    if (button === 2) return 'Right-clicked the canvas.'
    if (button === 1) return 'Middle-clicked the canvas.'
    if (clicks === 2) return 'Double-clicked the canvas.'
    if (clicks === 3) return 'Triple-clicked the canvas.'
    return 'Clicked the canvas control.'
  }

  if (action.do === '__bg_type') {
    if (refs.readURL !== location.href) throw Error('Read this canvas page before interacting with it.')
    const entry = action.on ? resolveTarget(action.on, true) : null
    const el = entry?.el || activeInDoc(document)
    if (!el || el === document.body) throw Error('No focused field to type into. Pass `on` or click a field first.')
    validateEditable(el, false)
    if (typeof el.focus === 'function') el.focus()
    const chunk = String(action.text ?? '')
    const inserted = chunk ? Boolean((el.ownerDocument || document).execCommand?.('insertText', false, chunk)) : true
    if (!inserted && chunk) setFieldValue(el, chunk, false)
    return action.on ? 'Typed into the field.' : 'Typed into the focused field.'
  }

  if (action.do === '__bg_press') {
    if (refs.readURL !== location.href) throw Error('Read this canvas page before interacting with it.')
    const raw = String(action.key ?? '').trim()
    if (!raw) throw Error('Key description is empty.')
    const parts = raw.split('+').map(s => s.trim()).filter(Boolean)
    const mods = { shiftKey: false, ctrlKey: false, altKey: false, metaKey: false }
    const keys = []
    for (const part of parts) {
      const lower = part.toLowerCase()
      if (lower === 'shift') mods.shiftKey = true
      else if (lower === 'ctrl' || lower === 'control') mods.ctrlKey = true
      else if (lower === 'alt' || lower === 'option') mods.altKey = true
      else if (lower === 'meta' || lower === 'cmd' || lower === 'command') mods.metaKey = true
      else keys.push(part)
    }
    if (!keys.length) throw Error('Key chord needs a non-modifier key.')
    const normalizeKey = token => {
      if (token === 'Return') return 'Enter'
      if (token === 'Esc') return 'Escape'
      if (token === 'Space') return ' '
      if (token === 'Left') return 'ArrowLeft'
      if (token === 'Right') return 'ArrowRight'
      if (token === 'Up') return 'ArrowUp'
      if (token === 'Down') return 'ArrowDown'
      return token
    }
    const target = activeInDoc(document) || document.body || document.documentElement
    const count = Math.max(1, Math.min(30, Number(action.repeat ?? 1)))
    for (let i = 0; i < count; i++) {
      for (const token of keys) {
        const key = normalizeKey(token)
        const init = { ...mods, key, bubbles: true, cancelable: true, composed: true }
        const accepted = target.dispatchEvent(new KeyboardEvent('keydown', init))
        if (accepted && (key.length === 1 || key === 'Enter')) {
          target.dispatchEvent(new KeyboardEvent('keypress', init))
        }
        if (accepted && key === 'Enter' && !mods.ctrlKey && !mods.altKey && !mods.metaKey && !mods.shiftKey) {
          const form = target.form
          if (form && typeof form.requestSubmit === 'function') form.requestSubmit()
        }
        target.dispatchEvent(new KeyboardEvent('keyup', init))
      }
    }
    return count > 1 ? `Sent ${raw} ×${count} to the canvas.` : 'Sent the key to the canvas.'
  }

  if (action.do === '__bg_drag') {
    normCoord(action.x, action.y)
    normCoord(action.toX, action.toY)
    const start = { clientX: action.x, clientY: action.y }
    const end = { clientX: action.toX, clientY: action.toY }
    const at = pt => (typeof document.elementFromPoint === 'function' ? document.elementFromPoint(pt.clientX, pt.clientY) : null) || document.body || document.documentElement
    const emit = (node, suffix, pt, buttons) => {
      const init = { ...pt, bubbles: true, cancelable: true, composed: true, buttons, pointerId: 1, pointerType: 'mouse', isPrimary: true }
      if (typeof PointerEvent === 'function') node.dispatchEvent(new PointerEvent('pointer' + suffix, init))
      node.dispatchEvent(new MouseEvent('mouse' + suffix, init))
    }
    const origin = at(start)
    emit(origin, 'down', start, 1)
    for (let i = 1; i <= 8; i++) {
      const pt = { clientX: start.clientX + (end.clientX - start.clientX) * i / 8, clientY: start.clientY + (end.clientY - start.clientY) * i / 8 }
      emit(at(pt), 'move', pt, 1)
    }
    emit(at(end), 'up', end, 0)
    return 'Dragged in the canvas. Read the page to verify the result.'
  }

  // ── wait ────────────────────────────────────────────────────────────────────────────────────
  if (action.do === 'wait') {
    let found = false
    if (action.text) found = collectText(document.body || document.documentElement).includes(action.text)
    if (action.on) {
      try { found = Boolean(resolveTarget(action.on)) } catch { found = false }
    }
    if (action.url) {
      const parts = action.url.split('**')
      let rest = location.href
      found = rest.startsWith(parts[0]) && rest.endsWith(parts.at(-1))
      for (const part of parts) {
        const at = rest.indexOf(part)
        if (at < 0) { found = false; break }
        rest = rest.slice(at + part.length)
      }
    }
    return found ? 'found' : 'pending'
  }

  // ── read ────────────────────────────────────────────────────────────────────────────────────
  if (action.do === 'read') {
    const fullRoutineRead = action.routine && action.readId && action.what === 'all' && !action.within
    let root
    let rootOffset = { x: 0, y: 0 }
    let activeModal = null
    let openDialogs = []
    if (action.within) {
      const found = findWithinRoot(action.within)
      root = found?.el || null
      rootOffset = found?.offset || { x: 0, y: 0 }
    } else {
      const baseRoot = document.body || document.documentElement
      openDialogs = baseRoot ? findVisibleDialogs(baseRoot, rootOffset, fullRoutineRead) : []
      const modals = openDialogs.filter(item => isModalDialog(item.el))
      activeModal = modals.length ? modals[modals.length - 1] : null
      root = activeModal ? activeModal.el : baseRoot
      rootOffset = activeModal ? activeModal.offset : { x: 0, y: 0 }
    }
    if (!root) throw Error('No such area on this page.')
    const header = pageHeader()
    if (action.what === 'text') {
      // A text-only routine read cannot refresh the previously issued controls.
      if (!action.routine) refs.readURL = location.href
      const text = collectText(root).slice(0, 16000)
      return `${header}\n${text}`
    }
    if (action.routine && action.readId) {
      if (refs.next < action.firstRef || (refs.readURL && refs.readURL !== location.href)) {
        refs.byElement = new WeakMap()
      }
      refs.next = Math.max(refs.next, action.firstRef)
      refs.readId = action.readId
    }
    // Send only the IDs retained after truncation, separately from untrusted page text.
    const result = text => action.routine && action.readId
      ? JSON.stringify({ text, ids: [...refs.byId.keys()], next: refs.next })
      : text
    refs.readURL = location.href
    refs.byId.clear()
    // Capture the very state we render, not a second DOM sample or page text.
    refs.enabledAtRead = fullRoutineRead ? new WeakMap() : null
    if (action.what === 'all') {
      const prioritize = (!action.within && !activeModal && openDialogs.length) ? openDialogs : []
      return result(`${header}\n${buildA11yTree(root, rootOffset, 16000, prioritize)}`)
    }
    let items
    if (!action.within && !activeModal && openDialogs.length) {
      const seen = new Set()
      items = []
      for (let i = openDialogs.length - 1; i >= 0; i--) {
        const dlg = openDialogs[i]
        if (!seen.has(dlg.el)) {
          seen.add(dlg.el)
          items.push(dlg)
        }
        items.push(...collect(dlg.el, READ_QUERY, dlg.offset, 0, seen))
      }
      items.push(...collect(root, READ_QUERY, rootOffset, 0, seen))
    } else {
      items = collect(root, READ_QUERY, rootOffset)
      if ((action.within || activeModal) && visible(root) && (isRefControl(root) || isDialogElement(root)) && !items.some(i => i.el === root)) {
        items.unshift({ el: root, offset: rootOffset })
      }
    }
    const entries = dedupeEntries(items)
    const maxChars = 8000
    const more = count => `… and ${count} more; pass \`within\` to narrow`
    const lines = [clean(header, 512)]
    let chars = lines[0].length
    let count = 0
    for (const item of entries) {
      if (count >= 250) break
      const id = isRefControl(item.el) ? ref(item.el, item.offset) : null
      const line = describe(item.el, id)
      const remaining = entries.length - count - 1
      const reserved = remaining ? 1 + more(remaining).length : 0
      if (chars + 1 + line.length + reserved > maxChars) {
        if (id) refs.byId.delete(id)
        break
      }
      lines.push(line)
      chars += 1 + line.length
      count++
    }
    if (count < entries.length) lines.push(more(entries.length - count))
    return result(lines.join('\n'))
  }

  // ── scroll ──────────────────────────────────────────────────────────────────────────────────
  if (action.do === 'scroll') {
    const dx = typeof action.dx === 'number' ? action.dx : 0
    const dy = typeof action.by === 'number' ? action.by : (dx ? 0 : Math.round(vh() * 0.8))
    if (typeof action.x === 'number' && typeof action.y === 'number') {
      normCoord(action.x, action.y)
      let el = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(action.x, action.y) : null
      while (el && el !== document.body && el !== document.documentElement) {
        const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
        const canScrollY = style && /(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight
        const canScrollX = style && /(auto|scroll)/.test(style.overflowX) && el.scrollWidth > el.clientWidth
        if ((dy && canScrollY) || (dx && canScrollX)) {
          el.scrollBy(dx, dy)
          return `Scrolled container at (${action.x}, ${action.y}).`
        }
        el = el.parentElement
      }
      window.scrollBy(dx, dy)
      return 'Scrolled the canvas.'
    }
    if (!action.to) window.scrollBy(dx, dy)
    else if (action.to === 'top' || action.to === 'bottom') {
      const scrollEl = document.scrollingElement || document.documentElement || document.body
      window.scrollTo(0, action.to === 'top' ? 0 : (scrollEl?.scrollHeight ?? 10000000))
    } else {
      resolveTarget(action.to).el.scrollIntoView({ block: 'center' })
    }
    return 'Scrolled the canvas.'
  }

  // ── Internal: file upload target resolution (supports hidden <input type=file>, labels, buttons) ─
  if (action.do === '__upload_resolve') {
    const token = String(action.token || '')
    const stamp = node => {
      if (token && typeof node.setAttribute === 'function') node.setAttribute('data-hobkin-xfer', token)
    }
    const isFileInput = node => Boolean(node && node.localName === 'input' && (node.type || '').toLowerCase() === 'file')
    const describeInput = node => ({
      kind: 'input',
      multiple: Boolean(node.multiple),
      directory: Boolean(typeof node.hasAttribute === 'function' && node.hasAttribute('webkitdirectory')),
    })
    const on = typeof action.on === 'string' ? action.on.trim() : ''

    if (!on) {
      const all = collectMatches(document, 'input[type=file]').filter(item => !disabled(item.el))
      if (all.length === 1) {
        stamp(all[0].el)
        return JSON.stringify(describeInput(all[0].el))
      }
      if (all.length === 0) throw Error('No file input found on this page. Pass the upload button ref or label in `on`.')
      const hints = all.slice(0, 5).map((item, i) => `${i + 1}. ${nameOf(item.el) || item.el.name || item.el.id || 'input[type=file]'}`).join('\n')
      throw Error(`Multiple file inputs (${all.length}) found on this page. Pass \`on\` (a ref, label, or css: selector):\n${hints}`)
    }

    if (on.startsWith('css:')) {
      const selector = on.slice(4).trim()
      let found
      try {
        found = collectMatches(document, selector)
      } catch {
        throw Error(`Invalid CSS selector ${JSON.stringify(selector)}.`)
      }
      if (found.length !== 1) {
        throw Error(found.length ? `Several elements (${found.length}) match ${JSON.stringify(on)}.` : `No element matches ${JSON.stringify(on)}.`)
      }
      const target = found[0].el
      if (controlDisabled(target)) throw Error('That control is disabled.')
      const fileEl = isFileInput(target) ? target : (target.localName === 'label' && isFileInput(target.control) ? target.control : null)
      if (fileEl) {
        stamp(fileEl)
        return JSON.stringify(describeInput(fileEl))
      }
      const nested = typeof target.querySelectorAll === 'function' ? [...target.querySelectorAll('input[type=file]')].filter(n => !disabled(n)) : []
      if (nested.length === 1 && !visible(nested[0])) {
        stamp(nested[0])
        return JSON.stringify(describeInput(nested[0]))
      }
      return JSON.stringify({ kind: 'button', point: viewportPointOf(found[0]) })
    }

    if (refs.readURL !== location.href) throw Error('Read this canvas page before interacting with it.')
    let entry = null
    try {
      entry = resolveTarget(on, false)
    } catch (err) {
      // Allow matching a hidden <input type="file"> by its aria-label, label, name, or id.
      const wanted = plain(on)
      const hiddenInputs = collectMatches(document, 'input[type=file]').filter(item => !disabled(item.el))
      const matched = hiddenInputs.filter(item => {
        const key = plain(`${nameOf(item.el)} ${item.el.name || ''} ${item.el.id || ''}`)
        return key === wanted || key.includes(wanted)
      })
      if (matched.length === 1) {
        stamp(matched[0].el)
        return JSON.stringify(describeInput(matched[0].el))
      }
      throw err
    }
    const target = entry.el
    const directFile = isFileInput(target) ? target : (target.localName === 'label' && isFileInput(target.control) ? target.control : null)
    if (directFile) {
      stamp(directFile)
      return JSON.stringify(describeInput(directFile))
    }
    const nested = typeof target.querySelectorAll === 'function' ? [...target.querySelectorAll('input[type=file]')].filter(n => !disabled(n)) : []
    if (nested.length === 1) {
      stamp(nested[0])
      return JSON.stringify(describeInput(nested[0]))
    }
    return JSON.stringify({ kind: 'button', point: viewportPointOf(entry) })
  }

  // ── Internal: resolve file drop target (element or coordinates) ─────────────────────────────
  if (action.do === '__drop_prepare') {
    const token = String(action.token || '')
    if (typeof action.x === 'number' && typeof action.y === 'number') {
      const [nx, ny] = normCoord(action.x, action.y)
      return JSON.stringify({ x: action.x, y: action.y, nx, ny, hasToken: false })
    }
    const on = String(action.on || '').trim()
    if (!on) throw Error('drop needs `on` or `x` and `y`.')
    let entry
    if (on.startsWith('css:')) {
      const selector = on.slice(4).trim()
      let found
      try {
        found = collect(document, selector)
      } catch {
        throw Error(`Invalid CSS selector ${JSON.stringify(selector)}.`)
      }
      if (found.length !== 1) {
        throw Error(found.length ? `Several elements (${found.length}) match ${JSON.stringify(on)}.` : `No visible element matches ${JSON.stringify(on)}.`)
      }
      entry = found[0]
    } else {
      if (refs.readURL !== location.href) throw Error('Read this canvas page before interacting with it.')
      entry = resolveTarget(on, false)
    }
    if (typeof entry.el.scrollIntoView === 'function') entry.el.scrollIntoView({ block: 'center', inline: 'center' })
    const box = entry.el.getBoundingClientRect()
    const cx = Math.max(0, Math.min(vw(), box.left + entry.offset.x + box.width / 2))
    const cy = Math.max(0, Math.min(vh(), box.top + entry.offset.y + box.height / 2))
    if (token && typeof entry.el.setAttribute === 'function') entry.el.setAttribute('data-hobkin-xfer', token)
    return JSON.stringify({ x: cx, y: cy, nx: cx / vw(), ny: cy / vh(), hasToken: true })
  }

  // ── Internal: resolve clipboard paste target ────────────────────────────────────────────────
  if (action.do === '__paste_prepare') {
    const token = String(action.token || '')
    let el = null
    let offset = { x: 0, y: 0 }
    if (action.on) {
      if (refs.readURL !== location.href && !String(action.on).startsWith('css:')) {
        throw Error('Read this canvas page before interacting with it.')
      }
      const entry = resolveTarget(action.on, true)
      el = entry.el
      offset = entry.offset
      if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'center' })
      if (typeof el.focus === 'function') el.focus()
    } else {
      el = activeInDoc(document) || document.body || document.documentElement
    }
    if (!el) throw Error('No target available for paste.')
    if (token && typeof el.setAttribute === 'function') el.setAttribute('data-hobkin-xfer', token)
    const box = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null
    const nx = box && box.width > 0 ? Math.max(0, Math.min(1, (box.left + offset.x + box.width / 2) / vw())) : 0.5
    const ny = box && box.height > 0 ? Math.max(0, Math.min(1, (box.top + offset.y + box.height / 2) / vh())) : 0.5
    return JSON.stringify({ nx, ny, hasToken: Boolean(token) })
  }

  // ── Internal: unified drag planning (ref->ref, ref+dx/dy, ref->coords, coords->coords) ──────
  if (action.do === '__drag_plan') {
    const positionPoint = (item, position) => {
      const box = item.el.getBoundingClientRect()
      const left = box.left + item.offset.x
      const top = box.top + item.offset.y
      const pos = String(position || 'center').toLowerCase()
      const fx = pos === 'left' ? 0.15 : pos === 'right' ? 0.85 : 0.5
      const fy = pos === 'top' ? 0.15 : pos === 'bottom' ? 0.85 : 0.5
      const x = Math.max(0, Math.min(vw(), left + box.width * fx))
      const y = Math.max(0, Math.min(vh(), top + box.height * fy))
      return [x, y]
    }
    const modeReq = String(action.mode || 'auto').toLowerCase()
    const steps = Math.max(2, Math.min(60, Number(action.steps || 14)))

    if (typeof action.x === 'number' && typeof action.y === 'number' && typeof action.toX === 'number' && typeof action.toY === 'number') {
      return JSON.stringify({
        mode: 'native',
        start: normCoord(action.x, action.y),
        end: normCoord(action.toX, action.toY),
        startPx: [action.x, action.y],
        endPx: [action.toX, action.toY],
        steps,
      })
    }

    if (refs.readURL !== location.href) throw Error('Read this canvas page before interacting with it.')
    const fromEntry = resolveTarget(action.on, false)
    if (typeof fromEntry.el.scrollIntoView === 'function') fromEntry.el.scrollIntoView({ block: 'center', inline: 'center' })
    const startPx = positionPoint(fromEntry, 'center')

    let toEntry = null
    let endPx
    if (action.to) {
      toEntry = resolveTarget(action.to, false)
      if (typeof toEntry.el.scrollIntoView === 'function') toEntry.el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      endPx = positionPoint(toEntry, action.position)
    } else if (typeof action.toX === 'number' && typeof action.toY === 'number') {
      normCoord(action.toX, action.toY)
      endPx = [action.toX, action.toY]
    } else if (typeof action.dx === 'number' || typeof action.dy === 'number') {
      const dx = typeof action.dx === 'number' ? action.dx : 0
      const dy = typeof action.dy === 'number' ? action.dy : 0
      endPx = [
        Math.max(1, Math.min(vw() - 1, startPx[0] + dx)),
        Math.max(1, Math.min(vh() - 1, startPx[1] + dy)),
      ]
    } else {
      throw Error('drag needs `to`, `dx`/`dy`, or destination coordinates.')
    }

    const isDraggable = getAttr(fromEntry.el, 'draggable') === 'true'
      || Boolean(typeof fromEntry.el.closest === 'function' && fromEntry.el.closest('[draggable=true]'))
    const chosenMode = modeReq === 'native' || modeReq === 'html5'
      ? modeReq
      : (isDraggable && toEntry ? 'html5' : 'native')

    if (chosenMode === 'html5') {
      if (action.fromToken && typeof fromEntry.el.setAttribute === 'function') {
        fromEntry.el.setAttribute('data-hobkin-xfer', String(action.fromToken))
      }
      if (toEntry && action.toToken && typeof toEntry.el.setAttribute === 'function') {
        toEntry.el.setAttribute('data-hobkin-xfer', String(action.toToken))
      }
    }

    return JSON.stringify({
      mode: chosenMode,
      start: [startPx[0] / vw(), startPx[1] / vh()],
      end: [endPx[0] / vw(), endPx[1] / vh()],
      startPx,
      endPx,
      steps,
    })
  }

  // ── Internal: element & document geometry for element/full-page screenshots ─────────────────
  if (action.do === '__element_rect') {
    if (refs.readURL !== location.href && !String(action.on || '').startsWith('css:')) {
      throw Error('Read this canvas page before interacting with it.')
    }
    const entry = resolveTarget(action.on, false)
    if (typeof entry.el.scrollIntoView === 'function') entry.el.scrollIntoView({ block: 'center', inline: 'center' })
    const box = entry.el.getBoundingClientRect()
    const x = Math.max(0, box.left + entry.offset.x)
    const y = Math.max(0, box.top + entry.offset.y)
    const right = Math.min(vw(), box.right + entry.offset.x)
    const bottom = Math.min(vh(), box.bottom + entry.offset.y)
    if (right <= x || bottom <= y) throw Error('Element is outside the visible viewport.')
    return JSON.stringify({ x, y, width: right - x, height: bottom - y })
  }

  if (action.do === '__screenshot_metrics') {
    const scrollEl = document.scrollingElement || document.documentElement || document.body
    return JSON.stringify({
      vw: vw(),
      vh: vh(),
      scrollHeight: Math.max(vh(), Number(scrollEl?.scrollHeight || vh())),
      scrollX: typeof window.scrollX === 'number' ? window.scrollX : 0,
      scrollY: typeof window.scrollY === 'number' ? window.scrollY : 0,
    })
  }

  if (action.do === '__screenshot_scroll') {
    if (typeof window.scrollTo === 'function') {
      window.scrollTo(Number(action.x || 0), Number(action.y || 0))
    }
    return JSON.stringify({
      scrollX: typeof window.scrollX === 'number' ? window.scrollX : 0,
      scrollY: typeof window.scrollY === 'number' ? window.scrollY : 0,
    })
  }

  // ── Internal: find-in-page match counter & selection clearing ───────────────────────────────
  if (action.do === '__find_count') {
    if (action.clear) {
      try { window.getSelection?.()?.removeAllRanges?.() } catch { /* ignore */ }
      return JSON.stringify({ cleared: true, count: 0 })
    }
    const query = String(action.text || '')
    if (!query) throw Error('find needs `text` (or `clear: true`).')
    const bodyText = collectText(document.body || document.documentElement)
    const hay = action.caseSensitive ? bodyText : bodyText.toLowerCase()
    const needle = action.caseSensitive ? query : query.toLowerCase()
    let count = 0
    let idx = 0
    let firstSnippet = ''
    while (needle.length > 0) {
      const at = hay.indexOf(needle, idx)
      if (at < 0) break
      if (count === 0) {
        const start = Math.max(0, at - 40)
        const end = Math.min(bodyText.length, at + query.length + 60)
        firstSnippet = clean(bodyText.slice(start, end), 140)
      }
      count++
      idx = at + needle.length
      if (count >= 1000) break
    }
    return JSON.stringify({ count, snippet: firstSnippet })
  }

  // ── Coordinate-based pointer actions (work immediately after screenshot or read) ────────────
  if ((action.do === 'click' || action.do === 'dblclick' || action.do === 'rightclick' || action.do === 'hover') && typeof action.x === 'number' && typeof action.y === 'number') {
    return JSON.stringify(normCoord(action.x, action.y))
  }
  if (action.do === 'drag' && typeof action.x === 'number' && typeof action.y === 'number' && typeof action.toX === 'number' && typeof action.toY === 'number') {
    return JSON.stringify({ native: true, start: normCoord(action.x, action.y), end: normCoord(action.toX, action.toY) })
  }

  // ── Element-based interactions require observing the current document first ─────────────────
  if (refs.readURL !== location.href) throw Error('Read this canvas page before interacting with it.')

  if (action.do === 'press') return 'Ready for keyboard input.'

  if (action.do === 'type') throw Error('Typing requires the canvas input sequence.')

  const preferFields = action.do === 'fill' || action.do === 'select'
  const entry = resolveTarget(action.on, preferFields)
  const el = entry.el

  if (action.do === 'check' || action.do === 'uncheck') {
    const stateControl = choiceControl(el) || el
    const type = (stateControl.type || '').toLowerCase()
    const role = roleOf(stateControl)
    const isCheckable = type === 'checkbox' || type === 'radio' || role === 'checkbox' || role === 'radio' || role === 'switch'
    if (!isCheckable) throw Error('Not a checkbox, radio button, or switch.')
    const ariaChecked = getAttr(stateControl, 'aria-checked')
    const isChecked = ariaChecked !== null ? ariaChecked === 'true' : Boolean(stateControl.checked)
    const wantChecked = action.do === 'check'
    if (!wantChecked && (type === 'radio' || role === 'radio')) {
      throw Error('Radio buttons cannot be unchecked directly; check another option instead.')
    }
    if (isChecked === wantChecked) {
      return JSON.stringify({
        already: true,
        message: wantChecked ? 'Already checked.' : 'Already unchecked.',
      })
    }
    if (action.background) {
      if (typeof el.click === 'function') el.click()
      else {
        stateControl.checked = wantChecked
        for (const evt of ['input', 'change']) stateControl.dispatchEvent(new Event(evt, { bubbles: true }))
      }
      return JSON.stringify({
        already: false,
        toggled: true,
        message: wantChecked ? 'Checked the control.' : 'Unchecked the control.',
      })
    }
    return JSON.stringify({
      already: false,
      point: viewportPointOf(entry),
      message: wantChecked ? 'Checked the control.' : 'Unchecked the control.',
    })
  }

  if (action.do === 'click' || action.do === 'dblclick' || action.do === 'rightclick' || action.do === 'hover' || action.do === 'upload') {
    if (action.do === 'upload' && !matches(el.control || el, 'input[type=file]')) {
      throw Error('Choose a file input, its visible label, or click the site’s upload button.')
    }
    if ((action.do === 'click' || action.do === 'dblclick' || action.do === 'rightclick') && typeof action.on === 'string' && action.on.startsWith('css:') && !isClickableElement(el)) {
      const candidates = dedupeEntries(collect(document, INTERACTIVE_QUERY))
        .slice(0, 6)
        .map(item => describe(item.el, ref(item.el, item.offset)))
        .join('\n')
      const msg = `Element ${roleOf(el)} is not interactive. Use a clickable control ref or navigate instead.`
      throw Error(candidates ? `${msg}\n${candidates}` : msg)
    }
    checkLink(el)
    return JSON.stringify(viewportPointOf(entry))
  }

  if (action.do === 'select') {
    if (el.localName !== 'select') throw Error('Not a native select. Click the menu and its option instead.')
    const requested = Array.isArray(action.options) && action.options.length ? action.options : [action.option]
    if (requested.length > 1 && !el.multiple) {
      throw Error('This select does not allow multiple options.')
    }
    const matched = []
    for (const rawOpt of requested) {
      const wanted = plain(rawOpt)
      let options = [...el.options].filter(o => o.value === rawOpt || o.label === rawOpt)
      if (!options.length) {
        options = [...el.options].filter(o => plain(o.label || o.text) === wanted || plain(o.value) === wanted)
      }
      if (options.length !== 1 || options[0].disabled || (typeof options[0].closest === 'function' && options[0].closest('optgroup:disabled'))) {
        throw Error('The option is unavailable or ambiguous.')
      }
      matched.push(options[0])
    }
    if (el.multiple && Array.isArray(action.options)) {
      const chosenSet = new Set(matched)
      for (const opt of el.options) opt.selected = chosenSet.has(opt)
    } else {
      el.selectedIndex = matched[0].index
    }
    for (const event of ['input', 'change']) el.dispatchEvent(new Event(event, { bubbles: true }))
    return matched.length > 1 ? `Selected ${matched.length} options.` : 'Selected the option.'
  }

  if (action.do === 'fill') {
    validateEditable(el, true)
    setFieldValue(el, action.text, true)
    return 'Replaced the field contents.'
  }

  if (action.do === 'drag') {
    const toEntry = resolveTarget(action.to)
    const to = toEntry.el
    if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'center' })
    const center = (item) => {
      const r = item.el.getBoundingClientRect()
      return { clientX: r.left + item.offset.x + r.width / 2, clientY: r.top + item.offset.y + r.height / 2 }
    }
    const pointer = (node, suffix, point, buttons) => {
      const init = { ...point, bubbles: true, cancelable: true, composed: true, buttons, pointerId: 1, pointerType: 'mouse', isPrimary: true }
      node.dispatchEvent(new PointerEvent('pointer' + suffix, init))
      node.dispatchEvent(new MouseEvent('mouse' + suffix, init))
    }
    const start = center(entry)
    const data = new DataTransfer()
    const drag = (node, type, point) => node.dispatchEvent(new DragEvent(type, { ...point, dataTransfer: data, bubbles: true, cancelable: true, composed: true }))
    pointer(el, 'down', start, 1)
    drag(el, 'dragstart', start)
    if (typeof to.scrollIntoView === 'function') to.scrollIntoView({ block: 'nearest' })
    const end = center(toEntry)
    for (let i = 1; i <= 8; i++) {
      const point = { clientX: start.clientX + (end.clientX - start.clientX) * i / 8, clientY: start.clientY + (end.clientY - start.clientY) * i / 8 }
      pointer((typeof document.elementFromPoint === 'function' ? document.elementFromPoint(point.clientX, point.clientY) : null) || to, 'move', point, 1)
    }
    drag(to, 'dragenter', end)
    drag(to, 'dragover', end)
    drag(to, 'drop', end)
    pointer(to, 'up', end, 0)
    drag(el, 'dragend', end)
    return 'Sent the drag and drop. Read the page to verify the result.'
  }

  throw Error('Unsupported canvas action.')
}
