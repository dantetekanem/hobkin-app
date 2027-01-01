import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

// Exercise the same interaction program embedded in the shell. Native input and the OS picker need a real Mac window.
const source = readFileSync(new URL('../../../src-tauri/src/browser/interact.js', import.meta.url), 'utf8')

function fixture(extraButtonCount = 0) {
  const url = 'https://example.org/form'
  const location = new URL(url)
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
      setAttribute: (name: string, value: string) => { attrs[name] = value },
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
        if (selector.includes(':disabled')) return obj.disabled || (selector.includes('[aria-disabled=true]') && attrs['aria-disabled'] === 'true')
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
    location,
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
    location,
    run: (step: Record<string, unknown>, expected = url) => act(step, expected),
    field,
    document,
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

test('a same-document URL change declines a routine click on either side of the native URL snapshot', () => {
  for (const beforeSnapshot of [true, false]) {
    const page = fixture()
    const on = page.run({ do: 'read' }).match(/(e\d+) button "Sign In"/)?.[1]
    assert.ok(on)
    const click = { do: '__bg_pointer', kind: 'click', on, routine: true }
    page.location.search = '?house=1'
    const current = page.location.href
    assert.throws(() => page.run({ ...click, routine: false }), /page changed/)
    assert.throws(() => page.run({ ...click, on: 'e9999' }), /page changed/)
    assert.throws(() => page.run(click, 'https://other.example.org/'), /page changed/)
    assert.equal(page.run(click, beforeSnapshot ? current : undefined), 'routine:stale-click')
    assert.deepEqual(page.events, [])
    const fresh = page.run({ do: 'read' }, current).match(/(e\d+) button "Sign In"/)?.[1]
    assert.ok(fresh && fresh !== on)
    assert.throws(() => page.run(click, current))
    assert.equal(page.run({ ...click, on: fresh }, current), 'Clicked the canvas control.')
    assert.equal(page.events.filter(e => e === 'Sign In:click').length, 1)
    assert.throws(() => fixture().run(click, current), /page changed/)
  }
})

test('a full reload after a routine read declines the issued click before input and never recycles the old numbers', () => {
  for (const query of ['', '?house=1']) {
    const old = fixture()
    const read = { do: 'read', what: 'all', routine: true, readId: 'first', firstRef: 1 }
    const issued = JSON.parse(old.run(read)) as { text: string; ids: string[]; next: number }
    const on = issued.text.match(/(e\d+) button "Sign In"/)?.[1]
    assert.ok(on && issued.ids.includes(on))
    const click = { do: '__bg_pointer', kind: 'click', on, routine: true, readId: 'first' }
    for (const beforeSnapshot of [true, false]) {
      const replacement = fixture()
      replacement.location.search = query
      const current = replacement.location.href
      if (!beforeSnapshot) replacement.run({ do: 'read', routine: true, what: 'text' }, current)
      assert.equal(replacement.run(click, beforeSnapshot ? current : undefined), 'routine:stale-click')
      assert.deepEqual(replacement.events, [])
      const refreshed = JSON.parse(replacement.run({ ...read, readId: 'next', firstRef: issued.next }, current))
      const fresh = refreshed.text.match(/(e\d+) button "Sign In"/)?.[1]
      assert.ok(fresh && !issued.ids.includes(fresh))
      assert.throws(() => replacement.run({ ...click, readId: 'next' }, current))
      assert.equal(replacement.run({ ...click, on: fresh, readId: 'next' }, current), 'Clicked the canvas control.')
      assert.equal(replacement.events.filter(e => e === 'Sign In:click').length, 1)
    }
  }
})

function bannerPage(longPage = false) {
  const page = fixture()
  const backdrop = page.field('', 'div')
  let covered = true
  let hits = 0
  const dismiss = page.field('Dismiss', 'a', '', {
    nodeType: 1, href: `${page.location.href}#`, protocol: 'https:',
    getBoundingClientRect: () => ({ left: 80, right: 100, top: 90, bottom: 100, width: 20, height: 10 }),
    getRootNode: () => ({ elementFromPoint(x: number, y: number): unknown {
      hits++
      assert.deepEqual([x, y], [90, 95])
      return covered ? backdrop : dismiss
    } }),
  })
  const gotIt = page.field('Got It', 'button', '', { nodeType: 1, click() {
    page.events.push('Got It:click')
    covered = false
    alert.childNodes.length = 0
  } })
  const alert = { ...page.field('', 'div', '', { attrs: { role: 'alert' } }), nodeType: 1, childNodes: [gotIt] }
  const listings = longPage ? Array.from({ length: 80 }, () => ({ nodeType: 3, nodeValue: 'Listing '.repeat(40) })) : []
  page.document.body = page.field('', 'form', '', {
    nodeType: 1, childNodes: [dismiss, ...listings, alert],
    querySelectorAll: (query: string) => query.includes('[role=alert]') ? [alert] : [],
  })
  const read = (readId: string) => JSON.parse(page.run({
    do: 'read', what: 'all', routine: true, readId, firstRef: 1,
  })) as { text: string; ids: string[] }
  const click = (readId: string, on: string) => page.run({ do: '__bg_pointer', kind: 'click', on, routine: true, readId })
  return { page, dismiss, read, click, cover(value: boolean) { covered = value }, hits: () => hits }
}

test('a full routine read numbers the exposed dismissal, not the cookie link under a backdrop', () => {
  const { page, read, click, hits } = bannerPage()
  const first = read('first')
  assert.match(first.text, /- link "Dismiss" \[covered\]/)
  const promo = first.text.match(/(e\d+) button "Got It"/)?.[1]
  assert.ok(promo, first.text)
  assert.deepEqual(first.ids, [promo])
  assert.equal(hits(), 1)
  assert.equal(page.events.length, 0)
  assert.equal(click('first', promo), 'Clicked the canvas control.')
  const fresh = read('fresh')
  const cookie = fresh.text.match(/(e\d+) link "Dismiss"/)?.[1]
  assert.ok(cookie, fresh.text)
  assert.deepEqual(fresh.ids, [cookie])
  assert.equal(click('fresh', cookie), 'Clicked the canvas control.')
  assert.equal(hits(), 3, 'one hit test per read and one at dispatch')
  assert.deepEqual(page.events.filter(event => event.endsWith(':click')), ['Got It:click', 'Dismiss:click'])
})

test('a late-page alert remains reachable before truncation without acting as a modal', () => {
  const { page, read, click, cover } = bannerPage(true)
  cover(false)
  const first = read('first')
  assert.match(first.text, /truncated/)
  assert.match(first.text, /e\d+ button "Got It"/)
  const cookie = first.text.match(/(e\d+) link "Dismiss"/)?.[1]
  assert.ok(cookie)
  assert.equal(click('first', cookie), 'Clicked the canvas control.')
  assert.deepEqual(page.events.filter(event => event.endsWith(':click')), ['Dismiss:click'])
})

test('a late backdrop declines a previously exposed link before scrolling or input and retires all refs', () => {
  const { page, read, click, cover, hits } = bannerPage()
  cover(false)
  const first = read('first')
  assert.equal(first.ids.length, 2, 'an alert alone does not cover the page')
  const cookie = first.text.match(/(e\d+) link "Dismiss"/)?.[1]
  assert.ok(cookie, first.text)
  cover(true)
  assert.equal(click('first', cookie), 'routine:stale-click')
  assert.equal(hits(), 2)
  assert.deepEqual(page.events, [])
  const fresh = read('fresh')
  assert.match(fresh.text, /link "Dismiss" \[covered\]/)
  assert.ok(fresh.ids.every(id => !first.ids.includes(id)))
  assert.throws(() => click('fresh', cookie), /No visible control/)
  assert.deepEqual(page.events, [])
})

test('a missing hit or a scoped read cannot certify a declined click', () => {
  const { page, dismiss, read, click, cover } = bannerPage()
  cover(false)
  const first = read('first')
  const cookie = first.text.match(/(e\d+) link "Dismiss"/)?.[1]
  assert.ok(cookie)
  Object.assign(dismiss, { getRootNode: () => ({ elementFromPoint: () => null }) })
  assert.throws(() => click('first', cookie), /cannot be hit/)
  assert.deepEqual(page.events, [])
  const unknown = read('unknown')
  assert.ok(!unknown.ids.includes(cookie))
  assert.match(unknown.text, /link "Dismiss" \[hit unknown\]/)
  const next = bannerPage()
  next.cover(false)
  next.read('full')
  next.page.scopes.set('#form', { querySelectorAll: (query: string) => query === '*' ? [] : [next.dismiss] })
  const other = JSON.parse(next.page.run({ do: 'read', routine: true, what: 'all', within: '#form', readId: 'other', firstRef: 1 }))
  const on = other.text.match(/(e\d+) link "Dismiss"/)?.[1]
  assert.ok(on)
  next.cover(true)
  assert.throws(() => next.click('other', on), /covered/)
  assert.deepEqual(next.page.events, ['Dismiss:scroll'])
})

test('a covered-looking exception after input is never a pre-input receipt', () => {
  const { page, dismiss, cover, read, click } = bannerPage()
  cover(false)
  const cookie = read('first').text.match(/(e\d+) link "Dismiss"/)?.[1]
  assert.ok(cookie)
  dismiss.click = () => { throw Error('The control is covered. Nothing was clicked.') }
  assert.throws(() => click('first', cookie), /covered/)
  assert.ok(page.events.includes('Dismiss:pointerdown'))
})

test('a control that moved out of view cannot decline after scrolling it back into view', () => {
  const { dismiss, page, cover, read, click } = bannerPage()
  cover(false)
  const cookie = read('original').text.match(/(e\d+) link "Dismiss"/)?.[1]
  assert.ok(cookie)
  const onScreen = dismiss.getBoundingClientRect
  dismiss.getBoundingClientRect = () => ({ ...onScreen(), top: 190, bottom: 200 })
  dismiss.scrollIntoView = () => {
    page.events.push('scroll')
    dismiss.getBoundingClientRect = onScreen
    cover(true)
  }
  assert.throws(() => click('original', cookie), /covered/)
  assert.deepEqual(page.events, ['scroll'])
})

test('a routine click is declined before input when a carousel disables Next after the full read', () => {
  for (const native of [true, false]) {
    const page = fixture()
    const next = page.field('Next', 'button', '', { nodeType: 1 })
    const other = page.field('Another row', 'button', '', { nodeType: 1 })
    const position = { nodeType: 3, nodeValue: '1 of 2' }
    page.document.body = page.field('Recommendations', 'section', '', {
      nodeType: 1, childNodes: [position, next, other], querySelectorAll: () => [],
    })
    const read = (readId: string, firstRef: number) => JSON.parse(page.run({
      do: 'read', what: 'all', routine: true, readId, firstRef,
    })) as { text: string; ids: string[]; next: number }
    const click = (readId: string, on: string) => page.run({ do: '__bg_pointer', kind: 'click', on, routine: true, readId })
    const start = read('start', 1)
    const on = start.text.match(/(e\d+) button "Next"/)?.[1]
    assert.ok(on)
    assert.equal(click('start', on), 'Clicked the canvas control.')
    position.nodeValue = '2 of 2'
    const moving = read('moving', start.next)
    assert.match(moving.text, new RegExp(`${on} button "Next" \\[focused\\]`))
    const before = [...page.events]
    if (native) next.disabled = true
    else next.setAttribute('aria-disabled', 'true')
    assert.equal(click('moving', on), 'routine:stale-click')
    assert.deepEqual(page.events, before)

    const settled = read('settled', moving.next)
    assert.match(settled.text, /2 of 2/)
    assert.match(settled.text, /button "Next" \[disabled, focused\]/)
    assert.ok(settled.ids.every(id => !moving.ids.includes(id)))
    assert.throws(() => click('settled', on), /No visible control/)
    assert.throws(() => click('settled', settled.ids[0]!), /That control is disabled/)
    assert.deepEqual(page.events, before)
    assert.equal(click('settled', settled.ids[1]!), 'Clicked the canvas control.')
    assert.deepEqual(page.events.filter(event => event.endsWith(':click')), ['Next:click', 'Another row:click'])
  }
})

test('a disabled error stays terminal without evidence of a change on the issued full-read control', () => {
  const page = fixture()
  const read = { do: 'read', what: 'all', routine: true, readId: 'first', firstRef: 1 }
  const issued = JSON.parse(page.run(read))
  const on = issued.text.match(/(e\d+) button "Sign In"/)?.[1]
  assert.ok(on)
  const click = { do: '__bg_pointer', kind: 'click', on, routine: true, readId: 'first' }
  page.submitBtn.disabled = true
  for (const override of [{ routine: false }, { kind: 'hover' }, { readId: undefined }]) {
    assert.throws(() => page.run({ ...click, ...override }), /That control is disabled/)
  }
  page.submitBtn.setAttribute('aria-hidden', 'true')
  assert.throws(() => page.run(click), /That control is disabled/)
  page.submitBtn.setAttribute('aria-hidden', 'false')
  Object.assign(page.submitBtn, { parentElement: page.field('Blocked', 'section', '', { attrs: { inert: '' } }) })
  assert.throws(() => page.run(click), /That control is disabled/)
  page.submitBtn.disabled = false
  assert.throws(() => page.run(click), /That control is disabled/)
  assert.deepEqual(page.events, [])
})

test('a later control read replaces the enabled evidence even when the same number survives', () => {
  for (const update of [{ what: 'all' }, { what: 'elements' }, { what: 'all', within: '#form' }]) {
    const page = fixture()
    page.scopes.set('#form', { querySelectorAll: (selector: string) => selector === '*' ? [] : [page.submitBtn] })
    const read = { do: 'read', what: 'all', routine: true, readId: 'first', firstRef: 1 }
    const issued = JSON.parse(page.run(read))
    const on = issued.text.match(/(e\d+) button "Sign In"/)?.[1]
    assert.ok(on)
    page.submitBtn.disabled = update.what === 'all' && !update.within
    const latest = JSON.parse(page.run({ ...read, ...update, firstRef: issued.next, readId: 'latest' }))
    assert.ok(latest.ids.includes(on))
    page.submitBtn.disabled = true
    assert.throws(() => page.run({ do: '__bg_pointer', kind: 'click', on, routine: true, readId: 'latest' }), /That control is disabled/)
    assert.deepEqual(page.events, [])
  }
})

test('a disabled-looking exception after pointer input is never a pre-input receipt', () => {
  const page = fixture()
  const issued = JSON.parse(page.run({ do: 'read', what: 'all', routine: true, readId: 'first', firstRef: 1 }))
  const on = issued.text.match(/(e\d+) button "Sign In"/)?.[1]
  assert.ok(on)
  page.submitBtn.click = () => { throw Error('That control is disabled.') }
  assert.throws(() => page.run({ do: '__bg_pointer', kind: 'click', on, routine: true, readId: 'first' }), /That control is disabled/)
  assert.ok(page.events.includes('Sign In:pointerdown'))
})

test('routine reads bind only reported controls and a text read cannot refresh old numbers', () => {
  const page = fixture(300)
  const request = { do: 'read', routine: true, readId: 'initial', firstRef: 10 }
  const read = JSON.parse(page.run(request)) as { text: string; ids: string[]; next: number }
  assert.match(read.text, /more; pass/)
  assert.deepEqual(read.ids, [...read.text.matchAll(/^(e\d+) /gm)].map(m => m[1]))
  assert.equal(read.ids[0], 'e10')
  const on = read.text.match(/(e\d+) button "Sign In"/)?.[1]
  assert.ok(on)
  const latest = JSON.parse(page.run({ ...request, readId: 'latest', firstRef: read.next }))
  assert.ok(latest.ids.includes(on))
  page.location.search = '?house=1'
  const current = page.location.href
  assert.match(page.run({ ...request, what: 'text' }, current), /Form body text/)
  const click = { do: '__bg_pointer', kind: 'click', on, routine: true, readId: 'latest' }
  assert.equal(page.run(click, current), 'routine:stale-click')
  assert.deepEqual(page.events, [])
})

test('a fresh document is not a receipt without a native read binding, or across a site change', () => {
  const page = fixture()
  const click = { do: '__bg_pointer', kind: 'click', on: 'e2', routine: true, readId: 'first' }
  assert.throws(() => page.run({ ...click, readId: undefined }), /Read this canvas page/)
  assert.throws(() => page.run({ ...click, routine: false }), /Read this canvas page/)
  assert.throws(() => page.run({ ...click, kind: 'hover' }), /Read this canvas page/)
  page.location.hostname = 'elsewhere.example.org'
  assert.throws(() => page.run(click), /page changed/)
  assert.deepEqual(page.events, [])
})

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

interface MockStyle {
  display?: string
  visibility?: string
  opacity?: string
  cursor?: string
  pointerEvents?: string
  contentVisibility?: string
}

interface MockTextNode {
  nodeType: 3
  nodeValue: string
  parentElement: MockEl | null
}

interface MockShadowRoot {
  nodeType: 11
  host: MockEl
  childNodes: MockNode[]
  querySelectorAll(sel: string): MockEl[]
  getElementById(id: string): MockEl | null
  elementFromPoint(): MockEl | null
}

type MockNode = MockEl | MockTextNode

interface MockEl {
  nodeType: 1
  localName: string
  id: string
  type: string
  value: string
  open?: boolean
  isModal?: boolean
  isConnected: boolean
  readOnly: boolean
  disabled: boolean
  isContentEditable: boolean
  parentElement: MockEl | null
  ownerDocument: unknown
  childNodes: MockNode[]
  shadowRoot: MockShadowRoot | null
  assigned?: MockNode[]
  style: MockStyle
  rect: { left: number; top: number; right: number; bottom: number; width: number; height: number }
  innerText: string
  textContent: string
  attrs: Record<string, string>
  getAttribute(name: string): string | null
  hasAttribute(name: string): boolean
  getClientRects(): unknown[]
  getBoundingClientRect(): { left: number; top: number; right: number; bottom: number; width: number; height: number }
  checkVisibility(opts?: { checkOpacity?: boolean; checkVisibilityCSS?: boolean }): boolean
  matches(selector: string): boolean
  closest(selector: string): MockEl | null
  contains(other: unknown): boolean
  querySelectorAll(selector: string): MockEl[]
  getRootNode(): MockShadowRoot | { elementFromPoint(): MockEl | null; getElementById(id: string): MockEl | null }
  assignedNodes?(opts?: { flatten?: boolean }): MockNode[]
  assignedElements?(opts?: { flatten?: boolean }): MockEl[]
  scrollIntoView(): void
  focus(): void
  dispatchEvent(): boolean
}

function createTreeFixture(url: string) {
  const byId = new Map<string, MockEl>()
  let activeEl: MockEl | null = null
  const overlays = new Map<string, { id: string; children: unknown[]; style: Record<string, string>; setAttribute(): void; appendChild(c: unknown): void; remove(): void }>()

  function effectiveStyle(el: MockEl): Required<MockStyle> {
    let vis = el.style.visibility
    if (!vis) {
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (p.style.visibility) { vis = p.style.visibility; break }
      }
    }
    return {
      display: el.style.display ?? 'block',
      visibility: vis ?? 'visible',
      opacity: el.style.opacity ?? '1',
      cursor: el.style.cursor ?? 'auto',
      pointerEvents: el.style.pointerEvents ?? 'auto',
      contentVisibility: el.style.contentVisibility ?? 'visible',
    }
  }

  function matchSingle(el: MockEl, raw: string): boolean {
    const sel = raw.trim()
    if (!sel) return false
    if (sel === '*') return true
    if (sel === ':modal') return Boolean(el.isModal)
    if (sel === ':disabled') return el.disabled
    if (sel === 'a[href]') return el.localName === 'a' && 'href' in el.attrs
    if (sel === 'dialog[open]') return el.localName === 'dialog' && (Boolean(el.open) || 'open' in el.attrs)
    if (sel === 'input:not([type=hidden])') return el.localName === 'input' && el.type !== 'hidden'
    if (sel === '[tabindex]:not([tabindex="-1"])') return 'tabindex' in el.attrs && el.attrs.tabindex !== '-1'
    if (sel.startsWith('input:is(')) {
      return el.localName === 'input' && sel.includes(`[type=${el.type || 'text'}]`)
    }
    if (sel.startsWith('#')) return el.id === sel.slice(1)
    if (sel.startsWith('[') && sel.endsWith(']')) {
      const inner = sel.slice(1, -1)
      const eq = inner.indexOf('=')
      if (eq < 0) return inner in el.attrs
      const k = inner.slice(0, eq)
      const v = inner.slice(eq + 1).replace(/^"|"$/g, '')
      return el.attrs[k] === v
    }
    return el.localName === sel
  }

  function matchAny(el: MockEl, selector: string): boolean {
    return selector.split(',').some(part => matchSingle(el, part))
  }

  function descendants(root: { childNodes: MockNode[] }): MockEl[] {
    const out: MockEl[] = []
    const visit = (nodes: MockNode[]) => {
      for (const n of nodes) {
        if (n.nodeType === 1) {
          out.push(n)
          visit(n.childNodes)
        }
      }
    }
    visit(root.childNodes)
    return out
  }

  const docRoot = {
    elementFromPoint: (): MockEl | null => null,
    getElementById: (id: string) => byId.get(id) ?? null,
  }

  function el(
    localName: string,
    opts: {
      id?: string
      type?: string
      attrs?: Record<string, string>
      style?: MockStyle
      rect?: MockEl['rect']
      text?: string
      innerText?: string
      textContent?: string
      open?: boolean
      isModal?: boolean
      children?: MockNode[]
    } = {},
  ): MockEl {
    const attrs = { ...(opts.attrs ?? {}) }
    const children = opts.children ?? []
    const node: MockEl = {
      nodeType: 1,
      localName,
      id: opts.id ?? '',
      type: opts.type ?? (localName === 'input' ? 'text' : ''),
      value: '',
      open: opts.open,
      isModal: opts.isModal,
      isConnected: true,
      readOnly: false,
      disabled: false,
      isContentEditable: false,
      parentElement: null,
      ownerDocument: null,
      childNodes: [],
      shadowRoot: null,
      style: opts.style ?? {},
      rect: opts.rect ?? { left: 100, top: 100, right: 260, bottom: 136, width: 160, height: 36 },
      get innerText(): string {
        if (opts.innerText !== undefined) return opts.innerText
        if (opts.text !== undefined) return opts.text
        return node.childNodes
          .map(c => (c.nodeType === 3 ? c.nodeValue : c.innerText))
          .filter(Boolean)
          .join(' ')
      },
      get textContent(): string {
        if (opts.textContent !== undefined) return opts.textContent
        if (opts.text !== undefined) return opts.text
        return node.childNodes
          .map(c => (c.nodeType === 3 ? c.nodeValue : c.textContent))
          .filter(Boolean)
          .join(' ')
      },
      attrs,
      getAttribute: name => (name in attrs ? attrs[name]! : null),
      hasAttribute: name => name in attrs,
      getClientRects() {
        const st = effectiveStyle(node)
        if (st.display === 'none' || st.display === 'contents') return []
        for (let p = node.parentElement; p; p = p.parentElement) {
          if (effectiveStyle(p).display === 'none') return []
        }
        return [node.rect]
      },
      getBoundingClientRect: () => node.rect,
      checkVisibility(checkOpts) {
        if (!node.getClientRects().length) return false
        for (let cur: MockEl | null = node; cur; cur = cur.parentElement) {
          const st = effectiveStyle(cur)
          if (st.display === 'none' || st.contentVisibility === 'hidden') return false
          if (checkOpts?.checkOpacity && parseFloat(st.opacity) <= 0.01) return false
        }
        if (checkOpts?.checkVisibilityCSS) {
          const own = effectiveStyle(node).visibility
          if (own === 'hidden' || own === 'collapse') return false
        }
        return true
      },
      matches: selector => matchAny(node, selector),
      closest(selector) {
        for (let cur: MockEl | null = node; cur; cur = cur.parentElement) {
          if (matchAny(cur, selector)) return cur
        }
        return null
      },
      contains(other) {
        if (other === node) return true
        return descendants(node).includes(other as MockEl)
      },
      querySelectorAll: selector => descendants(node).filter(d => matchAny(d, selector)),
      getRootNode() {
        let cur: MockEl = node
        while (cur.parentElement) cur = cur.parentElement
        const sr = shadowOwners.get(cur)
        return sr ?? { ...docRoot, elementFromPoint: () => node }
      },
      scrollIntoView() {},
      focus() { activeEl = node },
      dispatchEvent: () => true,
    }
    if (node.id) byId.set(node.id, node)
    append(node, ...children)
    return node
  }

  const shadowOwners = new WeakMap<MockEl, MockShadowRoot>()

  function textNode(value: string): MockTextNode {
    return { nodeType: 3, nodeValue: value, parentElement: null }
  }

  function append(parent: MockEl | MockShadowRoot, ...children: MockNode[]): void {
    for (const child of children) {
      parent.childNodes.push(child)
      if (parent.nodeType === 1) {
        child.parentElement = parent
      } else if (child.nodeType === 1) {
        shadowOwners.set(child, parent)
      }
    }
  }

  function attachShadow(host: MockEl, children: MockNode[]): MockShadowRoot {
    const sr: MockShadowRoot = {
      nodeType: 11,
      host,
      childNodes: [],
      querySelectorAll: selector => descendants(sr).filter(d => matchAny(d, selector)),
      getElementById: id => descendants(sr).find(d => d.id === id) ?? null,
      elementFromPoint: () => null,
    }
    append(sr, ...children)
    const markRoot = (nodes: MockNode[]) => {
      for (const n of nodes) {
        if (n.nodeType === 1) {
          shadowOwners.set(n, sr)
          markRoot(n.childNodes)
        }
      }
    }
    markRoot(sr.childNodes)
    host.shadowRoot = sr
    return sr
  }

  function slot(assigned: MockNode[], name?: string): MockEl {
    const s = el('slot', {
      attrs: name ? { name } : {},
      style: { display: 'contents' },
      innerText: '',
      textContent: '',
    })
    s.assigned = assigned
    s.assignedNodes = () => assigned
    s.assignedElements = () => assigned.filter((n): n is MockEl => n.nodeType === 1)
    return s
  }

  const body = el('body', { id: 'body' })
  const document: Record<string, unknown> = {
    title: 'Cloud Console Fixture',
    get activeElement() { return activeEl },
    body,
    documentElement: {
      scrollHeight: 1600,
      appendChild(node: { id: string }) { overlays.set(node.id, node as never) },
    },
    getElementById: (id: string) => overlays.get(id) ?? byId.get(id) ?? null,
    querySelector: (sel: string) => descendants(body).find(d => matchAny(d, sel)) ?? null,
    querySelectorAll: (sel: string) => descendants(body).filter(d => matchAny(d, sel)),
    createElement: (tag: string) => ({
      tag, id: '', textContent: '', children: [] as unknown[], style: {} as Record<string, string>,
      setAttribute() {}, appendChild(c: unknown) { this.children.push(c) }, remove() { overlays.delete(this.id) },
    }),
  }

  const act = runInNewContext(`(${source})`, {
    document,
    window: { scrollX: 0, scrollY: 0, scrollBy() {}, scrollTo() {} },
    getComputedStyle: (target: MockEl) => effectiveStyle(target),
    innerWidth: 1280,
    innerHeight: 900,
    location: new URL(url),
    URL,
    Event,
    InputEvent: Event,
    KeyboardEvent: Event,
    MouseEvent: Event,
    PointerEvent: Event,
  })

  return {
    run: (step: Record<string, unknown>) => act(step, url),
    body,
    el,
    textNode,
    append,
    attachShadow,
    slot,
    overlays,
  }
}

