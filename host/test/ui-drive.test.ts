import assert from 'node:assert/strict'
import { once } from 'node:events'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { WebSocket } from 'ws'
import { isUiDriveAction, isUiDriveView, type UiDriveRequest, type UiDriveView } from '#shared/protocol/ui-drive.ts'
import { APP_ORIGIN, createToken, DEV_UI_ORIGIN } from '../src/access.ts'
import { writeHostFile, type HostAddress } from '../src/host-file.ts'
import { listen } from '../src/server.ts'
import { UiDrive } from '../src/ui-drive.ts'
import { uiDriveHttp } from '../src/ui-drive-http.ts'

const view: UiDriveView = { screen: 'work', revision: 3, visible: true, focus: 'stage', overlay: null, selection: null }
const open = { v: 1, action: { kind: 'open', screen: 'work' } }

/** Real HTTP, socket admission and host-file credentials. No runtime, plugins or desktop are started. */
async function fixture(t: TestContext, timeoutMs = 5000, inputTimeoutMs = 2000) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'ui-drive-')))
  const home = join(temp, 'chosen home')
  mkdirSync(home)
  const root = join(temp, 'workspace-alias')
  symlinkSync(home, root)
  let epoch: string | null = 'first-owner'
  const integrations = new Set(['fixture'])
  const descriptors = [{id:'one',label:'Twin',role:'tab' as const},{id:'two',label:'Twin',role:'tab' as const},{id:'private',label:'Private',role:'private-input' as const}]
  let reviewedLifetime = new AbortController()
  const drive = new UiDrive({ root, spotlightScreenLifetime:(id,screen)=>id==='fixture'&&screen==='fixture.one'&&integrations.has(id)?reviewedLifetime.signal:undefined, reviewedScreenLifetime:(id,screen)=>id==='fixture' && screen==='fixture.one' && integrations.has(id) ? reviewedLifetime.signal : undefined, captureEpoch: () => epoch, integrationActive: id => integrations.has(id), reviewedControls:(id,screen)=>id==='fixture' && screen==='fixture.one' ? descriptors : undefined, timeoutMs })
  const token = createToken()
  const server = await listen({ port: 0, token, origins: [APP_ORIGIN], dev: false, serve: uiDriveHttp(token, drive, inputTimeoutMs), onConnection: (socket, request) => {
    drive.open(socket, request.url)
    socket.on('message', data => drive.receipt(socket, JSON.parse(String(data)), data))
  } })
  writeHostFile(root, { pid: process.pid, token, port: server.port })
  drive.pinHome()
  const address = JSON.parse(readFileSync(join(root, 'client', 'host.json'), 'utf8')) as HostAddress
  const sockets: WebSocket[] = []
  t.after(async () => {
    drive.close()
    for (const socket of sockets) socket.terminate()
    await server.close()
    rmSync(temp, { recursive: true, force: true })
  })
  const window = async (path = '/?ui=1', origin: string = APP_ORIGIN) => {
    const url = new URL(path, `ws://127.0.0.1:${address.port}`)
    url.searchParams.set('token', address.token)
    const socket = new WebSocket(url, { origin })
    sockets.push(socket)
    await once(socket, 'open')
    return socket
  }
  const post = async (body: unknown = open, headers: Record<string, string> = {}, selected = root) => {
    const target = JSON.parse(readFileSync(join(selected, 'client', 'host.json'), 'utf8')) as HostAddress
    const response = await fetch(`http://127.0.0.1:${target.port}/ui/run`, { method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${target.token}`, 'x-hobkin-home': encodeURIComponent(realpathSync(selected)), ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body), signal: AbortSignal.timeout(2500),
    })
    assert.equal(response.headers.get('access-control-allow-origin'), null)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return { status: response.status, result: await response.json() }
  }
  return { home, root, address, window, post, integrations, replaceReviewedPart:()=>{reviewedLifetime.abort(); reviewedLifetime=new AbortController()}, changeOwner: (next: string | null) => { epoch = next } }
}

async function requested(socket: WebSocket) {
  const [bytes] = await once(socket, 'message', { signal: AbortSignal.timeout(1500) })
  const request = JSON.parse(String(bytes)) as UiDriveRequest
  assert.deepEqual(Object.keys(request).sort(), ['action', 'expiresAt', 'home', 'id', 'type', 'windowId'])
  assert.ok(Number.isSafeInteger(request.expiresAt))
  assert.equal(request.type, 'ui-request')
  return request
}

const answer = (socket: WebSocket, id: string, receipt: object = { ok: true, view }) => socket.send(JSON.stringify({ type: 'ui-receipt', id, ...receipt }))

test('only the admitted, opted-in regular window receives the request; success needs its matching receipt', async t => {
  const f = await fixture(t)
  await assert.rejects(f.window('/?ui=1', 'https://elsewhere.invalid'), /403/)
  const others = await Promise.all(['/', '/voice?ui=1', '/browser?ui=1', '/?ui=0', '/?ui=1&ui=1'].map(path => f.window(path)))
  let overheard = 0
  for (const other of others) other.on('message', () => { overheard++ })
  assert.equal((await f.post()).result.error.code, 'no-window')
  const socket = await f.window()
  const next = requested(socket)
  const started = Date.now()
  const opened = f.post()
  const request = await next
  assert.ok(request.expiresAt >= started + 5000 && request.expiresAt <= Date.now() + 5000)
  assert.deepEqual(request.action, open.action)
  assert.equal(request.home, f.root, 'the WS request uses the home in hello, including its spelling')
  answer(others[0]!, request.id, { ok: true, view: { ...view, revision: 20 } })
  answer(socket, 'expired-id', { ok: true, view: { ...view, revision: 80 } })
  assert.equal((await f.post()).result.error.code, 'unavailable', 'a second action is not queued')
  answer(socket, request.id)
  assert.deepEqual(await opened, { status: 200, result: { ok: true, home: f.home, windowId: request.windowId, view } })
  assert.equal(overheard, 0)
})

test('origin, credentials, copied host addresses, oversized bodies and unknown operations fail before dispatch', async t => {
  const f = await fixture(t)
  const socket = await f.window()
  let sent = 0
  socket.on('message', () => { sent++ })
  const copied = join(f.root, '..', 'copied-workspace')
  mkdirSync(join(copied, 'client'), { recursive: true })
  copyFileSync(join(f.home, 'client', 'host.json'), join(copied, 'client', 'host.json'))
  assert.equal((await f.post(open, {}, copied)).result.error.code, 'stale')
  for (const [headers, status] of [
    [{ authorization: 'Bearer fixture-foreign-token' }, 401], [{ origin: APP_ORIGIN }, 403], [{ origin: 'null' }, 403],
    [{ 'x-hobkin-home': '' }, 409], [{ 'x-hobkin-home': encodeURIComponent(`${f.home}-foreign`) }, 409],
  ] as const) {
    const result = await f.post(open, headers as Record<string, string>)
    assert.equal(result.status, status)
    assert.equal(result.result.ok, false)
    assert.ok(!JSON.stringify(result.result).includes(f.home))
  }
  for (const body of ['not json', null, { v: 2, action: { kind: 'state' } }, { ...open, home: f.root },
    ...[{ kind: 'state', name: 'command' }, { kind: 'click' }, { kind: 'click', ref: '' }, { kind: 'click', ref: 'bad\n' }, { kind: 'click', ref: 'x'.repeat(257) }, { kind: 'click', ref: 'a', screen: 'home' }, { kind: 'open', screen: 'private-info' },
      { kind: 'read', within: 'secret\n\t' }, { kind: 'read', within: 'r'.repeat(257) }].map(action => ({ v: 1, action }))]) {
    const { status, result } = await f.post(body)
    assert.equal(status, 400)
    assert.equal(result.error.code, 'invalid')
    assert.ok(!JSON.stringify(result).includes('private-info'))
  }
  assert.equal((await f.post('x'.repeat(65_536))).status, 413)
  assert.equal(sent, 0)
})

test('shell action grammar is closed, exact and bounded', async t => {
  const f = await fixture(t)
  const socket = await f.window()
  let sent = 0
  socket.on('message', () => { sent++ })
  const shell = (op: string, fields = {}) => ({ kind: 'shell', op, ...fields })
  for (const action of [
    shell('menu-list'), shell('menu-open', { id: 'screen-menu' }), shell('menu-choose', { ref: 'r1' }), shell('menu-close'),
    shell('back'), shell('forward'), shell('trail'), shell('leave'), shell('spotlight'), shell('focus', { pane: 'dock' }),
    shell('search', { text: '' }), shell('search', { text: 'x'.repeat(256) }),
    shell('open-target', { target: 'agent', id: 'agent.123' }), shell('open-target', { target: 'work' }),
    shell('choose', { ref: 'r1', value: 'open' }), shell('type', { ref: 'r1', text: 'search text' }),
    shell('press', { ref: 'r1', key: 'Escape' }), shell('scroll', { ref: 'r1', direction: 'down' }),
    shell('hover', { ref: 'r1' }), shell('drag', { from: 'r1', to: 'r2' }),
  ]) assert.equal(isUiDriveAction(action), true, JSON.stringify(action))
  for (const action of [
    shell('exec', { command: 'anything' }), shell('menu-list', { id: 'unexpected' }), shell('menu-open', { id: 'x'.repeat(129) }),
    shell('open-target', { target: 'agent' }), shell('open-target', { target: 'work', id: 'unrelated' }), shell('open-target', { target: 'https://example.invalid' }),
    shell('open-target', { target: 'agent', id: 'a/b' }), shell('focus', { pane: 'global' }), shell('press', { key: 'Escape' }),
    shell('press', { ref: 'r', key: 'Meta+Q' }), shell('type', { ref: 'r', text: 'a\nb' }),
    shell('type', { ref: 'r', text: '\u0000' }), shell('search', { text: 'x'.repeat(257) }),
    shell('hover', { selector: '#some-id' }), shell('choose', { ref: 'r', value: 'x'.repeat(129) }),
    shell('scroll', { ref: 'r', direction: '100px' }), shell('drag', { from: 'r', to: 'r' }),
  ]) {
    assert.equal(isUiDriveAction(action), false, JSON.stringify(action))
    assert.equal((await f.post({ v: 1, action })).result.error.code, 'invalid')
  }
  assert.equal(sent, 0)
})

test('shell projections validate only reviewed visible surfaces and exact observed destinations', async t => {
  const f = await fixture(t)
  const socket = await f.window()
  const shell = (op: string, fields = {}) => ({ kind: 'shell', op, ...fields })
  const controls = [{ ref: 'r1', role: 'button', label: 'Home', disabled: false, gestures: ['choose'] }]
  const menu = { ...view, surface: 'menu', menu: 'screens', controls }
  const spotlight = { ...view, surface: 'spotlight', overlay: 'spotlight', controls }
  const trail = [{ screen: 'work', selection: null }]
  const run = async (action: object, observed: object, code?: string) => {
    const next = requested(socket)
    const pending = f.post({ v: 1, action })
    const request = await next
    assert.deepEqual(request.action, action)
    answer(socket, request.id, { ok: true, view: observed })
    const { result } = await pending
    if (code) assert.equal(result.error?.code, code, JSON.stringify({ action, observed, result }))
    else assert.deepEqual(result.view, observed, JSON.stringify({ action, result }))
  }
  await run(shell('menu-list'), { ...view, menus: [{ id: 'screens', label: 'Screens' }] })
  await run(shell('menu-list'), view, 'invalid')
  await run(shell('menu-open', { id: 'screens' }), menu)
  await run(shell('menu-open', { id: 'dock' }), menu, 'stale')
  await run(shell('menu-open', { id: 'screens' }), { ...menu, overlay: 'approval' }, 'invalid')
  await run({ kind: 'read' }, spotlight)
  await run({ kind: 'read' }, { ...view, overlay: 'approval', controls }, 'unavailable')
  await run(shell('search', { text: 'home' }), { ...spotlight, effect: 'search' })
  await run(shell('search', { text: 'home' }), spotlight, 'stale')
  await run(shell('type', { ref: 'r1', text: 'home' }), { ...spotlight, effect: 'type' })
  await run(shell('choose', { ref: 'r1', value: 'open' }), { ...view, effect: 'choose' })
  const select = shell('choose', {ref:'r1',value:'select'})
  const selected = {...view,screen:'reports',selection:'report-selection-token',effect:'text-select'}
  await run(select,selected)
  await run(select,{...selected,screen:'work'},'invalid')
  await run(select,{...selected,overlay:'dialog'},'invalid')
  await run(select,{...selected,effect:'choose'},'unavailable')
  await run(select,{...selected,effect:'choose',controlStates:[{id:'reports-kind-all',enabled:true,checked:true}]})
  await run(shell('choose',{ref:'r1',value:'open'}),selected,'invalid')
  await run(shell('press', { ref: 'r1', key: 'Enter' }), { ...view, controls, effect: 'press' })
  await run(shell('press', { ref: 'r1', key: 'ArrowDown' }), { ...spotlight, effect: 'press' })
  await run(shell('scroll', { ref: 'r1', direction: 'down' }), { ...view, screen:'review', controls, effect:'scroll' })
  await run(shell('drag', { from:'r1', to:'r2' }), { ...view, screen:'agent', controls, effect:'drag' })
  await run(shell('drag', { from:'r1', to:'r2' }), { ...view, controls, effect:'drag' }, 'unavailable')
  const context = {...view, surface:'context-menu', overlay:'menu', overlayStack:['menu','submenu'], menu:'context', controls}
  await run(shell('context-open',{ref:'r1'}), {...context,effect:'context-open'})
  await run(shell('hover',{ref:'r1'}), {...context,effect:'hover'})
  await run(shell('context-choose',{ref:'r1'}), {...view,effect:'context-choose'})
  await run(shell('context-close'), {...view,effect:'context-close'})
  await run(shell('context-open',{ref:'r1'}), {...context,overlayStack:['menu','dialog'],effect:'context-open'}, 'invalid')
  let unsupportedSent = 0
  const countUnsupported = () => { unsupportedSent++ }
  socket.on('message', countUnsupported)
  for (const action of [shell('choose', { ref: 'r1', value: 'approve' }), shell('press', { ref: 'r1', key: 'Tab' }), shell('scroll', { ref: 'r1', direction: 'left' }), shell('forward'), shell('open-target', { target: 'review', id: 'review-id' }), shell('open-target', { target: 'shortcuts' }), shell('menu-open', { id: 'unknown-menu' })]) {
    assert.equal((await f.post({ v: 1, action })).result.error.code, 'unavailable')
  }
  socket.off('message', countUnsupported)
  assert.equal(unsupportedSent, 0)
  await run(shell('menu-choose', { ref: 'r1' }), { ...view, effect: 'menu-choose', overlay: 'approval' }, 'unavailable')
  await run(shell('menu-close'), { ...view, effect: 'menu-close' })
  await run(shell('trail'), { ...view, trail })
  await run(shell('trail'), { ...view, trail: [{ screen: 'home', selection: null }] }, 'invalid')
  await run(shell('focus', { pane: 'dock' }), { ...view, focus: 'agents' })
  await run(shell('focus', { pane: 'dock' }), { ...view, focus: 'chat' }, 'stale')
  await run(shell('open-target', { target: 'report', id: 'exact-id' }), { ...view, screen: 'reports', selection: 'exact-id' })
  await run(shell('open-target', { target: 'report', id: 'exact-id' }), { ...view, screen: 'reports', selection: 'sample' }, 'stale')
  await run(shell('open-target', { target: 'agent', id: 'exact-id' }), { ...view, screen: 'work', selection: 'exact-id' }, 'stale')
  await run(shell('open-target', { target: 'agent', id: 'exact-id' }), { ...view, visible: false, screen: 'agent', selection: 'exact-id' }, 'unavailable')
  await run(shell('menu-open', { id: 'screens' }), { ...menu, revision: 2 }, 'stale')
  for (const malformed of [
    { ...menu, menu: undefined }, { ...menu, controls: [{ ...controls[0], gestures: ['click', 'click'] }] },
    { ...menu, menu: 'unknown-menu' }, { ...spotlight, menu: 'screens' }, { ...spotlight, menus: [] }, { ...view, effect: 'send' },
    { ...view, menus: [{ id: 'screens', label: 'Screens', value: 'private' }] }, { ...view, trail: [{ ...trail[0], value: 'private' }] },
  ]) assert.equal(isUiDriveView(malformed), false)
})

test('opening a routine target attests only its exact visible selection on the routines screen', async t => {
  const f = await fixture(t)
  const socket = await f.window()
  const action = { kind: 'shell', op: 'open-target', target: 'routine', id: 'routine.123' }
  const observe = async (observed: object, code?: string, changeOwner?: boolean) => {
    const next = requested(socket)
    const pending = f.post({ v: 1, action })
    const request = await next
    assert.deepEqual(request.action, action)
    if (changeOwner) f.changeOwner('next-owner')
    answer(socket, request.id, { ok: true, view: { ...view, ...observed } })
    const response = await pending
    if (changeOwner) f.changeOwner('first-owner')
    if (code) assert.equal(response.result.error?.code, code)
    return response
  }

  const opened = await observe({ screen: 'routines', selection: 'routine.123' })
  assert.equal(opened.status, 200)
  assert.equal(opened.result.ok, true)
  assert.equal(opened.result.view.screen, 'routines')
  assert.equal(opened.result.view.selection, 'routine.123')
  assert.equal((await observe({ screen: 'routines', selection: 'routine.other' }, 'stale')).result.error.code, 'stale')
  assert.equal((await observe({ screen: 'routine', selection: 'routine.123' }, 'stale')).result.error.code, 'stale')
  assert.equal((await observe({ screen: 'routines', selection: 'routine.123', overlay: 'dialog' }, 'unavailable')).result.error.code, 'unavailable')
  assert.equal((await observe({ screen: 'routines', selection: 'routine.123', visible: false }, 'unavailable')).result.error.code, 'unavailable')
  assert.equal((await observe({ screen: 'routines', selection: 'routine.123' }, 'stale', true)).result.error.code, 'stale')
})

test('a configured workspace alias cannot switch the host to a different home, even before the first request', async t => {
  const f = await fixture(t)
  const socket = await f.window()
  const replacement = join(f.home, '..', 'replacement')
  mkdirSync(join(replacement, 'client'), { recursive: true })
  copyFileSync(join(f.home, 'client', 'host.json'), join(replacement, 'client', 'host.json'))
  const alias = join(replacement, '..', 'new-alias')
  symlinkSync(replacement, alias)
  renameSync(alias, f.root)
  let sent = 0
  socket.on('message', data => { sent++; answer(socket, JSON.parse(String(data)).id) })
  assert.equal((await f.post()).result.error?.code, 'stale')
  assert.equal(sent, 0)
})

test('read relays an opaque ref identically; wrong screen, hidden and malformed receipts cannot attest a view', async t => {
  const f = await fixture(t)
  const socket = await f.window()
  const ref = 'r/[]?&=@%'.padEnd(256, '!')
  const next = requested(socket)
  const reading = f.post({ v: 1, action: { kind: 'read', within: ref } })
  const request = await next
  assert.deepEqual(request.action, { kind: 'read', within: ref })
  const controls = [{ ref, role: 'button', label: 'Work', disabled: false }]
  answer(socket, request.id, { ok: true, view: { ...view, controls } })
  assert.deepEqual((await reading).result.view.controls, controls)
  for (const [reply, code] of [
    [{ ok: true, view: { ...view, screen: 'home' } }, 'stale'], [{ ok: true, view: { ...view, visible: false } }, 'unavailable'],
    [{ ok: true, view: { ...view, overlay: 'dialog' } }, 'unavailable'],
    [{ ok: true, view: { ...view, revision: 2 } }, 'stale'], [{ ok: true, view: { ...view, revision: -1 } }, 'invalid'],
    [{ ok: true, view: { ...view, secret: 'secret-text' } }, 'invalid'], [{ ok: true, view: { ...view, controls: [{ ...controls[0], label: f.address.token }] } }, 'invalid'],
    [{ ok: true, view: { ...view, controls: [{ ...controls[0], value: 'secret-text' }] } }, 'invalid'],
    [{ ok: true, view: { ...view, controls: Array(129).fill(controls[0]) } }, 'invalid'],
    [{ ok: false, error: { code: 'stale', message: 'secret-text' } }, 'stale'],
    [{ ok: false, error: { code: 'secret-text', message: 'secret-text' } }, 'invalid'],
  ] as const) {
    const next = requested(socket)
    const pending = f.post()
    answer(socket, (await next).id, reply)
    const { result } = await pending
    assert.equal(result.error.code, code)
    assert.ok(!JSON.stringify(result).includes('secret-text'))
  }
})

test('click relays an opaque ref once and only accepts a current visible unprotected shell destination', async t => {
  const f = await fixture(t)
  const socket = await f.window()
  const action = { kind: 'click', ref: 'ref/[]?&=@%'.padEnd(256, '!') }
  for (const screen of ['home', 'reports', 'routines', 'actions', 'work', 'settings', 'integrations']) {
    const next = requested(socket)
    const pending = f.post({ v: 1, action })
    const request = await next
    assert.deepEqual(request.action, action)
    assert.equal((await f.post({ v: 1, action })).result.error.code, 'unavailable')
    answer(socket, request.id, { ok: true, view: { ...view, screen } })
    assert.deepEqual(await pending, { status: 200, result: { ok: true, home: f.home, windowId: request.windowId, view: { ...view, screen } } })
  }
  for (const [reply, code] of [
    [{ ok: true, view: { ...view, visible: false } }, 'unavailable'],
    [{ ok: true, view: { ...view, overlay: 'dialog' } }, 'unavailable'],
    [{ ok: true, view: { ...view, screen: 'private-info' } }, 'invalid'],
    [{ ok: true, view: { ...view, revision: 2 } }, 'stale'],
    [{ ok: true, view: { ...view, revision: -1 } }, 'invalid'],
    [{ ok: false, error: { code: 'stale', message: 'not the current ref' } }, 'stale'],
  ] as const) {
    const next = requested(socket)
    const pending = f.post({ v: 1, action })
    answer(socket, (await next).id, reply)
    const { result } = await pending
    assert.equal(result.error.code, code)
    assert.ok(!JSON.stringify(result).includes('private-info'))
  }
})

test('hidden state carries no refs, focus, overlay or selection; a hidden read cannot succeed', async t => {
  const f = await fixture(t)
  const socket = await f.window()
  const hidden = { ...view, visible: false, focus: 'chat', overlay: 'dialog', selection: 'hidden-id', controls: [{ ref: 'r1', role: 'button', label: 'Private label', disabled: false }] }
  for (const kind of ['state', 'read']) {
    const next = requested(socket)
    const pending = f.post({ v: 1, action: { kind } })
    answer(socket, (await next).id, { ok: true, view: hidden })
    const { result } = await pending
    if (kind === 'read') assert.equal(result.error.code, 'unavailable')
    else assert.deepEqual(result.view, { screen: 'work', revision: 3, visible: false, focus: null, overlay: null, selection: null })
  }
})

test('an incomplete HTTP body times out without dispatching or retaining a window operation', async t => {
  const f = await fixture(t, 5000, 50)
  const socket = await f.window()
  let delivered = 0
  socket.on('message', () => { delivered++ })
  const partial = httpRequest(`http://127.0.0.1:${f.address.port}/ui/run`, { method: 'POST', headers: {
    'content-type': 'application/json', authorization: `Bearer ${f.address.token}`, 'x-hobkin-home': encodeURIComponent(f.home),
  } })
  const receiving = once(partial, 'response', { signal: AbortSignal.timeout(1500) })
  partial.write('{"v":1,')
  try {
    const [response] = await receiving
    assert.equal(response.statusCode, 408)
    response.resume()
    assert.equal(delivered, 0)
  } finally { partial.destroy() }
})

