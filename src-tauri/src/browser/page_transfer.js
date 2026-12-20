// Fixed, shell-owned page-world helper for real DataTransfer file attach/drop/paste,
// file-picker interception, and page-world HTML5 drag-and-drop.
// Arguments are strictly serialized data; no agent-provided code is ever evaluated.
(payload, expectedURL) => {
  if (location.href !== expectedURL) throw Error('The canvas page changed. Read it again.')

  const TOKEN_ATTR = 'data-hobkin-xfer'
  const HOOK_KEY = Symbol.for('__hobkin_picker_hook_v1')

  function findByToken(token, root = document, depth = 0, seen = new Set()) {
    if (!token || !root || depth > 12 || seen.has(root)) return null
    seen.add(root)
    if (typeof root.querySelector === 'function') {
      const direct = root.querySelector(`[${TOKEN_ATTR}="${token}"]`)
      if (direct) return direct
    }
    if (typeof root.querySelectorAll === 'function') {
      for (const node of root.querySelectorAll('*')) {
        if (node.shadowRoot) {
          const hit = findByToken(token, node.shadowRoot, depth + 1, seen)
          if (hit) return hit
        }
        if (node.localName === 'iframe') {
          try {
            if (node.contentDocument) {
              const hit = findByToken(token, node.contentDocument, depth + 1, seen)
              if (hit) return hit
            }
          } catch { /* cross-origin */ }
        }
      }
    }
    return null
  }

  function decodeBase64(b64) {
    const bin = atob(b64 || '')
    const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
    return bytes
  }

  function buildFiles(entries, multiple = true) {
    const list = Array.isArray(entries) ? (multiple ? entries : entries.slice(0, 1)) : []
    const files = []
    for (const item of list) {
      const bytes = decodeBase64(item.base64)
      const file = new File([bytes], item.name, {
        type: item.mime || 'application/octet-stream',
        lastModified: Number(item.lastModifiedMs || Date.now()),
      })
      if (item.relativePath) {
        try {
          Object.defineProperty(file, 'webkitRelativePath', {
            value: String(item.relativePath),
            configurable: true,
          })
        } catch { /* ignore */ }
      }
      files.push(file)
    }
    return files
  }

  function assignFilesToInput(input, entries) {
    const allowMulti = Boolean(input.multiple || input.hasAttribute?.('webkitdirectory'))
    const files = buildFiles(entries, allowMulti)
    const dt = new DataTransfer()
    for (const file of files) dt.items.add(file)
    input.files = dt.files
    input.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
    input.dispatchEvent(new Event('change', { bubbles: true, composed: true }))
    return files.map(f => f.name)
  }

  function makeFileHandle(file) {
    return {
      kind: 'file',
      name: file.name,
      async getFile() { return file },
      async isSameEntry(other) { return other === this },
      async queryPermission() { return 'granted' },
      async requestPermission() { return 'granted' },
    }
  }

  if (payload.op === 'attach_input') {
    const el = findByToken(payload.token)
    if (!el) throw Error('Target file input is no longer on the page.')
    try {
      const target = el.localName === 'label' && el.control ? el.control : el
      if (target.localName !== 'input' || (target.type || '').toLowerCase() !== 'file') {
        throw Error('Target element is not a file input.')
      }
      const names = assignFilesToInput(target, payload.files)
      return JSON.stringify({ attached: names.length, names })
    } finally {
      try { el.removeAttribute(TOKEN_ATTR) } catch { /* ignore */ }
    }
  }

  if (payload.op === 'arm_picker') {
    if (window[HOOK_KEY]?.restore) {
      try { window[HOOK_KEY].restore() } catch { /* ignore */ }
    }
    const origClick = HTMLInputElement.prototype.click
    const origShowPicker = HTMLInputElement.prototype.showPicker
    const origOpenPicker = typeof window.showOpenFilePicker === 'function' ? window.showOpenFilePicker : null
    const state = {
      active: true,
      consumed: 0,
      names: [],
      timer: null,
      restore() {
        if (!state.active) return
        state.active = false
        if (state.timer) clearTimeout(state.timer)
        HTMLInputElement.prototype.click = origClick
        if (origShowPicker) HTMLInputElement.prototype.showPicker = origShowPicker
        if (origOpenPicker) window.showOpenFilePicker = origOpenPicker
        else if ('showOpenFilePicker' in window && window.showOpenFilePicker === hookedOpenPicker) {
          delete window.showOpenFilePicker
        }
      },
      clear() {
        state.restore()
        delete window[HOOK_KEY]
      },
    }
    const entries = payload.files || []

    HTMLInputElement.prototype.click = function () {
      if (state.active && (this.type || '').toLowerCase() === 'file') {
        const names = assignFilesToInput(this, entries)
        state.consumed = names.length
        state.names = names
        state.restore()
        return
      }
      return origClick.apply(this, arguments)
    }

    if (origShowPicker) {
      HTMLInputElement.prototype.showPicker = function () {
        if (state.active && (this.type || '').toLowerCase() === 'file') {
          const names = assignFilesToInput(this, entries)
          state.consumed = names.length
          state.names = names
          state.restore()
          return
        }
        return origShowPicker.apply(this, arguments)
      }
    }

    const hookedOpenPicker = async function (options) {
      if (state.active) {
        const multi = Boolean(options?.multiple)
        const files = buildFiles(entries, multi)
        state.consumed = files.length
        state.names = files.map(f => f.name)
        state.restore()
        return files.map(makeFileHandle)
      }
      if (origOpenPicker) return origOpenPicker.apply(this, arguments)
      throw new DOMException('File picker is not available.', 'NotAllowedError')
    }
    try {
      window.showOpenFilePicker = hookedOpenPicker
    } catch { /* non-configurable in some contexts */ }

    state.timer = setTimeout(() => state.clear(), 8000)
    window[HOOK_KEY] = state
    return 'armed'
  }

  if (payload.op === 'disarm_picker') {
    const state = window[HOOK_KEY]
    if (!state) return JSON.stringify({ consumed: 0, names: [] })
    const out = { consumed: state.consumed || 0, names: state.names || [] }
    try { state.clear() } catch { /* ignore */ }
    return JSON.stringify(out)
  }

  if (payload.op === 'drop_files') {
    const el = payload.token ? findByToken(payload.token) : null
    try {
      const target = el
        || (typeof payload.x === 'number' && typeof payload.y === 'number' && typeof document.elementFromPoint === 'function'
          ? document.elementFromPoint(payload.x, payload.y)
          : null)
        || document.body
        || document.documentElement
      if (!target) throw Error('No drop target found.')

      let clientX = typeof payload.x === 'number' ? payload.x : 0
      let clientY = typeof payload.y === 'number' ? payload.y : 0
      if (el && typeof el.getBoundingClientRect === 'function') {
        const rect = el.getBoundingClientRect()
        clientX = rect.left + rect.width / 2
        clientY = rect.top + rect.height / 2
      }

      const files = buildFiles(payload.files, true)
      const dt = new DataTransfer()
      for (const file of files) dt.items.add(file)
      try { dt.dropEffect = 'copy' } catch { /* ignore */ }

      const fire = type => target.dispatchEvent(new DragEvent(type, {
        bubbles: true,
        cancelable: true,
        composed: true,
        clientX,
        clientY,
        dataTransfer: dt,
      }))
      fire('dragenter')
      fire('dragover')
      fire('dragover')
      fire('drop')
      return JSON.stringify({ dropped: files.length, names: files.map(f => f.name) })
    } finally {
      if (el) {
        try { el.removeAttribute(TOKEN_ATTR) } catch { /* ignore */ }
      }
    }
  }

  if (payload.op === 'paste') {
    const el = payload.token ? findByToken(payload.token) : null
    try {
      const target = el || document.activeElement || document.body || document.documentElement
      if (!target) throw Error('No target available for paste.')
      if (typeof target.focus === 'function') {
        try { target.focus({ preventScroll: true }) } catch { target.focus() }
      }
      const dt = new DataTransfer()
      const hasText = typeof payload.text === 'string' && payload.text.length > 0
      const files = buildFiles(payload.files || [], true)
      if (hasText) {
        try { dt.setData('text/plain', payload.text) } catch { /* ignore */ }
      }
      for (const file of files) dt.items.add(file)

      let evt
      try {
        evt = new ClipboardEvent('paste', {
          clipboardData: dt,
          bubbles: true,
          cancelable: true,
          composed: true,
        })
      } catch {
        evt = new Event('paste', { bubbles: true, cancelable: true, composed: true })
        try { Object.defineProperty(evt, 'clipboardData', { value: dt }) } catch { /* ignore */ }
      }
      const notCancelled = target.dispatchEvent(evt)
      if (hasText && files.length === 0 && notCancelled) {
        let inserted = false
        try {
          inserted = Boolean(document.execCommand?.('insertText', false, payload.text))
        } catch {
          inserted = false
        }
        if (!inserted && ('value' in target) && !target.readOnly && !target.disabled) {
          const proto = target.localName === 'textarea'
            ? HTMLTextAreaElement.prototype
            : HTMLInputElement.prototype
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
          const cur = String(target.value ?? '')
          const start = typeof target.selectionStart === 'number' ? target.selectionStart : cur.length
          const end = typeof target.selectionEnd === 'number' ? target.selectionEnd : cur.length
          const next = cur.slice(0, start) + payload.text + cur.slice(end)
          if (setter) setter.call(target, next)
          else target.value = next
          target.dispatchEvent(new Event('input', { bubbles: true }))
          target.dispatchEvent(new Event('change', { bubbles: true }))
        }
      }
      return JSON.stringify({
        pastedText: hasText,
        pastedFiles: files.length,
        names: files.map(f => f.name),
      })
    } finally {
      if (el) {
        try { el.removeAttribute(TOKEN_ATTR) } catch { /* ignore */ }
      }
    }
  }

  if (payload.op === 'html5_drag') {
    const source = findByToken(payload.fromToken)
    const dest = payload.toToken ? findByToken(payload.toToken) : null
    try {
      if (!source) throw Error('Drag source element is no longer on the page.')
      const start = { clientX: Number(payload.startX), clientY: Number(payload.startY) }
      const end = { clientX: Number(payload.endX), clientY: Number(payload.endY) }
      const steps = Math.max(2, Math.min(40, Number(payload.steps || 10)))
      const target = dest
        || (typeof document.elementFromPoint === 'function' ? document.elementFromPoint(end.clientX, end.clientY) : null)
        || document.body

      const dt = new DataTransfer()
      try {
        dt.effectAllowed = 'all'
        dt.dropEffect = 'move'
      } catch { /* ignore */ }

      const firePointer = (node, suffix, pt, buttons) => {
        if (!node) return
        const init = {
          ...pt,
          bubbles: true,
          cancelable: true,
          composed: true,
          buttons,
          pointerId: 1,
          pointerType: 'mouse',
          isPrimary: true,
        }
        if (typeof PointerEvent === 'function') node.dispatchEvent(new PointerEvent('pointer' + suffix, init))
        node.dispatchEvent(new MouseEvent('mouse' + suffix, init))
      }
      const fireDrag = (node, type, pt) => {
        if (!node) return
        node.dispatchEvent(new DragEvent(type, {
          ...pt,
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
          composed: true,
        }))
      }

      firePointer(source, 'down', start, 1)
      fireDrag(source, 'dragstart', start)

      let prevHover = source
      for (let i = 1; i <= steps; i++) {
        const pt = {
          clientX: start.clientX + (end.clientX - start.clientX) * (i / steps),
          clientY: start.clientY + (end.clientY - start.clientY) * (i / steps),
        }
        const over = (typeof document.elementFromPoint === 'function' ? document.elementFromPoint(pt.clientX, pt.clientY) : null) || target
        firePointer(over, 'move', pt, 1)
        fireDrag(source, 'drag', pt)
        if (over !== prevHover) {
          if (prevHover && prevHover !== source) fireDrag(prevHover, 'dragleave', pt)
          fireDrag(over, 'dragenter', pt)
          prevHover = over
        }
        fireDrag(over, 'dragover', pt)
      }

      if (prevHover && prevHover !== target) {
        fireDrag(prevHover, 'dragleave', end)
        fireDrag(target, 'dragenter', end)
      }
      fireDrag(target, 'dragover', end)
      fireDrag(target, 'drop', end)
      firePointer(target, 'up', end, 0)
      fireDrag(source, 'dragend', end)
      return 'Sent the drag and drop. Read the page to verify the result.'
    } finally {
      if (source) {
        try { source.removeAttribute(TOKEN_ATTR) } catch { /* ignore */ }
      }
      if (dest) {
        try { dest.removeAttribute(TOKEN_ATTR) } catch { /* ignore */ }
      }
    }
  }

  throw Error(`Unsupported page transfer op: ${payload.op}`)
}