test('Material 3 Angular modal dialog is never truncated behind aria-hidden background or dropped by display:contents, tabindex=0, or deep nesting', () => {
  const page = createTreeFixture('https://example.org/iam/settings')
  const bgButtons = Array.from({ length: 220 }, (_, i) =>
    page.el('button', { text: `Background Console Resource Item ${i} with long label` }),
  )
  const bgShutdown = page.el('button', { id: 'bg-shutdown', text: 'Shut down' })
  const appShell = page.el('pan-shell', {
    attrs: { 'aria-hidden': 'true' },
    children: [bgShutdown, ...bgButtons],
  })
  const hiddenEarlierDialog = page.el('div', {
    attrs: { role: 'dialog', 'aria-label': 'Hidden drawer' },
    style: { display: 'none' },
    children: [page.el('button', { text: 'Stale' })],
  })
  const focusTrapAnchor = page.el('div', {
    attrs: { tabindex: '0', 'aria-hidden': 'true' },
    text: '',
  })
  const dlgHeading = page.el('h2', { id: 'dlg-title-0', text: 'Shut down project' })
  const dlgCopy = page.el('p', { children: [page.textNode('Enter the project ID to shut down.')] })
  const projInput = page.el('input', {
    id: 'proj-input',
    type: 'text',
    attrs: { 'aria-label': 'Project ID' },
  })
  // Nest 28 wrappers deep to exceed the old depth > 24 cutoff.
  let deep: MockNode = page.el('div', { children: [dlgHeading, dlgCopy, projInput] })
  for (let i = 0; i < 28; i++) deep = page.el('div', { children: [deep] })

  const scrollContent = page.el('mat-dialog-content', {
    attrs: { tabindex: '0' },
    children: [deep],
  })
  const cancelBtn = page.el('button', { text: 'Cancel' })
  const shutdownBtn = page.el('button', {
    id: 'dlg-shutdown',
    text: 'Shut down',
    rect: { left: 600, top: 480, right: 720, bottom: 520, width: 120, height: 40 },
  })
  const wrapper = page.el('cfc-dialog-wrapper', {
    style: { display: 'contents' },
    children: [scrollContent, page.el('mat-dialog-actions', { children: [cancelBtn, shutdownBtn] })],
  })
  const modal = page.el('mat-dialog-container', {
    id: 'mat-mdc-dialog-0',
    attrs: { role: 'dialog', 'aria-modal': 'true', tabindex: '-1', 'aria-labelledby': 'dlg-title-0' },
    rect: { left: 400, top: 250, right: 880, bottom: 600, width: 480, height: 350 },
    children: [wrapper],
  })
  page.append(page.body, appShell, hiddenEarlierDialog, focusTrapAnchor, modal)

  const readOut = page.run({ do: 'read' }) as string
  assert.match(readOut, /dialog "Shut down project"/)
  assert.match(readOut, /text "Project ID"/)
  assert.match(readOut, /button "Cancel"/)
  assert.match(readOut, /button "Shut down"/)
  assert.doesNotMatch(readOut, /Background Console Resource Item/)

  const treeOut = page.run({ do: 'read', what: 'all' }) as string
  assert.match(treeOut, /- dialog "Shut down project"/)
  assert.match(treeOut, /Enter the project ID to shut down\./)
  assert.match(treeOut, /text "Project ID"/)
  assert.match(treeOut, /button "Shut down"/)

  // `within: "[role=dialog]"` skips the earlier display:none dialog and reads the open one.
  const withinOut = page.run({ do: 'read', within: '[role=dialog]' }) as string
  assert.match(withinOut, /button "Shut down"/)
  assert.doesNotMatch(withinOut, /Stale/)

  // Clicking by label resolves the modal button cleanly without colliding with the background "Shut down" button.
  const pt = JSON.parse(page.run({ do: 'click', on: 'Shut down' }) as string) as [number, number]
  assert.ok(pt[0] > 0.5 && pt[0] < 0.6, `expected dialog button x, got ${pt[0]}`)

  // Annotated screenshots badge the active modal's controls rather than 150 background buttons.
  const legend = page.run({ do: '__annotate', show: true }) as string
  assert.match(legend, /button "Shut down"/)
  assert.doesNotMatch(legend, /Background Console Resource Item/)
})