test('size is enforced on chunked bodies and on the raw receipt, not just its parsed view', async t => {
  const f = await fixture(t)
  const socket = await f.window()
  const chunked = httpRequest(`http://127.0.0.1:${f.address.port}/ui/run`, { method: 'POST', headers: {
    'content-type': 'application/json', authorization: `Bearer ${f.address.token}`, 'x-hobkin-home': encodeURIComponent(f.home),
  } })
  const received = once(chunked, 'response', { signal: AbortSignal.timeout(1500) })
  chunked.write(' '.repeat(3000))
  chunked.end(' '.repeat(3000))
  const [tooLarge] = await received
  assert.equal(tooLarge.statusCode, 413)
  tooLarge.resume()
  const next = requested(socket)
  const pending = f.post()
  const { id } = await next
  socket.send(' '.repeat(65_536) + JSON.stringify({ type: 'ui-receipt', id, ok: true, view }))
  assert.equal((await pending).result.error.code, 'invalid')
})

test('loss of live owner, change of epoch and a second window invalidate receipts instead of choosing a fallback', async t => {
  const f = await fixture(t)
  const socket = await f.window()
  f.changeOwner(null)
  assert.equal((await f.post()).result.error.code, 'unavailable')
  f.changeOwner('first-owner')
  const next = requested(socket)
  const pending = f.post()
  const request = await next
  f.changeOwner('next-owner')
  answer(socket, request.id)
  assert.equal((await pending).result.error.code, 'stale')
  const other = await f.window()
  assert.equal((await f.post()).result.error.code, 'ambiguous-window')
  const closed = once(socket, 'close')
  socket.close()
  await closed
  const another = requested(other)
  const navigation = f.post()
  await another
  const replacement = await f.window()
  let replayed = 0
  replacement.on('message', () => { replayed++ })
  assert.equal((await navigation).result.error.code, 'stale')
  assert.equal(replayed, 0)
})

