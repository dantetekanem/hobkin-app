import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

// Exercise the same interaction program embedded in the shell. Native input and the OS picker need a real Mac window.
const source = readFileSync(new URL('../../../src-tauri/src/browser/interact.js', import.meta.url), 'utf8')

function fixture(extraButtonCount = 0) {
  const url = 'https://example.org/form'
  let focused: ReturnType<typeof field> | null = null
  const events: string[] = []
  const overlays = new Map<string, { id: string; children: unknown[]; removed: boolean; style: Record<string, string>; setAttribute(): void; appendChild(c: unknown): void; remove(): void }>()

  function field(label: string, localName: string, type = '', extra: Record<string, unknown> = {}) {
    const attrs: Record<string, string> = { 'aria-label': label, ...(extra.attrs as Record<string, string> | undefined) }
    const obj = {
      label, localName, type, files: [], innerText: label, textContent: label, isConnected: true, value: '',
      readOnly: false, disabled: false, checked: false, required: false, name: (extra.name as string) ?? '', id: (extra.id as string) ?? '',
      placeholder: (extra.placeholder as string) ?? '', href: (extra.href as string) ?? '', maxLength: (extra.maxLength as number) ?? -1,
      inputMode: (extra.inputMode as string) ?? '',
      form: extra.form ?? null,
      getAttribute: (name: string) => attrs[name] ?? null,
      hasAttribute: (name: string) => name in attrs,
      getClientRects: () => [1],
      getBoundingClientRect: () => ({ left: 10, top: 10, right: 60, bottom: 30, width: 50, height: 20 }),
      selectionStart: 0, selectionEnd: 0,
      scrollIntoView() { events.push(`${label}:scroll`) },
      closest: () => null,
      select() { this.value = ''; this.selectionStart = this.selectionEnd = 0 },
      focus() { focused = this; document.activeElement = this; events.push(`${label}:focus`) },
      click() { events.push(`${label}:click`) },
      matches: (selector: string) => {
        if (selector === 'input[type=file]') return type === 'file'
        if (selector.startsWith('textarea,')) return ['text', 'email', 'password', 'search', 'tel', 'url', 'number', ''].includes(type) && localName === 'input'
        if (selector.includes(':disabled')) return Boolean(obj.disabled)
        if (selector === 'a[href]') return localName === 'a' && Boolean(obj.href)
        return false
      },
      dispatchEvent: (event: Event) => { events.push(`${label}:${event.type}`); return true },
      getRootNode() { return { elementFromPoint: () => this } },
      options: [{ value: 'ready', label: 'Ready', index: 1, closest: () => null }],
      selectedIndex: 0,
      ...extra,
    }
    return obj
  }

  const title = field('Title', 'input', 'text')
  const files = field('Files', 'input', 'file')
  const select = field('Status', 'select')
  const card = field('Card', 'div', '', { attrs: { 'aria-label': 'Card', draggable: 'true' } })
  const done = field('Done', 'div', '', { attrs: { 'aria-label': 'Done', role: 'button' } })
  const password = field('Password', 'input', 'password', { attrs: { 'aria-label': 'Password', autocomplete: 'current-password' } })
  const email = field('Email', 'input', 'email', { attrs: { 'aria-label': 'Email', autocomplete: 'username' } })
  const otp = field('One-time code', 'input', 'text', { attrs: { 'aria-label': 'One-time code', autocomplete: 'one-time-code' } })
  const agree = field('Agree', 'input', 'checkbox', { checked: true })
  const submitBtn = field('Sign In', 'button', 'submit')
  const hiddenModal = field('Hidden Close', 'button', 'button', { style: { opacity: '0', visibility: 'visible', display: 'block' } })
  const gameCanvas = field('Asteroid Game', 'canvas', '', {
    getBoundingClientRect: () => ({ left: 10, top: 20, right: 90, bottom: 80, width: 80, height: 60 }),
  })
  const controls = [title, files, select, card, done, email, password, otp, agree, submitBtn, hiddenModal]
  const extraButtons = Array.from({ length: extraButtonCount }, (_, i) => field(`Item ${i} ${'x'.repeat(150)}`, 'button'))
  const allContext = [...controls, gameCanvas, ...extraButtons]

  const scopes = new Map<string, object>()
  const document: Record<string, unknown> = {
    title: 'Example Form',
    activeElement: null,
    querySelector: (sel: string) => scopes.get(sel) ?? (sel === '#last-section' ? { querySelectorAll: (q: string) => q === '*' ? [] : extraButtons.slice(-1) } : null),
    querySelectorAll: (sel: string) => (sel === '*' ? [] : sel === 'canvas' ? [gameCanvas] : sel.includes('canvas') ? allContext : controls),
    getElementById: (id: string) => overlays.get(id) ?? null,
    elementFromPoint: () => done,
    createElement: (tag: string) => {
      const node = {
        tag,
        id: '',
        textContent: '',
        children: [] as unknown[],
        removed: false,
        style: {} as Record<string, string>,
        setAttribute() {},
        appendChild(child: unknown) { this.children.push(child) },
        remove() { this.removed = true; overlays.delete(this.id) },
      }
      return node
    },
    documentElement: {
      appendChild(node: { id: string }) { overlays.set(node.id, node as never) },
      scrollHeight: 500,
    },
    execCommand: (_: string, _ui: boolean, text: string) => {
      if (!focused) return false
      const start = focused.selectionStart
      focused.value = focused.value.slice(0, start) + text + focused.value.slice(focused.selectionEnd)
      focused.selectionStart = focused.selectionEnd = start + text.length
      return true
    },
    body: { querySelectorAll: (sel: string) => (sel === '*' ? [] : sel === 'canvas' ? [gameCanvas] : sel.includes('canvas') ? allContext : controls), innerText: 'Form body text' },
  }
  const act = runInNewContext(`(${source})`, {
    document,
    window: { scrollX: 0, scrollY: 0, scrollBy() {}, scrollTo() {} },
    getComputedStyle: (el: { style?: Record<string, string> }) => ({
      display: el.style?.display ?? 'block',
      visibility: el.style?.visibility ?? 'visible',
      opacity: el.style?.opacity ?? '1',
      cursor: el.style?.cursor ?? 'auto',
      pointerEvents: el.style?.pointerEvents ?? 'auto',
    }),
    innerWidth: 100,
    innerHeight: 100,
    location: new URL(url),
    URL,
    Event,
    InputEvent: Event,
    KeyboardEvent: Event,
    DragEvent: Event,
    MouseEvent: Event,
    PointerEvent: Event,
    DataTransfer: class {},
  })
  return {
    run: (step: Record<string, unknown>) => act(step, url),
    field,
    scopes,
    title,
    select,
    email,
    password,
    otp,
    submitBtn,
    events,
    overlays,
  }
}