test('Material 3 Shadow DOM <md-dialog> recovers slotted button labels, dialog title, nested shadow inputs, and within:dialog', () => {
  const page = createTreeFixture('https://example.org/cloudshell')
  const bgBtn = page.el('button', { text: 'Background Action' })

  const headlineLight = page.el('div', { attrs: { slot: 'headline' }, text: 'Authorize Cloud Shell', children: [page.textNode('Authorize Cloud Shell')] })
  const descLight = page.el('p', { text: 'Allow Cloud Shell credentials.', children: [page.textNode('Allow Cloud Shell credentials.')] })

  const realInput = page.el('input', { id: 'reason-input', type: 'text', attrs: { 'aria-label': 'Reason' } })
  const innerField = page.el('md-outlined-field', { children: [realInput] })
  page.attachShadow(innerField, [page.slot([realInput])])
  const textField = page.el('md-outlined-text-field', {})
  page.attachShadow(textField, [innerField])
  const contentLight = page.el('div', { attrs: { slot: 'content' }, children: [descLight, textField] })

  const makeShadowButton = (label: string) => {
    const txt = page.textNode(label)
    const host = page.el('md-filled-button', { children: [txt] })
    // Mirror real WebKit: inner shadow <button> wrapping <slot> has empty innerText & textContent.
    const btn = page.el('button', { innerText: '', textContent: '', children: [page.slot([txt])] })
    page.attachShadow(host, [btn])
    return host
  }
  const cancelHost = makeShadowButton('Cancel')
  const authHost = makeShadowButton('Authorize')
  const actionsLight = page.el('div', { attrs: { slot: 'actions' }, children: [cancelHost, authHost] })

  const mdDialog = page.el('md-dialog', {
    id: 'm3-dlg',
    style: { display: 'contents' },
    children: [headlineLight, contentLight, actionsLight],
  })
  const styleEl = page.el('style', { text: 'dialog { border-radius: 28px; }' })
  const headlineWrap = page.el('div', { id: 'hl', innerText: '', textContent: '', children: [page.slot([headlineLight], 'headline')] })
  const scroller = page.el('div', { attrs: { tabindex: '0' }, children: [page.slot([contentLight], 'content')] })
  const actionsWrap = page.el('div', { children: [page.slot([actionsLight], 'actions')] })
  const shadowDialog = page.el('dialog', {
    id: 'inner-dlg',
    open: true,
    isModal: true,
    attrs: { open: '', 'aria-labelledby': 'hl' },
    children: [headlineWrap, scroller, actionsWrap],
  })
  page.attachShadow(mdDialog, [styleEl, shadowDialog])
  page.append(page.body, bgBtn, mdDialog)

  const readOut = page.run({ do: 'read' }) as string
  assert.match(readOut, /dialog "Authorize Cloud Shell"/)
  assert.match(readOut, /text "Reason"/)
  assert.match(readOut, /button "Cancel"/)
  assert.match(readOut, /button "Authorize"/)
  assert.doesNotMatch(readOut, /Background Action/)

  const treeOut = page.run({ do: 'read', what: 'all' }) as string
  assert.match(treeOut, /- dialog "Authorize Cloud Shell"/)
  assert.match(treeOut, /Allow Cloud Shell credentials\./)
  assert.match(treeOut, /text "Reason"/)
  assert.match(treeOut, /button "Authorize"/)

  const textOut = page.run({ do: 'read', what: 'text' }) as string
  assert.match(textOut, /Authorize Cloud Shell/)
  assert.match(textOut, /Allow Cloud Shell credentials\./)
  assert.doesNotMatch(textOut, /border-radius/)

  const withinOut = page.run({ do: 'read', within: 'dialog' }) as string
  assert.match(withinOut, /button "Authorize"/)
})