test('a timed-out or disconnected request is never re-sent to this or a replacement socket', async t => {
  const f = await fixture(t, 100)
  const socket = await f.window()
  const click = { v: 1, action: { kind: 'click', ref: 'current-ref' } }
  const next = requested(socket)
  const pending = f.post(click)
  const request = await next
  assert.deepEqual(request.action, click.action)
  assert.equal((await pending).result.error.code, 'timeout')
  assert.equal((await f.post(click)).result.error.code, 'unavailable', 'the first operation may still be running in that window')
  assert.ok(request.expiresAt <= Date.now())
  answer(socket, request.id, { ok: false, error: { code: 'timeout', message: 'Expired in the window.' } }) // late refusal releases the seat
  const again = requested(socket)
  const followup = f.post(click)
  const fresh = await again
  assert.notEqual(fresh.id, request.id)
  answer(socket, request.id)
  socket.close()
  assert.equal((await followup).result.error.code, 'stale')
  const replacement = await f.window()
  const prompted = requested(replacement)
  const inspect = f.post({ v: 1, action: { kind: 'state' } })
  const only = await prompted
  assert.deepEqual(only.action, { kind: 'state' })
  assert.notEqual(only.windowId, fresh.windowId)
  answer(replacement, only.id)
  assert.equal((await inspect).result.ok, true)
})

