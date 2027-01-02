import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { PROTOCOL_VERSION, type HelloMessage, type OwnerState } from '#shared/protocol/messages.ts'
import { preOwnerSetupEpoch, isPreOwnerSetupAction } from '#shared/protocol/setup-admission.ts'
import type { SignInState } from '#shared/protocol/signin.ts'
import { APP_ORIGIN, createToken } from '../src/access.ts'
import { listen } from '../src/server.ts'
import { writeHostFile } from '../src/host-file.ts'
import { OperatorHome } from '../src/operator-home.ts'
import { UiDrive } from '../src/ui-drive.ts'
import { uiDriveHttp } from '../src/ui-drive-http.ts'
import { HostConnection, type SocketLike } from '../../ui/src/lib/host/connection.ts'
import { main } from '../../packages/hobkin/src/cli/main.mjs'

function deferred() {
  let resolve = () => {}
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

test('first-run setup and exact sign-in focus cross the real CLI and authenticated loopback, not the chat owner boundary', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'first-run-ui-'))), token = createToken()
  const startupOwner: OwnerState = { state: 'opening', startup: { target: { home, epoch: 'startup-one', token: 'fixture-generation', sessionId: null }, receipt: null } }
  let owner: OwnerState = startupOwner
  let signIn: SignInState = { status: 'signed-out' }
  const pin = new OperatorHome()
  pin.pin(home, home)
  const drive = new UiDrive({ root: home, captureEpoch: () => null, captureSetupEpoch: () => pin.current(home, home) && preOwnerSetupEpoch(owner, signIn, home), timeoutMs: 500 })
  let dispatched = 0, focused = 0, disposed = 0
  let hold: Promise<void> | undefined, beginFocus: (() => void) | undefined
  let stateSeen: (() => void) | undefined
  let helloSeen: () => void = () => {}
  const hello = new Promise<void>(resolve => { helloSeen = resolve })
  const server = await listen({ port: 0, token, origins: [APP_ORIGIN], dev: false, serve: uiDriveHttp(token, drive), onConnection(socket, request) {
    const state: HelloMessage = { type: 'hello', protocol: PROTOCOL_VERSION, home, model: 'live', owner, signIn, models: null, viewState: null }
    socket.send(JSON.stringify(state))
    socket.send(JSON.stringify({ type: 'state', rev: 0, reset: true, owner, signIn }))
    drive.open(socket, request.url, request.headers.origin === APP_ORIGIN)
    socket.on('message', raw => drive.receipt(socket, JSON.parse(String(raw)), raw))
  } })
  writeHostFile(home, { pid: process.pid, port: server.port, token })
  const url = `ws://127.0.0.1:${server.port}`
  const connection = new HostConnection({ discover: async () => ({ url, token }), createSocket: address => new WebSocket(address, { origin: APP_ORIGIN }) as unknown as SocketLike, schedule: () => {}, onMessage: message => { if (message.type === 'hello') helloSeen(); if (message.type === 'state') stateSeen?.() }, onLink: () => {}, createUiDrive: () => ({
    dispose: () => { disposed++ },
    async run(action, _signal, ready) {
      assert.ok(ready?.())
      dispatched++
      if (action.kind === 'setup-controls-window' && action.op === 'status') return { ok: true, view: { screen: 'setup', revision: dispatched, visible: true, focus: null, overlay: 'setup', selection: null, overlayStack: ['setup'], setupControls: { op: 'status', step: 'connect', line: 0, effect: 'inspected' } } }
      assert.equal(action.kind, 'setup-signin-window')
      assert.equal(action.op, 'connect')
      if (action.op !== 'connect') throw Error('not focus')
      beginFocus?.()
      if (hold) await hold
      if (!ready?.()) return { ok: false, error: { code: 'unavailable', message: 'fixture revoked' } }
      focused++ // fixture only; no real credential, handler or OS input
      return { ok: true, view: { screen: 'connect', revision: dispatched, visible: true, focus: null, overlay: null, selection: null, overlayStack: [], setupSignin: { op: 'connect', provider: action.provider, route: action.route, outcome: 'awaiting-human' } } }
    },
  }) })
  t.after(async () => { connection.stop(); drive.close(); await server.close(); rmSync(home, { recursive: true, force: true }); rmSync(home + '-previous', { recursive: true, force: true }) })
  connection.start()
  await hello
  const cli = async (...args: string[]) => {
    let out = ''; await main([...args, '--json', '--home', home], { write: (chunk: string) => { out += chunk } }, { env: {} })
    return JSON.parse(out).view
  }
  assert.equal((await cli('setup','status')).setupControls.step, 'connect')
  assert.equal((await cli('providers','connect','fake','sign-in')).setupSignin.outcome, 'awaiting-human')
  assert.equal(focused, 1)
  await assert.rejects(cli('open','work'), /available/i)
  await assert.rejects(cli('providers','list'), /available/i)
  await assert.rejects(cli('skills','list'), /available/i)
  await assert.rejects(cli('memory','now','show'), /available/i)
  assert.equal(dispatched, 2, 'a signed-out setup seat never receives ordinary resource reads')
  const wrongHome = await fetch(`http://127.0.0.1:${server.port}/ui/run`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home + '-other') }, body: JSON.stringify({ v: 1, action: { kind: 'setup-controls-window', op: 'status' } }) })
  assert.equal(wrongHome.status, 409)
  assert.equal(dispatched, 2)
  const second = new WebSocket(`${url}/?ui=1&token=${token}`, { origin: APP_ORIGIN })
  await once(second, 'open')
  await assert.rejects(cli('setup','status'), /ambiguous-window/i)
  second.close(); await once(second, 'close')
  // A sign-in transition while the window is preparing the focus revokes its exact request.
  const gate = deferred(), began = deferred(), state = deferred()
  hold = gate.promise; beginFocus = began.resolve; stateSeen = state.resolve
  const inFlight = cli('providers','connect','fake','sign-in')
  // Attach the rejection before the artificial request deadline.
  const rejected = assert.rejects(inFlight, /timeout/i)
  await began.promise
  signIn = { status: 'signing-in', provider: 'fake', lines: [] }
  for (const socket of server.sockets()) socket.send(JSON.stringify({ type: 'state', rev: 1, signIn }))
  await state.promise
  gate.resolve()
  await rejected
  assert.equal(focused, 1, 'sign-in transition aborts before focus')
  await assert.rejects(cli('setup','status'), /available/i)
  assert.equal(dispatched, 3)
  owner = { state: 'failed', message: 'fixture failure' }
  signIn = { status: 'signed-out' }
  await assert.rejects(cli('setup','status'), /available/i)
  assert.ok(disposed >= 1)
  owner = startupOwner
  renameSync(home, home + '-previous')
  mkdirSync(home, { mode: 0o700 })
  writeHostFile(home, { pid: process.pid, port: server.port, token })
  assert.equal(pin.current(home, home), null)
  await assert.rejects(cli('setup','status'), /available/i)
  assert.equal(dispatched, 3, 'copied host file in another directory never repairs startup identity')
})