test('both Canvas click paths accept generated downloads without allowing non-web navigation', () => {
  const link = (href: string, download: boolean) => {
    const page = fixture()
    const { protocol, origin } = new URL(href)
    const anchor = page.field('Export', 'a', '', { href, protocol, origin, attrs: download ? { download: '' } : {} })
    page.scopes.set('#export', { querySelectorAll: (query: string) => query === '*' ? [] : [anchor] })
    const read = page.run({ do: 'read', within: '#export' }) as string
    const on = read.match(/(e\d+) link "Export"/)?.[1]
    assert.ok(on, read)
    return {
      click: () => page.run({ do: 'click', on }),
      background: (routine = false) => page.run({ do: '__bg_pointer', kind: 'click', on, routine }),
      events: page.events,
    }
  }
  for (const href of ['blob:https://example.org/id', 'data:text/plain,example']) {
    const download = link(href, true)
    assert.deepEqual(JSON.parse(download.click()), [0.35, 0.2])
    assert.equal(download.background(), 'Clicked the canvas control.')
    assert.throws(() => download.background(true), /Not a web link/)
    assert.equal(download.events.filter(event => event === 'Export:click').length, 1)
    const navigation = link(href, false)
    assert.throws(navigation.click, /Not a web link/)
    assert.throws(navigation.background, /Not a web link/)
  }
  for (const href of ['file:///local', 'javascript:void(0)', 'blob:https://other.example.org/id']) {
    const blocked = link(href, true)
    assert.throws(blocked.click, /Not a web link/)
    assert.throws(blocked.background, /Not a web link/)
  }
})