test('the scripted app host routes a CLI open to its opted-in regular window and returns the observed view', async t => {
  const { hostFor, afterTest, Client } = await import('./support.ts')
  const host = await hostFor(t, { integrationFolder: [], keychain: false, scripted: { reply: () => ({ text: 'Fixture' }) } })
  const address = JSON.parse(readFileSync(join(host.root, 'client', 'host.json'), 'utf8')) as HostAddress
  const observer = await Client.connect(host)
  afterTest(t, () => observer.close())
  await observer.live()
  const run = () => fetch(`http://127.0.0.1:${address.port}/ui/run`, { method: 'POST', body: JSON.stringify(open), signal: AbortSignal.timeout(2500),
    headers: { 'content-type': 'application/json', authorization: `Bearer ${address.token}`, 'x-hobkin-home': encodeURIComponent(realpathSync(host.root)) },
  }).then(response => response.json())
  assert.equal((await run()).error.code, 'no-window', 'an ordinary connection without ui=1 is not an action target')
  const window = new WebSocket(`${host.url}/?token=${address.token}&ui=1`, { origin: DEV_UI_ORIGIN })
  afterTest(t, () => window.close())
  let windowId: string | undefined
  window.on('message', bytes => {
    const message = JSON.parse(String(bytes))
    if (message.type !== 'ui-request') return
    assert.deepEqual(message.action, open.action)
    windowId = message.windowId
    answer(window, message.id)
  })
  await once(window, 'open')
  assert.deepEqual(await run(), { ok: true, home: realpathSync(host.root), windowId, view })
  assert.ok(windowId)
  assert.ok(!observer.received.some(message => message.type === 'ui-request'))
})