test('pre-owner grammar and generation refuse unknown, failed or foreign startup and action/apply operations', () => {
  const home = '/fixture', target = { home, epoch: 'one', token: 'two', sessionId: null }
  const opening = { state: 'opening', startup: { target, receipt: null } } as const
  assert.ok(preOwnerSetupEpoch(opening, { status: 'signed-out' }, home))
  assert.equal(preOwnerSetupEpoch(opening, { status: 'unknown' }, home), null)
  assert.equal(preOwnerSetupEpoch(opening, { status: 'signed-out' }, '/another'), null)
  assert.equal(preOwnerSetupEpoch({state:'opening'}, { status:'signed-out' }, home), null)
  for (const action of [{kind:'setup-controls-window',op:'answer',step:'name',value:'test'}, {kind:'setup-mac-window',op:'recheck'}, {kind:'setup-signin-window',op:'list'}, {kind:'open',screen:'work'}]) assert.equal(isPreOwnerSetupAction(action), false)
})


test('only the isolated build can distinguish a mounted welcome behind the lock screen from an unavailable window', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'covered-setup-'))), token = createToken()
  const check = 'single-build-challenge'
  let generation = 'startup', code = 'setup-mounted-hidden'
  const drive = new UiDrive({ root: home, captureEpoch: () => null, captureSetupEpoch: () => generation })
  const server = await listen({ port: 0, token, origins: [APP_ORIGIN], dev: false,
    serve: uiDriveHttp(token, drive, 2000, undefined, check),
    onConnection(socket, request) {
      drive.open(socket, request.url, request.headers.origin === APP_ORIGIN)
      socket.on('message', raw => drive.receipt(socket, JSON.parse(String(raw)), raw))
    },
  })
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/?ui=1&token=${token}`, { origin: APP_ORIGIN })
  t.after(async () => { socket.close(); drive.close(); await server.close(); rmSync(home, { recursive: true, force: true }) })
  await once(socket, 'open')
  let replace = false
  socket.on('message', raw => {
    const { id } = JSON.parse(String(raw))
    if (replace) generation = 'different-startup'
    socket.send(JSON.stringify({ type: 'ui-receipt', id, ok: false, error: { code, message: 'not for clients' } }))
  })
  const probe = async (value: string, op = 'status', credential = token) => {
    const response = await fetch(`http://127.0.0.1:${server.port}/ui/run`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${credential}`, 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-mount-probe': value },
      body: JSON.stringify({ v: 1, action: { kind: 'setup-controls-window', op } }),
    })
    return { status: response.status, data: await response.json() }
  }
  assert.equal((await probe(check, 'status', 'wrong')).status, 401)
  for (const challenge of ['', 'another-build']) {
    const denied = await probe(challenge)
    assert.equal(denied.status, 503)
    assert.deepEqual(denied.data, { ok: false, error: { code: 'unavailable', message: 'The window is not available for this request.' } })
  }
  assert.deepEqual(await probe(check), { status: 200, data: { mounted: 'hello', visible: false } })
  assert.notEqual((await probe(check, 'open')).status, 200)
  code = 'unavailable'
  assert.equal((await probe(check)).status, 503)
  code = 'setup-mounted-hidden'
  replace = true
  assert.equal((await probe(check)).status, 409)
})