test('the visible label is the ref for a visually hidden checkbox and reports the checkbox state', () => {
  const page = fixture()
  const input = page.field('3 Beds', 'input', 'checkbox', {
    nodeType: 1,
    getBoundingClientRect: () => ({ left: -1000, top: 0, right: -999, bottom: 1, width: 1, height: 1 }),
  })
  const label = page.field('3 Beds', 'label', '', {
    nodeType: 1,
    control: input,
    click() { page.events.push('label activation'); input.checked = !input.checked },
  })
  Object.assign(input, { labels: [label] })
  const children = [input, label]
  page.scopes.set('#filters', page.field('Filters', 'section', '', {
    nodeType: 1,
    childNodes: children,
    querySelectorAll: (query: string) => query === '*' ? [] : children,
    contains: (el: object) => children.some(child => child === el),
  }))
  const read = () => page.run({ do: 'read', within: '#filters' }) as string
  const first = read()
  const ref = first.match(/(e\d+) checkbox "3 Beds" \[not checked\] @\(35,20\)/)?.[1]
  assert.ok(ref, first)
  assert.equal(first.match(/checkbox "3 Beds"/g)?.length, 1)
  assert.equal(page.run({ do: '__bg_pointer', kind: 'click', on: ref }), 'Clicked the canvas control.')
  assert.deepEqual(page.events.filter(e => e === 'label activation'), ['label activation'])
  assert.match(read(), new RegExp(`${ref} checkbox "3 Beds" \\[checked[,\\]]`))
  const full = page.run({ do: 'read', what: 'all', within: '#filters' }) as string
  assert.equal(full.match(/checkbox "3 Beds"/g)?.length, 1)
  assert.match(full, new RegExp(`${ref} checkbox "3 Beds" \\[checked[,\\]]`))
  input.disabled = true
  assert.match(read(), /\[checked, disabled[,\]]/)
  assert.throws(() => page.run({ do: '__bg_pointer', kind: 'click', on: ref }), /disabled/)
  assert.equal(input.checked, true)
})

test('visible gallery tiles and controls have refs; obscured and stale refs cannot click', () => {
  const page = fixture()
  let opened = false
  let covered = false
  const tile = page.field('+ 22 Photos', 'div', '', {
    style: { cursor: 'pointer' },
    click() { opened = true },
    getRootNode: () => ({ elementFromPoint: (): unknown => covered ? {} : tile }),
  })
  const nextStyle = { cursor: 'pointer' }
  const next = page.field('Next photo', 'span', '', { style: nextStyle })
  const art = page.field('Decorative image', 'img')
  const preview = page.field('', 'figure', '', {
    style: { cursor: 'pointer' }, querySelectorAll: () => [page.field('Front yard', 'img', '', { alt: 'Front yard' })],
  })
  page.scopes.set('#gallery', { querySelectorAll: (query: string) => query === '*' ? [] : [tile, preview, art] })
  page.scopes.set('#lightbox', { querySelectorAll: (query: string) => query === '*' ? [] : opened ? [next] : [] })
  const gallery = page.run({ do: 'read', within: '#gallery' }) as string
  const tileRef = gallery.match(/(e\d+) clickable "\+ 22 Photos"/)?.[1]
  assert.ok(tileRef, gallery)
  assert.match(gallery, /e\d+ clickable "Front yard"/)
  assert.doesNotMatch(gallery, /e\d+ .*Decorative image/)
  covered = true
  assert.throws(() => page.run({ do: '__bg_pointer', on: tileRef }), /covered/)
  assert.equal(opened, false)
  covered = false
  page.run({ do: '__bg_pointer', on: tileRef })
  assert.equal(opened, true)
  const lightbox = page.run({ do: 'read', within: '#lightbox' }) as string
  const nextRef = lightbox.match(/(e\d+) clickable "Next photo"/)?.[1]
  assert.ok(nextRef, lightbox)
  assert.throws(() => page.run({ do: '__bg_pointer', on: tileRef }), /No visible control/)
  page.run({ do: '__bg_pointer', on: nextRef })
  assert.ok(page.events.includes('Next photo:click'))
  nextStyle.cursor = 'auto'
  assert.throws(() => page.run({ do: '__bg_pointer', on: nextRef }), /no longer clickable/)
})