test('richer observed state is closed; nested protected stacks never expose underlying rows', async t => {
  const f = await fixture(t)
  const socket = await f.window()
  const rich = { ...view, selectedTab: 'reviews', selectedEntity: { kind: 'report', id: 'fixture-id' }, overlayStack: [], controlStates: [{ id: 'reports-kind-all', enabled: true, checked: 'mixed', expanded: false }], focusedControl: 'reports-kind-all' }
  const observe = async (observed: object) => {
    const next = requested(socket)
    const pending = f.post({ v: 1, action: { kind: 'state' } })
    answer(socket, (await next).id, { ok: true, view: observed })
    return (await pending).result
  }
  assert.equal(isUiDriveView(rich), true)
  assert.deepEqual((await observe(rich)).view, rich)
  for (const malformed of [
    { ...rich, selectedTab: 'private' }, { ...rich, selectedEntity: { kind: 'private', id: 'foo' } },
    { ...rich, selectedEntity: { kind: 'report', id: 'a/b' } },
    { ...rich, overlayStack: Array(17).fill('dialog') }, { ...rich, overlayStack: ['private'] },
    { ...rich, controlStates: [{ id: 'private', enabled: true }] },
    { ...rich, controlStates: [{ id: 'reports-kind-all', enabled: true, checked: 'yes' }] },
    { ...rich, controlStates: [...rich.controlStates, ...rich.controlStates] },
  ]) assert.equal(isUiDriveView(malformed), false, JSON.stringify(malformed))
  const nested = { ...view, overlay: 'dialog', overlayStack: ['spotlight', 'dialog', 'submenu'] }
  assert.deepEqual((await observe(nested)).view, nested)
  const blocked = await observe({ ...nested, surface: 'spotlight', controls: [{ ref: 'r1', role: 'button', label: 'Underlying', disabled: false }] })
  assert.equal(blocked.ok, false)
  const hidden = await observe({ ...rich, visible: false })
  assert.deepEqual(hidden.view, { ...view, visible: false, focus: null })
  const covered = await observe({ ...rich, ...nested, selection: 'fixture-id' })
  assert.equal(covered.ok, false)
  assert.equal((await observe({ ...view, overlayStack: ['dialog'], controls: [{ ref: 'r1', role: 'button', label: 'Underlying', disabled: false }] })).ok, false)
  assert.deepEqual((await observe({ ...view, overlay: 'dialog', selection: 'legacy-secret' })).view, { ...view, overlay: 'dialog' })
})

test('a paused integration cannot receive window commands or attest a receipt after it stops', async t => {
  const f = await fixture(t)
  const socket = await f.window()
  const route = { id: 'fixture', screen: 'fixture.one' }
  let dispatched = 0
  socket.on('message', bytes => {
    const request = JSON.parse(String(bytes))
    dispatched++
    f.integrations.delete(route.id)
    answer(socket, request.id, { ok: true, view: { ...view, screen: 'integration-screen', selection: 'integration-screen:fixture.one', integrationRoute: route } })
  })
  const open = { kind: 'shell', op: 'open-target', target: 'integration', ...route }
  assert.equal((await f.post({ v: 1, action: open })).result.error?.code, 'stale')
  assert.equal(dispatched, 1)
  for (const action of [open, { kind: 'shell', op: 'integration-menu', ...route, visible: false }, { kind: 'shell', op: 'integration-capabilities', id: 'fixture', epoch: 'first-owner' }]) {
    assert.equal((await f.post({ v: 1, action })).result.error?.code, 'stale')
  }
  assert.equal(dispatched, 1)
})