test('non-modal dialog under visibility:hidden wrapper is hoisted ahead of large page content and zero-area modal placeholders are ignored', () => {
  const page = createTreeFixture('https://example.org/nonmodal')
  const zeroAreaPlaceholder = page.el('div', {
    attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Collapsed placeholder' },
    rect: { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 },
  })
  const bgButtons = Array.from({ length: 220 }, (_, i) =>
    page.el('button', { text: `Page Nav Control ${i} descriptive padding label` }),
  )
  const visInner = page.el('div', {
    attrs: { role: 'dialog', 'aria-label': 'Verify Access' },
    style: { visibility: 'visible' },
    children: [page.el('button', { text: 'Continue Verification' })],
  })
  const visOuter = page.el('div', {
    style: { visibility: 'hidden' },
    children: [page.textNode('Hidden wrapper secret'), visInner],
  })
  page.append(page.body, zeroAreaPlaceholder, ...bgButtons, visOuter)

  const readOut = page.run({ do: 'read' }) as string
  assert.match(readOut, /dialog "Verify Access"/)
  assert.match(readOut, /button "Continue Verification"/)
  assert.doesNotMatch(readOut, /Collapsed placeholder/)

  const treeOut = page.run({ do: 'read', what: 'all' }) as string
  assert.match(treeOut, /- dialog "Verify Access"/)
  assert.match(treeOut, /button "Continue Verification"/)
  assert.doesNotMatch(treeOut, /Hidden wrapper secret/)
})