test('full read shows only safe sources of loaded rendered photos, including inside controls', () => {
  const page = fixture()
  const photo = (name: string, currentSrc: string, extra: Record<string, unknown> = {}) => page.field(name, 'img', '', {
    nodeType: 1, currentSrc, complete: true, naturalWidth: 1280,
    attrs: { alt: name, 'data-src': 'https://cdn.example.org/hidden-original.jpg' }, ...extra,
  })
  const exterior = photo('Front', 'https://cdn.example.org/front.jpg')
  const tile = page.field('View front', 'button', '', {
    nodeType: 1, childNodes: [exterior], querySelectorAll: () => [exterior],
  })
  const secret = photo('Signed photo', 'https://cdn.example.org/signed.jpg?token=private')
  const userinfo = photo('Credential URL', 'https://user:private@cdn.example.org/private.jpg')
  const inline = photo('Inline photo', 'data:image/png;base64,private')
  const privateHost = photo('Internal photo', 'https://127.0.0.1/private.jpg')
  const unloaded = photo('Unloaded photo', 'https://cdn.example.org/unloaded.jpg', { complete: false })
  const offscreen = photo('Offscreen photo', 'https://cdn.example.org/offscreen.jpg', {
    getBoundingClientRect: () => ({ left: 150, top: 10, right: 200, bottom: 30, width: 50, height: 20 }),
  })
  const hidden = page.field('Hidden slide', 'div', '', {
    nodeType: 1, style: { opacity: '0' }, childNodes: [photo('Hidden photo', 'https://cdn.example.org/hidden.jpg')],
  })
  const children = [tile, secret, userinfo, inline, privateHost, unloaded, offscreen, hidden]
  page.scopes.set('#photos', page.field('Gallery', 'section', '', {
    nodeType: 1, childNodes: children, querySelectorAll: (query: string) => query === '*' ? [] : children,
  }))
  const full = page.run({ do: 'read', what: 'all', within: '#photos' }) as string
  assert.match(full, /img "Front" src="https:\/\/cdn\.example\.org\/front\.jpg"/)
  assert.deepEqual(full.match(/src="[^"]+"/g), ['src="https://cdn.example.org/front.jpg"'])
  assert.doesNotMatch(full, /(?:https?:\/\/|data:).*private|hidden-original/)
  assert.doesNotMatch(page.run({ do: 'read', within: '#photos' }) as string, /front\.jpg/)
})

test('edit and select the controls in the last read document; only the file control can be hit for an upload', () => {
  const page = fixture()
  assert.throws(() => page.run({ do: 'fill', on: 'Title', text: 'x' }), /Read this canvas page/)
  const readOut = page.run({ do: 'read' }) as string
  assert.match(readOut, /e1 text "Title" @\(35,20\)/)
  assert.match(readOut, /\[viewport 100x100 scroll 0,0\/500\]/)
  assert.match(readOut, /checkbox "Agree" \[checked\]/)
  assert.doesNotMatch(readOut, /Hidden Close/, 'opacity:0 elements are excluded from read')
  const fullTree = page.run({ do: 'read', what: 'all' }) as string
  assert.match(fullTree, /canvas "Asteroid Game" @\(50,50\) 80x60/)
  assert.doesNotMatch(fullTree, /Hidden Close/, 'opacity:0 elements are excluded from a11y tree')
  page.run({ do: 'fill', on: 'e1', text: 'Hello' })
  assert.deepEqual(JSON.parse(page.run({ do: '__type_prepare', on: 'title', replace: false }) as string).point, [0.35, 0.2])
  page.title.focus() // Simulate the native click's resulting focus and caret.
  page.title.selectionStart = page.title.selectionEnd = 5
  page.run({ do: '__type_start' })
  page.run({ do: '__type_chunk', text: ' world' })
  assert.equal(page.title.value, 'Hello world')
  const before = [...page.events]
  assert.equal(JSON.parse(page.run({ do: '__type_prepare', replace: false }) as string).point, null)
  page.run({ do: '__type_start' })
  page.run({ do: '__type_chunk', text: '!' })
  assert.equal(page.title.value, 'Hello world!')
  assert.deepEqual(page.events.slice(before.length), ['Title:keydown', 'Title:keyup'], 'typing a character notifies key handlers without moving focus or scrolling')
  page.run({ do: 'select', on: 'Status', option: 'Ready' })
  assert.equal(page.select.selectedIndex, 1)
  assert.deepEqual(page.events.filter((e) => e.startsWith('Status:')), ['Status:input', 'Status:change'])
  assert.deepEqual(JSON.parse(page.run({ do: 'upload', on: 'Files' }) as string), [0.35, 0.2])
  assert.throws(() => page.run({ do: 'upload', on: 'Title' }), /file input/)
})

test('a default read is bounded text with stable clickable refs; a scoped read reaches omitted controls', () => {
  const page = fixture(200)
  const first = page.run({ do: 'read' }) as string
  assert.ok(first.length <= 8000, `default read returned ${first.length} characters`)
  assert.match(first, /more.*within/)
  assert.doesNotMatch(first, /Item 199 /)
  assert.equal(page.run({ do: 'read' }), first)
  assert.deepEqual(JSON.parse(page.run({ do: 'click', on: 'e1' }) as string), [0.35, 0.2])
  const lastShown = [...first.matchAll(/^e(\d+) /gm)].at(-1)?.[1]
  assert.ok(lastShown)
  assert.throws(() => page.run({ do: '__bg_pointer', on: `e${Number(lastShown) + 1}` }), /No visible control/)
  const narrowed = page.run({ do: 'read', within: '#last-section' }) as string
  const lastRef = narrowed.match(/(e\d+) button "Item 199 /)?.[1]
  assert.ok(lastRef)
  assert.deepEqual(JSON.parse(page.run({ do: 'click', on: lastRef }) as string), [0.35, 0.2])
})

test('read masks password values and supports coordinate mouse actions and annotation overlay', () => {
  const page = fixture()
  page.password.value = 'top-secret-pw'
  const snapshot = page.run({ do: 'read' }) as string
  assert.doesNotMatch(snapshot, /top-secret-pw/)
  assert.match(snapshot, /password "Password" = "•••"/)

  // Coordinate click/rightclick/drag work directly in CSS viewport pixels.
  assert.deepEqual(JSON.parse(page.run({ do: 'click', x: 50, y: 25 }) as string), [0.5, 0.25])
  assert.deepEqual(JSON.parse(page.run({ do: 'rightclick', x: 20, y: 40 }) as string), [0.2, 0.4])
  assert.throws(() => page.run({ do: 'click', x: 150, y: 10 }), /outside the viewport/)
  assert.deepEqual(
    JSON.parse(page.run({ do: 'drag', x: 10, y: 20, toX: 80, toY: 60 }) as string),
    { native: true, start: [0.1, 0.2], end: [0.8, 0.6] },
  )

  // Annotation overlay attaches and cleans up cleanly.
  const legend = page.run({ do: '__annotate', show: true }) as string
  assert.match(legend, /e1 text "Title"/)
  assert.equal(page.overlays.size, 1)
  page.run({ do: '__annotate', show: false })
  assert.equal(page.overlays.size, 0)
})

test('1Password credential injection fills username, password, and OTP without returning any secret', () => {
  const page = fixture()
  const raw = page.run({
    do: '__fill_credentials',
    username: 'alice@example.org',
    password: 'super-secret-password',
    totp: '987654',
    submit: true,
  }) as string
  assert.doesNotMatch(raw, /alice@example\.org/)
  assert.doesNotMatch(raw, /super-secret-password/)
  assert.doesNotMatch(raw, /987654/)
  assert.deepEqual(JSON.parse(raw), {
    filled: ['username', 'password', 'totp'],
    submitted: true,
    needsOtp: false,
  })
  assert.equal(page.email.value, 'alice@example.org')
  assert.equal(page.password.value, 'super-secret-password')
  assert.equal(page.otp.value, '987654')
  assert.ok(page.events.includes('Sign In:click'))
})

test('drag starts on the source, drops on the destination, and ends on the source', () => {
  const page = fixture()
  page.run({ do: 'read' })
  page.run({ do: 'drag', on: 'Card', to: 'Done' })
  assert.deepEqual(
    page.events.filter(event => /:drag|:drop/.test(event)),
    ['Card:dragstart', 'Done:dragenter', 'Done:dragover', 'Done:drop', 'Card:dragend'],
  )
})

test('visual cursor overlay and incremental typing work cleanly without polluting read output', () => {
  const page = fixture()
  page.run({ do: 'read' })
  const moveMs = Number(page.run({ do: '__visual', mode: 'move', nx: 0.4, ny: 0.3 }))
  assert.ok(moveMs >= 20 && moveMs <= 240, `moveMs=${moveMs}`)
  page.run({ do: '__visual', mode: 'click', nx: 0.4, ny: 0.3 })
  assert.ok(page.overlays.has('__hobkin_canvas_visual_v1__'))
  assert.doesNotMatch(page.run({ do: 'read' }) as string, /Hobkin/)
  const prep = JSON.parse(page.run({ do: '__type_prepare', on: 'Title', replace: true }) as string)
  assert.equal(prep.instant, false)
  for (const ch of 'game') page.run({ do: '__type_chunk', text: ch })
  assert.equal(page.title.value, 'game')
  assert.ok(page.events.includes('Title:keydown'))
  assert.ok(page.events.includes('Title:keyup'))
  page.run({ do: '__visual', mode: 'clear' })
  assert.equal(page.overlays.has('__hobkin_canvas_visual_v1__'), false)
})

test('targeted typing does not focus or edit before the ordinary click and writes at the resulting selection', () => {
  const page = fixture()
  page.run({ do: 'read' })
  page.title.value = 'Hello world'
  const prep = JSON.parse(page.run({ do: '__type_prepare', on: 'Title', replace: false }) as string)
  assert.deepEqual(prep.point, [0.35, 0.2])
  assert.ok(!page.events.includes('Title:focus'))
  assert.throws(() => page.run({ do: '__type_start' }), /lost focus/)
  assert.equal(page.title.value, 'Hello world')
  page.run({ do: '__type_prepare', on: 'Title', replace: false })
  page.title.focus()
  page.title.selectionStart = 6
  page.title.selectionEnd = 11
  page.run({ do: '__type_start' })
  page.run({ do: '__type_chunk', text: 'there' })
  assert.equal(page.title.value, 'Hello there')
})

test('invalid or unfocused typing is rejected without refocusing or redirecting text', () => {
  const page = fixture()
  page.run({ do: 'read' })
  page.title.readOnly = true
  assert.throws(() => page.run({ do: '__type_prepare', on: 'Title', replace: false }), /read-only/)
  assert.deepEqual(page.events, [])
  assert.throws(() => page.run({ do: '__type_prepare', on: 'Sign In', replace: false }), /editable|No visible control/)
  assert.deepEqual(page.events, [])
  page.title.readOnly = false
  page.title.focus()
  page.run({ do: '__type_prepare', replace: false })
  page.run({ do: '__type_start' })
  page.email.focus()
  assert.throws(() => page.run({ do: '__type_chunk', text: 'x' }), /lost focus/)
  assert.equal(page.title.value, '')
  assert.equal(page.email.value, '')
  page.run({ do: '__type_prepare', replace: false })
  page.run({ do: '__type_start' })
  page.email.isConnected = false
  page.title.focus()
  assert.throws(() => page.run({ do: '__type_chunk', text: 'x' }), /lost focus/)
  assert.equal(page.title.value, '')
})

test('css clicks on un-interactive elements are rejected with clickable control candidates', () => {
  const page = fixture()
  page.run({ do: 'read' })
  assert.throws(
    () => page.run({ do: 'click', on: 'css:canvas' }),
    /not interactive[\s\S]*e1 text "Title"/,
  )
})

test('scrolled-off and sticky-header-covered controls never emit negative coordinates', () => {
  const url = 'https://www.google.com/search?q=hobkin'
  let scrollY = 1200
  let headerTop = -40
  let resultTop = 5
  let resultCentered = false
  const scrolled: string[] = []

  const stickyCover = { localName: 'header', contains: () => false }
  const searchBox = {
    localName: 'textarea',
    type: '',
    value: 'hobkin',
    isConnected: true,
    readOnly: false,
    disabled: false,
    getAttribute: (name: string) => (name === 'aria-label' ? 'Search' : name === 'role' ? 'combobox' : null),
    hasAttribute: () => false,
    getClientRects: () => [1],
    getBoundingClientRect: () => ({ left: 100, top: headerTop, right: 500, bottom: headerTop + 30, width: 400, height: 30 }),
    scrollIntoView: () => { scrolled.push('search') },
    closest: () => null,
    matches: (sel: string) => sel.startsWith('textarea,'),
    contains: () => false,
    getRootNode: () => ({ elementFromPoint: (_x: number, y: number) => (y >= 0 ? searchBox : null) }),
  }
  const resultLink = {
    localName: 'a',
    href: 'https://example.org/hobkin',
    protocol: 'https:',
    innerText: 'Hobkin Docs',
    textContent: 'Hobkin Docs',
    isConnected: true,
    getAttribute: () => null,
    hasAttribute: () => false,
    getClientRects: () => [1],
    getBoundingClientRect: () => ({ left: 100, top: resultTop, right: 400, bottom: resultTop + 20, width: 300, height: 20 }),
    scrollIntoView: (opts?: { block?: string }) => {
      scrolled.push(`result:${opts?.block ?? ''}`)
      if (opts?.block === 'center') {
        resultTop = 380
        resultCentered = true
      }
    },
    closest: () => null,
    matches: (sel: string) => sel === 'a[href]',
    contains: () => false,
    getRootNode: () => ({ elementFromPoint: () => (resultCentered ? resultLink : stickyCover) }),
  }
  const offscreenBtn = {
    localName: 'button',
    innerText: 'Offscreen',
    textContent: 'Offscreen',
    isConnected: true,
    getAttribute: () => null,
    hasAttribute: () => false,
    getClientRects: () => [1],
    getBoundingClientRect: () => ({ left: -500, top: -500, right: -450, bottom: -470, width: 50, height: 30 }),
    scrollIntoView: () => {},
    closest: () => null,
    matches: () => false,
    contains: () => false,
    getRootNode: () => ({ elementFromPoint: () => null }),
  }
  const crossOriginIframe = {
    localName: 'iframe',
    get contentDocument() { throw new Error('SecurityError: blocked cross-origin frame') },
  }

  const controls = [searchBox, resultLink, offscreenBtn]
  const document: Record<string, unknown> = {
    title: 'hobkin - Google Search',
    activeElement: crossOriginIframe,
    querySelector: (sel: string) => {
      if (sel.includes('[')) throw new SyntaxError('invalid selector')
      return null
    },
    querySelectorAll: (sel: string) => {
      if (sel === '[invalid') throw new SyntaxError('invalid selector')
      return sel === '*' ? [] : controls
    },
    getElementById: () => null,
    body: {
      querySelectorAll: (sel: string) => (sel === '*' ? [] : controls),
      innerText: 'Hobkin Docs',
    },
    documentElement: { scrollHeight: 2400 },
  }
  const win = {
    get scrollX() { return 0 },
    get scrollY() { return scrollY },
    scrollBy() {},
    scrollTo(_x: number, y: number) {
      scrollY = y
      if (y === 0) headerTop = 40
    },
  }
  const act = runInNewContext(`(${source})`, {
    document,
    window: win,
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    innerWidth: 1000,
    innerHeight: 800,
    location: new URL(url),
  })

  // Cross-origin activeElement iframe never breaks read.
  const readOut = act({ do: 'read' }, url) as string
  assert.match(readOut, /combobox "Search" = "hobkin"/)

  // Clicking Google's fixed header search box when scrolled down scrolls to top instead of emitting negative Y.
  const searchPoint = JSON.parse(act({ do: 'click', on: 'Search' }, url) as string) as [number, number]
  assert.ok(searchPoint[0] > 0 && searchPoint[0] < 1, `x=${searchPoint[0]}`)
  assert.ok(searchPoint[1] > 0 && searchPoint[1] < 1, `y=${searchPoint[1]}`)
  assert.equal(scrollY, 0)

  // Clicking a result covered by a sticky top header re-centers it before clicking.
  const resultPoint = JSON.parse(act({ do: 'click', on: 'Hobkin Docs' }, url) as string) as [number, number]
  assert.ok(scrolled.includes('result:center'))
  assert.ok(resultPoint[1] > 0.4 && resultPoint[1] < 0.6, `centered y=${resultPoint[1]}`)

  // Permanently off-screen controls raise a clear error instead of returning negative coordinates.
  assert.throws(() => act({ do: 'click', on: 'Offscreen' }, url), /outside the visible canvas/)

  // Invalid CSS selectors report a clear error instead of a raw parser exception.
  assert.throws(() => act({ do: 'click', on: 'css:[invalid' }, url), /Invalid CSS selector/)
  assert.throws(() => act({ do: 'read', within: '[invalid' }, url), /Invalid CSS selector/)
})