test('integration wire accepts only named, current matching observations from the rendering window', async t => {
  const f = await fixture(t)
  const socket = await f.window()
  const route = { id: 'fixture', screen: 'fixture.one' }
  const open = { kind: 'shell', op: 'open-target', target: 'integration', ...route }
  const menu = { kind: 'shell', op: 'integration-menu', ...route, visible: false }
  const inspect = { kind: 'shell', op: 'integration-capabilities', id: route.id, epoch: 'first-owner' }
  const landed = { ...view, screen: 'integration-screen', selection: `integration-screen:${route.screen}`, integrationRoute: route }
  const pinned = { ...view, effect: 'integration-menu', integrationMenu: { ...route, visible: false } }
  const screen = { id: route.screen, kind: 'reviewed', rendered: true, pinned: true, handoff: 'human', indicator: { tone: 'ok', icon: null, badge: true, progress: false, rows: [{ kind: 'read', tone: null }], footerAsk: false } }
  const capabilities = { integration: route.id, screens: [screen], home: null, spotlight: null }
  const observed = { ...view, integrationCapabilities: capabilities }
  assert.equal((await f.post({ v: 1, action: { ...inspect, epoch: 'previous-owner' } })).result.error.code, 'stale')
  for (const bad of [{ ...open, target: 'report' }, { ...open, id: 'not/an/id' }, { ...menu, visible: 1 }, { ...inspect, screen: route.screen }, { ...inspect, command: 'arbitrary' }]) {
    assert.equal((await f.post({ v: 1, action: bad })).result.error.code, 'invalid')
  }
  const run = async (action: object, observation: object, ok: boolean) => {
    assert.ok(isUiDriveAction(action), JSON.stringify(action))
    const next = requested(socket)
    const pending = f.post({ v: 1, action })
    const req = await next
    assert.deepEqual(req.action, action)
    answer(socket, req.id, { ok: true, view: observation })
    const { result } = await pending
    assert.equal(result.ok, ok, JSON.stringify({ action, observation, result }))
    if (ok) assert.deepEqual(result.view, observation)
    else assert.equal(result.view, undefined)
  }
  await run(open, landed, true)
  await run({ kind: 'shell', op: 'open-target', target: 'integration', id: route.id }, landed, true)
  for (const forged of [{ ...landed, screen: 'integrations' }, { ...landed, selection: route.id }, { ...landed, integrationRoute: { ...route, id: 'other' } }, { ...landed, integrationRoute: { ...route, screen: 'other' } }, { ...landed, integrationRoute: undefined }, { ...landed, revision: 1 }]) await run(open, forged, false)
  await run(menu, pinned, true)
  for (const forged of [{ ...pinned, effect: undefined }, { ...pinned, integrationMenu: { ...route, visible: true } }, { ...pinned, integrationMenu: { ...route, id: 'other', visible: false } }, { ...pinned, integrationMenu: { ...route, screen: 'other', visible: false } }]) await run(menu, forged, false)
  await run(inspect, observed, true)
  await run(inspect, { ...observed, screen: 'home', integrationCapabilities: { ...capabilities, home: [] } }, true)
  await run(inspect, { ...observed, screen: 'work', integrationCapabilities: { ...capabilities, home: [] } }, false)
  const spotlight = { ...view, screen: 'spotlight', overlay: 'spotlight', surface: 'spotlight', overlayStack: ['spotlight'], focus: null, integrationCapabilities: { integration: route.id, scope: 'spotlight', screens: [], home: null, spotlight: [{ kind: 'tip', ref: 0 }] } }
  await run(inspect, spotlight, true)
  for (const forged of [{ ...spotlight, overlayStack: [] }, { ...spotlight, overlayStack: ['spotlight', 'dialog'] }, { ...spotlight, controls: [] }, { ...spotlight, focus: 'stage' }, { ...spotlight, screen: 'home' }, { ...spotlight, integrationCapabilities: { ...spotlight.integrationCapabilities, screens: [screen] } }, { ...spotlight, integrationCapabilities: { ...spotlight.integrationCapabilities, spotlight: null } }]) await run(inspect, forged, false)
  await run(menu, { ...pinned, surface: 'spotlight', overlay: 'spotlight', overlayStack: ['spotlight'] }, false)
  for (const malformed of [
    { ...capabilities, screens: Array.from({ length: 65 }, (_, n) => ({ ...screen, id: `s${n}` })) },
    { ...capabilities, screens: [{ ...screen, pinned: false }] },
    { ...capabilities, screens: [{ ...screen, handoff: undefined }] },
    { ...capabilities, screens: [{ ...screen, indicator: { ...screen.indicator, rows: Array(33).fill({ kind: 'read', tone: null }) } }] },
    { ...capabilities, home: [{ kind: 'card', ref: 1 }, { kind: 'need', ref: 1 }] },
    { ...capabilities, home: [{ kind: 'tile', ref: 128 }] },
  ]) await run(inspect, { ...view, screen: 'home', integrationCapabilities: malformed }, false)
  for (const forged of [{ ...capabilities, integration: 'other' }, { ...capabilities, screens: [screen, screen] }, { ...capabilities, screens: [{ ...screen, rendered: false }] }, { ...capabilities, home: [{ kind: 'card', ref: 0, text: 'private' }] }, { ...capabilities, home: Array(129).fill({ kind: 'card', ref: 0 }) }, { ...capabilities, spotlight: [{ kind: 'tip', ref: 1 }, { kind: 'setting', ref: 1 }] }, { ...capabilities, screens: [{ ...screen, indicator: { ...screen.indicator, prompt: 'private' } }] }]) await run(inspect, { ...view, integrationCapabilities: forged }, false)
  for (const [action, receipt] of [[open, landed], [menu, pinned], [inspect, observed]] as const) {
    for (const cover of [{ visible: false }, { overlay: 'approval' }, { overlayStack: ['voice', 'dialog'] }, { surface: 'menu', menu: 'screens' }]) await run(action, { ...receipt, ...cover }, false)
  }
  await run({ kind: 'state' }, observed, false)
  await run({ kind: 'state' }, pinned, false)
  const next = requested(socket)
  const pending = f.post({ v: 1, action: inspect })
  const request = await next
  f.changeOwner('next-owner')
  answer(socket, request.id, { ok: true, view: observed })
  assert.equal((await pending).result.error.code, 'stale')
})

test('report receipt belongs only to the exact request, owner epoch, revision, and unobscured reader', async t => {
  const f = await fixture(t), socket = await f.window()
  const id = 'session:fixture', action = {kind:'open-report', id, part:'full'} as const
  const reportView = {screen:'reports', revision:5, visible:true, focus:null, overlay:null, selection:null, overlayStack:[], report:{id, part:'full'}}
  const run = async (action: unknown, view: unknown, beforeReply?: () => void) => {
    const next = requested(socket), result = f.post({v:1, action})
    const request = await next
    beforeReply?.()
    answer(socket, request.id, {ok:true, view})
    return (await result).result
  }
  for (const bad of [{...action, body:'private'}, {...action, part:'markdown'}, {...action, id:'../fixture'}, {...action, id:'["untrusted","report","fixture"]'}]) {
    assert.equal((await f.post({v:1, action:bad})).result.error.code, 'invalid')
  }
  assert.equal((await run(action, reportView)).ok, true)
  for (const other of [{kind:'state'}, {kind:'read'}, {kind:'open', screen:'reports'}, {kind:'click',ref:'ref'},
    {kind:'open-settings',section:'movement'}, {kind:'open-work', tab:'work'}, {kind:'shell',op:'open-target',target:'report',id}]) {
    assert.equal((await run(other, reportView)).error.code, 'invalid')
  }
  for (const view of [ {...reportView, report:{id, part:'short'}}, {...reportView, report:{id:'other', part:'full'}},
    {...reportView, report:{id, part:'full', body:'private'}}, {...reportView, overlayStack:['menu']}, {...reportView, visible:false},
    {...reportView, controls:[]}, {...reportView, work:{}}, {...reportView, settings:{}}, {...reportView, integrationRoute:{}},
    {...reportView, ludicrous:{}}, {...reportView, collection:{}}, {...reportView, selection:id},
    {screen:'reports',revision:5,visible:true,focus:null,overlay:null,selection:id},
    {screen:'settings',revision:5,visible:true,focus:'screen',overlay:null,selection:null,settings:{kind:'open-settings',status:'applied',section:'movement'}},
  ]) assert.equal((await run(action, view)).error.code, 'invalid')
  assert.equal((await run(action, {...reportView, revision:4})).error.code, 'stale')
  assert.equal((await run(action, reportView, () => f.changeOwner('replacement'))).error.code, 'stale')
})