test('check/uncheck, multi-select, upload resolution, drag planning, screenshot geometry, and find-in-page work cleanly', () => {
  const page = fixture()
  const multiSelect = page.field('Tags', 'select', '', {
    multiple: true,
    options: [
      { value: 'red', label: 'Red', index: 0, selected: false, disabled: false, closest: () => null },
      { value: 'blue', label: 'Blue', index: 1, selected: false, disabled: false, closest: () => null },
      { value: 'green', label: 'Green', index: 2, selected: true, disabled: false, closest: () => null },
    ],
  })
  const radio = page.field('Express', 'input', 'radio', { checked: true })
  const hiddenFile = page.field('Resume File', 'input', 'file', {
    multiple: true,
    style: { display: 'none' },
    getClientRects: () => [],
    setAttribute(k: string, v: string) { (this.attrs as Record<string, string>)[k] = v },
    attrs: { 'aria-label': 'Resume File', id: 'resume-input' },
  })
  const uploadBtn = page.field('Upload Resume', 'button')
  const slider = page.field('Volume', 'input', 'range')
  page.scopes.set('#rich', {
    querySelectorAll: (q: string) => (q === '*' ? [] : q === 'input[type=file]' ? [hiddenFile] : [multiSelect, radio, uploadBtn, slider]),
  })

  // check / uncheck idempotency + radio uncheck refusal
  page.run({ do: 'read' })
  const alreadyChecked = JSON.parse(page.run({ do: 'check', on: 'Agree' }) as string)
  assert.equal(alreadyChecked.already, true)
  const uncheckPlan = JSON.parse(page.run({ do: 'uncheck', on: 'Agree' }) as string)
  assert.equal(uncheckPlan.already, false)
  assert.deepEqual(uncheckPlan.point, [0.35, 0.2])

  // Read scoped region containing multi-select, radio, upload button, and range slider
  const richRead = page.run({ do: 'read', within: '#rich' }) as string
  const expressRef = richRead.match(/(e\d+) radio "Express"/)?.[1]
  const tagsRef = richRead.match(/(e\d+) combobox "Tags"/)?.[1]
  const uploadBtnRef = richRead.match(/(e\d+) button "Upload Resume"/)?.[1]
  assert.ok(expressRef, richRead)
  assert.ok(tagsRef, richRead)
  assert.ok(uploadBtnRef, richRead)
  assert.throws(() => page.run({ do: 'uncheck', on: expressRef }), /Radio buttons/)
  assert.equal(page.run({ do: 'select', on: tagsRef, options: ['Red', 'Blue'] }), 'Selected 2 options.')
  assert.deepEqual(
    (multiSelect.options as unknown as Array<{ selected: boolean }>).map((o) => o.selected),
    [true, true, false],
  )
  const uploadBtnPlan = JSON.parse(page.run({ do: '__upload_resolve', on: uploadBtnRef, token: 'tok-btn' }) as string)
  assert.equal(uploadBtnPlan.kind, 'button')
  assert.deepEqual(uploadBtnPlan.point, [0.35, 0.2])

  // Multi-select rejected on single <select>
  page.run({ do: 'read' })
  assert.throws(() => page.run({ do: 'select', on: 'Status', options: ['Ready', 'Done'] }), /multiple/)

  // Drag planning chooses html5 for draggable elements and native for offset/non-draggable drags
  const html5Plan = JSON.parse(page.run({
    do: 'drag', on: 'Card', to: 'Done',
  }) ? page.run({
    do: '__drag_plan', on: 'Card', to: 'Done', position: 'bottom', mode: 'auto', fromToken: 't1', toToken: 't2',
  }) as string : '{}')
  assert.equal(html5Plan.mode, 'html5')
  assert.equal(html5Plan.steps, 14)
  assert.ok(html5Plan.endPx[1] > html5Plan.startPx[1], 'bottom drop position targets lower edge')

  const offsetPlan = JSON.parse(page.run({
    do: '__drag_plan', on: 'Title', dx: 40, dy: 10, steps: 20, mode: 'auto',
  }) as string)
  assert.equal(offsetPlan.mode, 'native')
  assert.equal(offsetPlan.steps, 20)
  assert.equal(offsetPlan.endPx[0], offsetPlan.startPx[0] + 40)

  // Screenshot geometry and find-in-page counter
  const elemRect = JSON.parse(page.run({ do: '__element_rect', on: 'Title' }) as string)
  assert.deepEqual(elemRect, { x: 10, y: 10, width: 50, height: 20 })
  const metrics = JSON.parse(page.run({ do: '__screenshot_metrics' }) as string)
  assert.equal(metrics.vw, 100)
  assert.equal(metrics.vh, 100)
  assert.equal(metrics.scrollHeight, 500)
  const found = JSON.parse(page.run({ do: '__find_count', text: 'form' }) as string)
  assert.equal(found.count, 1)
  const foundSensitive = JSON.parse(page.run({ do: '__find_count', text: 'form', caseSensitive: true }) as string)
  assert.equal(foundSensitive.count, 0)
  const cleared = JSON.parse(page.run({ do: '__find_count', clear: true }) as string)
  assert.equal(cleared.cleared, true)
})

