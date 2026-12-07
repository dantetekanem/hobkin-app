import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

// Exercise the same interaction program embedded in the shell. Native input and the OS picker need a real Mac window.
const source = readFileSync(new URL('../../../src-tauri/src/browser/interact.js', import.meta.url), 'utf8')

function fixture() {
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
      scrollIntoView() {},
      closest: () => null,
      select() { this.value = '' },
      focus() { focused = this; document.activeElement = this },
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
  const allContext = [...controls, gameCanvas]

  const document: Record<string, unknown> = {
    title: 'Example Form',
    activeElement: null,
    querySelectorAll: (sel: string) => (sel === '*' ? [] : sel.includes('canvas') ? allContext : controls),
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
      focused.value += text
      return true
    },
    body: { querySelectorAll: (sel: string) => (sel === '*' ? [] : sel.includes('canvas') ? allContext : controls), innerText: 'Form body text' },
  }
  const act = runInNewContext(`(${source})`, {
    document,
    window: { scrollX: 0, scrollY: 0, scrollBy() {}, scrollTo() {} },
    getComputedStyle: (el: { style?: Record<string, string> }) => ({
      display: el.style?.display ?? 'block',
      visibility: el.style?.visibility ?? 'visible',
      opacity: el.style?.opacity ?? '1',
    }),
    innerWidth: 100,
    innerHeight: 100,
    location: new URL(url),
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
  page.run({ do: 'type', on: 'title', text: ' world' }) // case-insensitive label match
  assert.equal(page.title.value, 'Hello world')
  // Typing without `on` appends to the currently focused field.
  page.run({ do: 'type', text: '!' })
  assert.equal(page.title.value, 'Hello world!')
  page.run({ do: 'select', on: 'Status', option: 'Ready' })
  assert.equal(page.select.selectedIndex, 1)
  assert.deepEqual(page.events.filter((e) => e.startsWith('Status:')), ['Status:input', 'Status:change'])
  assert.deepEqual(JSON.parse(page.run({ do: 'upload', on: 'Files' }) as string), [0.35, 0.2])
  assert.throws(() => page.run({ do: 'upload', on: 'Title' }), /file input/)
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