test('exact agent detail receipts cannot attest a different row, ordinary state, or covered controls', async t => {
  const f=await fixture(t),socket=await f.window(),owner='durable:deadbeef'
  const selected={screen:'agent',revision:3,visible:true,focus:null,overlay:'dialog',selection:null,overlayStack:['popover'],agentDetail:{owner,kind:'child',id:'teams:hobkin:deadbeef:1/call:one'}}
  const action={kind:'shell',op:'open-target',target:'agent',id:owner,detail:{kind:'child',id:selected.agentDetail.id}}
  const run=async(action:unknown,observed:object)=>{const next=requested(socket),result=f.post({v:1,action});const req=await next;answer(socket,req.id,{ok:true,view:observed});return (await result).result}
  assert.equal((await run(action,selected)).ok,true)
  for(const bad of [{...selected,agentDetail:{...selected.agentDetail,id:'other'}},{...selected,overlayStack:['popover','dialog']},{...selected,controls:[{ref:'bad',role:'button',label:'Stop',disabled:false}]}]) assert.equal((await run(action,bad)).ok,false)
  assert.equal((await run({kind:'state'},selected)).ok,false)
  assert.equal(isUiDriveAction({...action,detail:{kind:'arbitrary',id:'x'}}),false)
})

test('native hidden-window receipts require the connected window and exact observed state; reload cannot certify reconnection',async t=>{
  const f=await fixture(t)
  const post=(op:string,fields:object={})=>f.post({v:1,action:{kind:'native-window',op,...fields}})
  assert.equal((await post('status')).result.error.code,'no-window')
  const socket=await f.window()
  const nativeView=(op:string,visible:boolean,effect:string,route:string|null=null)=>({screen:'native-window',revision:3,visible,focus:null,overlay:null,selection:null,nativeWindow:{op,state:{visible,focused:false,minimized:false,maximized:false,fullscreen:false},effect,route,recovery:'ready'}})
  let next=requested(socket), pending=post('hide'), request=await next
  answer(socket,request.id,{ok:true,view:nativeView('hide',true,'applied')})
  assert.equal((await pending).result.error.code,'invalid')
  next=requested(socket);pending=post('hide');request=await next
  answer(socket,request.id,{ok:true,view:nativeView('hide',false,'applied')})
  assert.equal((await pending).result.view.visible,false)
  next=requested(socket);pending=post('show');request=await next
  answer(socket,request.id,{ok:true,view:nativeView('show',true,'applied')})
  assert.equal((await pending).result.view.visible,true)
  next=requested(socket);pending=post('reload');request=await next
  answer(socket,request.id,{ok:true,view:nativeView('reload',true,'applied')})
  assert.equal((await pending).result.error.code,'invalid')
  next=requested(socket);pending=post('reload');request=await next
  answer(socket,request.id,{ok:true,view:nativeView('reload',true,'reload-requested')})
  assert.equal((await pending).result.view.nativeWindow.effect,'reload-requested')
  next=requested(socket);pending=post('reload');await next
  socket.terminate()
  assert.equal((await pending).result.error.code,'stale')
  assert.equal((await post('status')).result.error.code,'no-window')
})

test('B22 public CLI requests use a scripted host seat, no native process, permission prompt, or updater', async t=>{
  const {hostFor,afterTest,Client}=await import('./support.ts')
  const {parseUiDrive,runUiDrive}=await import('../../packages/hobkin/src/cli/ui-drive.mjs')
  const host=await hostFor(t,{integrationFolder:[],keychain:false,scripted:{reply:()=>({text:'Fixture'})}})
  const observer=await Client.connect(host);afterTest(t,()=>observer.close());await observer.live()
  const run=async(command:string,args:string[])=>{
    const parsed=parseUiDrive(command,[...args,'--json']);assert.ok('action' in parsed)
    return JSON.parse(await runUiDrive(host.root,parsed))
  }
  await assert.rejects(run('window',['status']),/no-window/)
  const address=JSON.parse(readFileSync(join(host.root,'client','host.json'),'utf8')) as HostAddress
  const window=new WebSocket(`${host.url}/?token=${address.token}&ui=1`,{origin:DEV_UI_ORIGIN});afterTest(t,()=>window.close());await once(window,'open')
  const common={revision:3,visible:true,focus:null,overlay:null,selection:null}
  let hidden=false,requests:number=0
  window.on('message',bytes=>{
    const message=JSON.parse(String(bytes)) as UiDriveRequest
    if(message.type!=='ui-request')return
    requests++
    const {action}=message
    if(action.kind==='native-window'){
      assert.ok(['hide','show','status'].includes(action.op));if(action.op==='hide')hidden=true;if(action.op==='show')hidden=false
      const visible=!hidden
      answer(window,message.id,{ok:true,view:{...common,screen:'native-window',visible,nativeWindow:{op:action.op,state:{visible,focused:false,minimized:false,maximized:false,fullscreen:false},recovery:'ready',effect:action.op==='status'?'observed':'applied',route:null}}})
    }else if(action.kind==='alerts'){
      assert.equal(action.op,'status')
      answer(window,message.id,{ok:true,view:{...common,screen:'alerts',visible:!hidden,alerts:{op:'status',home:message.home,connection:3,permission:'prompt',sound:true,quietHours:{enabled:true,start:'22:00',end:'08:00',suppressingChime:true},routines:[],rows:[],navigation:null}}})
    }else if(action.kind==='update-window'){
      assert.equal(action.op,'status')
      answer(window,message.id,{ok:true,view:{...common,screen:'update',visible:!hidden,update:{op:'status',source:'packaged',version:'1.0.0',readiness:'ready',readyVersion:'1.1.0',sourceState:null}}})
    }else assert.fail('unexpected action')
  })
  assert.equal((await run('window',['hide'])).view.visible,false)
  assert.equal((await run('window',['status'])).view.visible,false)
  const alerts=await run('alerts',['status']);assert.equal(alerts.view.alerts.permission,'prompt');assert.equal(alerts.view.visible,false)
  const update=await run('update',['status']);assert.equal(update.view.update.readyVersion,'1.1.0');assert.equal(update.view.visible,false)
  assert.equal((await run('window',['show'])).view.visible,true)
  assert.equal(requests,5)
  assert.ok(!observer.received.some(message=>message.type==='ui-request'))
})