test('page_transfer.js attaches files, intercepts detached file inputs and showOpenFilePicker, drops files, pastes, and runs page-world HTML5 drag', async () => {
  const transferSource = readFileSync(new URL('../../../src-tauri/src/browser/page_transfer.js', import.meta.url), 'utf8')
  const url = 'https://example.org/upload'
  const events: Array<{ target: string; type: string; files?: string[]; text?: string }> = []

  class FakeFile {
    name: string
    type: string
    lastModified: number
    size: number
    webkitRelativePath = ''
    constructor(parts: Uint8Array[], name: string, opts: { type?: string; lastModified?: number } = {}) {
      this.name = name
      this.type = opts.type ?? ''
      this.lastModified = opts.lastModified ?? 0
      this.size = parts.reduce((sum, p) => sum + p.byteLength, 0)
    }
  }
  class FakeDataTransfer {
    private store: FakeFile[] = []
    private textData = new Map<string, string>()
    dropEffect = 'none'
    effectAllowed = 'none'
    items = { add: (file: FakeFile) => { this.store.push(file) } }
    get files() { return this.store }
    setData(type: string, val: string) { this.textData.set(type, val) }
    getData(type: string) { return this.textData.get(type) ?? '' }
  }
  class FakeEvent {
    type: string
    dataTransfer?: FakeDataTransfer
    clipboardData?: FakeDataTransfer
    constructor(type: string, init: { dataTransfer?: FakeDataTransfer; clipboardData?: FakeDataTransfer } = {}) {
      this.type = type
      this.dataTransfer = init.dataTransfer
      this.clipboardData = init.clipboardData
    }
  }
  class FakeInput {
    localName = 'input'
    type = 'file'
    multiple = true
    files: FakeFile[] = []
    attrs: Record<string, string> = {}
    setAttribute(k: string, v: string) { this.attrs[k] = v }
    removeAttribute(k: string) { delete this.attrs[k] }
    hasAttribute(k: string) { return k in this.attrs }
    dispatchEvent(evt: FakeEvent) {
      events.push({ target: 'input', type: evt.type, files: this.files.map(f => f.name) })
      return true
    }
    click() { events.push({ target: 'input', type: 'native-click' }) }
  }

  const fileInput = new FakeInput()
  fileInput.setAttribute('data-hobkin-xfer', 'tok-input')
  const dropZone = {
    localName: 'div',
    attrs: { 'data-hobkin-xfer': 'tok-drop' } as Record<string, string>,
    removeAttribute(k: string) { delete this.attrs[k] },
    getBoundingClientRect: () => ({ left: 20, top: 30, width: 100, height: 60 }),
    dispatchEvent(evt: FakeEvent) {
      events.push({ target: 'dropzone', type: evt.type, files: evt.dataTransfer?.files.map(f => f.name) })
      return true
    },
  }
  const editor = {
    localName: 'textarea',
    value: '',
    readOnly: false,
    disabled: false,
    selectionStart: 0,
    selectionEnd: 0,
    attrs: { 'data-hobkin-xfer': 'tok-paste' } as Record<string, string>,
    removeAttribute(k: string) { delete this.attrs[k] },
    focus() {},
    dispatchEvent(evt: FakeEvent) {
      events.push({
        target: 'editor',
        type: evt.type,
        files: evt.clipboardData?.files.map(f => f.name),
        text: evt.clipboardData?.getData('text/plain'),
      })
      return true
    },
  }
  const card = {
    localName: 'div',
    attrs: { 'data-hobkin-xfer': 'tok-from' } as Record<string, string>,
    removeAttribute(k: string) { delete this.attrs[k] },
    dispatchEvent(evt: FakeEvent) {
      events.push({ target: 'card', type: evt.type })
      return true
    },
  }
  const col = {
    localName: 'div',
    attrs: { 'data-hobkin-xfer': 'tok-to' } as Record<string, string>,
    removeAttribute(k: string) { delete this.attrs[k] },
    dispatchEvent(evt: FakeEvent) {
      events.push({ target: 'col', type: evt.type })
      return true
    },
  }

  const byToken: Record<string, unknown> = {
    'tok-input': fileInput,
    'tok-drop': dropZone,
    'tok-paste': editor,
    'tok-from': card,
    'tok-to': col,
  }
  const win: Record<string, unknown> = {}
  const ctx = {
    window: win,
    location: new URL(url),
    atob: (b64: string) => Buffer.from(b64, 'base64').toString('binary'),
    Uint8Array,
    File: FakeFile,
    DataTransfer: FakeDataTransfer,
    Event: FakeEvent,
    DragEvent: FakeEvent,
    ClipboardEvent: FakeEvent,
    MouseEvent: FakeEvent,
    PointerEvent: FakeEvent,
    HTMLInputElement: FakeInput,
    HTMLTextAreaElement: class {},
    setTimeout,
    clearTimeout,
    document: {
      activeElement: editor,
      body: col,
      querySelector: (sel: string) => {
        const m = /\[data-hobkin-xfer="([^"]+)"\]/.exec(sel)
        return m ? (byToken[m[1]!] ?? null) : null
      },
      querySelectorAll: () => [],
      elementFromPoint: () => col,
      execCommand: (_cmd: string, _ui: boolean, text: string) => {
        editor.value += text
        return true
      },
    },
  }
  const runTransfer = runInNewContext(`(${transferSource})`, ctx)

  const sampleFiles = [
    { name: 'resume.pdf', relativePath: 'docs/resume.pdf', mime: 'application/pdf', size: 3, lastModifiedMs: 1000, base64: 'JVBE' },
  ]

  // 1. Direct attach_input populates input.files with webkitRelativePath and cleans token
  const attachOut = JSON.parse(runTransfer({ op: 'attach_input', token: 'tok-input', files: sampleFiles }, url) as string)
  assert.deepEqual(attachOut, { attached: 1, names: ['resume.pdf'] })
  assert.equal(fileInput.files.length, 1)
  assert.equal(fileInput.files[0]!.webkitRelativePath, 'docs/resume.pdf')
  assert.equal('data-hobkin-xfer' in fileInput.attrs, false)

  // 2. arm_picker intercepts detached JS-created input.click() and restores cleanly
  runTransfer({ op: 'arm_picker', files: sampleFiles }, url)
  const detached = new FakeInput()
  detached.click()
  assert.equal(detached.files.length, 1)
  assert.equal(detached.files[0]!.name, 'resume.pdf')
  const disarmAfterClick = JSON.parse(runTransfer({ op: 'disarm_picker' }, url) as string)
  assert.deepEqual(disarmAfterClick, { consumed: 1, names: ['resume.pdf'] })

  // 3. arm_picker intercepts window.showOpenFilePicker() and reports consumption on disarm
  runTransfer({ op: 'arm_picker', files: sampleFiles }, url)
  const handles = await (win.showOpenFilePicker as (opts?: { multiple?: boolean }) => Promise<Array<{ name: string; getFile(): Promise<FakeFile> }>>)({ multiple: true })
  assert.equal(handles.length, 1)
  assert.equal((await handles[0]!.getFile()).name, 'resume.pdf')
  const disarmAfterFsApi = JSON.parse(runTransfer({ op: 'disarm_picker' }, url) as string)
  assert.deepEqual(disarmAfterFsApi, { consumed: 1, names: ['resume.pdf'] })

  // 4. drop_files dispatches dragenter -> dragover -> drop with real File objects
  events.length = 0
  const dropOut = JSON.parse(runTransfer({ op: 'drop_files', token: 'tok-drop', x: 50, y: 50, files: sampleFiles }, url) as string)
  assert.deepEqual(dropOut, { dropped: 1, names: ['resume.pdf'] })
  assert.deepEqual(events.map(e => `${e.target}:${e.type}`), ['dropzone:dragenter', 'dropzone:dragover', 'dropzone:dragover', 'dropzone:drop'])
  assert.deepEqual(events[3]!.files, ['resume.pdf'])

  // 5. paste dispatches ClipboardEvent with text and inserts via execCommand
  events.length = 0
  const pasteOut = JSON.parse(runTransfer({ op: 'paste', token: 'tok-paste', text: 'hello paste', files: [] }, url) as string)
  assert.equal(pasteOut.pastedText, true)
  assert.equal(editor.value, 'hello paste')
  assert.equal(events[0]!.text, 'hello paste')

  // 6. html5_drag dispatches full dragstart -> drag -> dragenter -> dragover -> drop -> dragend sequence
  events.length = 0
  const dragRes = runTransfer({
    op: 'html5_drag', fromToken: 'tok-from', toToken: 'tok-to',
    startX: 10, startY: 10, endX: 80, endY: 60, steps: 3,
  }, url) as string
  assert.match(dragRes, /drag and drop/)
  const dragTypes = events.map(e => `${e.target}:${e.type}`)
  assert.ok(dragTypes.includes('card:dragstart'))
  assert.ok(dragTypes.includes('card:drag'))
  assert.ok(dragTypes.includes('col:dragenter'))
  assert.ok(dragTypes.includes('col:dragover'))
  assert.ok(dragTypes.includes('col:drop'))
  assert.ok(dragTypes.includes('card:dragend'))
})