test('a first-run receipt is bound to the admitted setup generation and socket, not only visible content', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'first-run-receipt-'))), token = createToken()
  let generation = 'initial-startup'
  const drive = new UiDrive({ root: home, captureEpoch: () => null, captureSetupEpoch: () => generation })
  const server = await listen({ port: 0, token, origins: [APP_ORIGIN], dev: false, serve: uiDriveHttp(token, drive), onConnection(socket, request) {
    drive.open(socket, request.url, request.headers.origin === APP_ORIGIN)
    socket.on('message', raw => drive.receipt(socket, JSON.parse(String(raw)), raw))
  } })
  t.after(async () => { drive.close(); await server.close(); rmSync(home, { recursive: true, force: true }) })
  const url = `ws://127.0.0.1:${server.port}/?ui=1&token=${token}`
  const socket = new WebSocket(url, { origin: APP_ORIGIN })
  await once(socket,'open')
  const next = once(socket,'message')
  const pending = drive.run({ kind: 'setup-controls-window', op: 'status' }, home)
  const [raw] = await next
  const envelope = JSON.parse(String(raw))
  generation = 'replacement-startup'
  socket.send(JSON.stringify({ type: 'ui-receipt', id: envelope.id, ok: true, view: { screen: 'setup', revision: 1, visible: true, focus: null, selection: null, overlay: 'setup', overlayStack: ['setup'], setupControls: {op:'status',step:'connect',line:0,effect:'inspected'} } }))
  const invalid = await pending
  assert.equal(invalid.ok, false)
  if (!invalid.ok) assert.equal(invalid.error.code, 'stale')
  const nextRequest = once(socket,'message')
  const secondPending = drive.run({ kind: 'setup-controls-window', op: 'status' }, home)
  await nextRequest
  const replacement = new WebSocket(url, { origin: APP_ORIGIN })
  await once(replacement,'open')
  const replaced = await secondPending
  assert.equal(replaced.ok, false)
  if (!replaced.ok) assert.equal(replaced.error.code, 'stale')
})