test('exact dashboard receipt cannot attest another durable id, covered view or ordinary action; Resume only focuses',async t=>{
  const f=await fixture(t),socket=await f.window(),id='deadbeef',owner=`durable:${id}`
  const action={kind:'shell',op:'open-target',target:'agent',id:owner,detail:{kind:'autoresearch-resume',id:'dashboard'}}
  const autoresearch={id,scope:'fixture exact scope',conversationState:'waiting',turn:2,run:null,workDir:'/fixture/project',phase:'paused',playbook:true,problem:null,nativeVisible:true,showing:'recent',summary:['Baseline: —'],columns:[],rows:[],earlier:0,resume:'focused'}
  const selected={screen:'agent',revision:3,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],agentDetail:{owner,...action.detail},autoresearch}
  const run=async(action:unknown,observed:object)=>{const next=requested(socket),result=f.post({v:1,action});const req=await next;answer(socket,req.id,{ok:true,view:observed});return (await result).result}
  assert.equal((await run(action,selected)).ok,true)
  for(const bad of [{...selected,autoresearch:{...autoresearch,id:'ffffffff'}},{...selected,autoresearch:{...autoresearch,resume:null}},{...selected,autoresearch:{...autoresearch,phase:'on'}},{...selected,overlayStack:['dialog']},{...selected,controls:[]}]) assert.equal((await run(action,bad)).ok,false)
  assert.equal((await run({kind:'state'},selected)).ok,false)
  assert.equal(isUiDriveAction({...action,id:'main:main'}),false)
})


test('reviewed controls are closed, request-only, declared and reference-bound to a single admitted seat',async t=>{
  const f=await fixture(t)
  const socket=await f.window()
  const route={id:'fixture',screen:'fixture.one'}, read={kind:'shell',op:'integration-controls',...route}
  const ref='reviewed:11111111-1111-4111-8111-111111111111', choose={kind:'shell',op:'integration-choose',...route,ref}
  const row={id:'one',label:'Twin',role:'tab',state:'available',ref}
  const projection={...route,status:'observed',controls:[row,{id:'private',label:'Private',role:'private-input',state:'human-only'}]}
  const observation={screen:'integration-screen',revision:5,visible:true,focus:null,selection:null,overlay:null,overlayStack:[],integrationControls:projection}
  const response=async(action:object,observed:object,ok:boolean)=>{
    const next=requested(socket), pending=f.post({v:1,action}); const req=await next
    answer(socket,req.id,{ok:true,view:observed}); const result=(await pending).result
    assert.equal(result.ok,ok,JSON.stringify(result)); if(!ok) assert.equal(result.view,undefined)
  }
  const refused=async(action:object)=>{ const result=(await f.post({v:1,action})).result; assert.equal(result.ok,false) }
  await refused(choose); await refused({...choose,ref:'one'}); await refused({...read,command:'generic'})
  for(const bad of [
    {...projection,status:'not-opted-in',controls:[]},
    {...projection,controls:[{...row,label:'private runtime text'}]},
    {...projection,controls:[{...row,id:'undeclared'}]},
    {...projection,controls:[{...row,value:'private'}]},
    {...projection,controls:[row,row]},
    {...projection,controls:[{id:'private',label:'Private',role:'private-input',state:'human-only',ref}]},
    {...projection,controls:[{id:'private',label:'Private',role:'tab',state:'available',ref}]},
  ]) await response(read,{...observation,integrationControls:bad},false)
  await response(read,{...observation,overlayStack:['dialog']},false)
  await response({kind:'state'},observation,false)
  await response(read,observation,true)
  await refused({...choose,screen:'other'})
  await refused(choose) // The offer is one-use even after a failed choice.
  const navigation={...observation,integrationControls:{...projection,controls:[{id:'one',label:'Twin',role:'tab',state:'selected'}]},integrationNavigation:{ref,status:'acknowledged'}}
  await response(read,observation,true)
  await response(choose,navigation,true)
  await refused(choose)
  await response(read,observation,true)
  f.replaceReviewedPart()
  await refused(choose) // Same bytes and still running, but an old active instance.
  await response(read,observation,true)
  const pendingRead=requested(socket), readResult=f.post({v:1,action:read}); const readReq=await pendingRead
  f.replaceReviewedPart(); answer(socket,readReq.id,{ok:true,view:observation})
  assert.equal((await readResult).result.error.code,'stale')
  await response(read,observation,true)
  const pendingChoose=requested(socket), chooseResult=f.post({v:1,action:choose}); const chooseReq=await pendingChoose
  f.replaceReviewedPart(); answer(socket,chooseReq.id,{ok:true,view:navigation})
  assert.equal((await chooseResult).result.error.code,'stale')
  await refused(choose)
  await response(read,observation,true)
  await response(choose,{...navigation,integrationNavigation:{ref:'reviewed:22222222-2222-4222-8222-222222222222',status:'acknowledged'}},false)
})


test('Spotlight contribution ref retains host lifetime across reads and verifies exact landing',async t=>{
  const f=await fixture(t), socket=await f.window(), route={id:'fixture',screen:'fixture.one'}
  const send=async(action:object,observation:object)=>{
    const next=requested(socket), pending=f.post({v:1,action}), request=await next
    answer(socket,request.id,{ok:true,view:observation});return (await pending).result
  }
  const read=(revision:number,ref:string)=>send({kind:'read'},{...view,revision,overlay:'spotlight',overlayStack:['spotlight'],surface:'spotlight',controls:[{role:'option',label:'Fixture',ref,disabled:false,gestures:['choose'],integrationTarget:route}]})
  assert.equal((await read(3,'r1')).view.controls[0].disabled,false)
  f.replaceReviewedPart()
  const refreshed=await read(3,'r1')
  assert.equal(refreshed.view.controls[0].disabled,true,'same ref cannot be rebound to replaced lifetime')
  assert.equal((await f.post({v:1,action:{kind:'shell',op:'choose',ref:'r1',value:'open'}})).result.error.code,'stale')
  assert.equal((await read(4,'r2')).view.controls[0].disabled,false)
  const choose={kind:'shell',op:'choose',ref:'r2',value:'open'}
  const landed={...view,revision:5,screen:'integration-screen',overlay:null,overlayStack:[],selection:`integration-screen:${route.screen}`,integrationRoute:route,effect:'choose'}
  assert.equal((await send(choose,{...landed,integrationRoute:{...route,id:'other'}})).ok,false)
  assert.equal((await read(6,'r3')).view.controls[0].disabled,false)
  const next=requested(socket), pending=f.post({v:1,action:{...choose,ref:'r3'}}), req=await next
  f.replaceReviewedPart()
  answer(socket,req.id,{ok:true,view:{...landed,revision:7}})
  assert.equal((await pending).result.error.code,'stale')
  await read(8,'r4')
  assert.equal((await send({...choose,ref:'r4'},{...landed,revision:9})).ok,true)
})
