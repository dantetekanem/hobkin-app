import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { UiDriveAction, UiDriveReceipt, UiDriveView } from '#shared/protocol/ui-drive.ts'
import type { HostMessage, StateMessage } from '#shared/protocol/messages.ts'
import type { ChatMessage } from '#shared/protocol/snapshot.ts'
import { CommandError, HostConnection, type ConnectionOptions, type HostAddress, type SocketLike, type WindowDrive } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, type HostState } from '../src/lib/host/state.ts'

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onclose: (() => void) | null = null
  onerror: (() => void) | null = null
  readonly sent: string[] = []
  readonly url: string
  closed = false
  readyState: number | undefined

  constructor(url: string) {
    this.url = url
  }

  send(data: string) {
    this.sent.push(data)
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.onclose?.()
  }

  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) })
  }
}

const hello = (home: string): HostMessage => ({ type: 'hello', protocol: 1, home, model: 'scripted', owner: { state: 'live', limits: { images: 4, imageBytes: 67108864 } }, signIn: { status: 'signed-in' }, models: null, viewState: null })
const said = (id: string, content: string): ChatMessage => ({ id, role: 'assistant', content })
const everything = (rev: number, busy: boolean, messages: ChatMessage[]): StateMessage => ({
  type: 'state',
  rev,
  reset: true,
  set: { busy, connection: 'connected' },
  messages: [{ op: 'reset', messages }],
  owner: { state: 'live', limits: { images: 4, imageBytes: 67108864 } },
})
const settle = () => new Promise((resolve) => setImmediate(resolve))

/** A connection wired to a store the way the app wires it, with sockets and timers the test controls. */
function harness(addresses: (HostAddress | null)[], createUiDrive?: ConnectionOptions['createUiDrive']) {
  const sockets: FakeSocket[] = []
  const timers: { run: () => void; ms: number }[] = []
  let state: HostState = initialHostState
  const connection = new HostConnection({
    discover: async () => addresses.shift() ?? null,
    createUiDrive,
    createSocket: (url) => {
      const socket = new FakeSocket(url)
      sockets.push(socket)
      return socket
    },
    schedule: (run, ms) => void timers.push({ run, ms }),
    onMessage: (message) => (state = applyHostMessage(state, message)),
    onLink: (link) => (state = applyLink(state, link)),
  })
  return { connection, sockets, timers, state: () => state }
}

test('reconnects and replaces stale state', async () => {
  const h = harness([
    { url: 'ws://127.0.0.1:5188', token: 'first token' },
    null,
    { url: 'ws://127.0.0.1:5188', token: 'second/token' },
  ])
  h.connection.start()
  assert.equal(h.state().link, 'connecting')
  await settle()

  const first = h.sockets[0]!
  assert.equal(first.url, 'ws://127.0.0.1:5188/?token=first%20token&reads=tails,extend,reports')
  first.onopen?.()
  first.receive(hello('/home/one'))
  first.receive(everything(1, true, [said('a', 'Before the restart')]))
  assert.equal(h.state().link, 'open')
  assert.deepEqual(h.state().messages.map(({ content }) => content), ['Before the restart'])

  // A command waiting for its result when the host goes away fails instead of hanging.
  const waiting = h.connection.command('conversation.send', { text: 'Are you there?' })
  assert.equal(JSON.parse(first.sent[0]!).name, 'conversation.send')
  first.close()
  await assert.rejects(waiting, /Disconnected/)

  // The host is gone. What was on screen stays, marked as no longer live.
  assert.equal(h.state().link, 'lost')
  assert.equal(h.state().messages.length, 1)
  assert.equal(h.timers.length, 1, 'a retry is waiting, with nobody asking for it')
  await assert.rejects(h.connection.command('conversation.send', { text: 'Still there?' }), /Disconnected/)

  // The first retry finds no host yet. The next one is further off.
  h.timers.shift()!.run()
  await settle()
  assert.equal(h.sockets.length, 1)
  assert.equal(h.state().link, 'lost')
  assert.equal(h.timers.length, 1)

  // The restarted host has a new token, and the UI asks for it again instead of using the old one.
  h.timers.shift()!.run()
  await settle()
  const second = h.sockets[1]!
  assert.equal(second.url, 'ws://127.0.0.1:5188/?token=second%2Ftoken&reads=tails,extend,reports')
  second.onopen?.()
  second.receive(hello('/home/one'))
  assert.equal(h.state().messages.length, 1, 'the old view stays until the new one is here, so nothing flashes empty')
  second.receive(everything(0, false, [said('b', 'After the restart')]))

  assert.equal(h.state().link, 'open')
  assert.deepEqual(h.state().messages.map(({ content }) => content), ['After the restart'])
  assert.equal(h.state().snapshot.busy, false)
  assert.equal(h.timers.length, 0)

  // Results find their command again on the new connection.
  const sent = h.connection.command('conversation.send', { text: 'Welcome back' })
  const { id } = JSON.parse(second.sent[0]!)
  second.receive({ type: 'result', id, ok: true, value: { id: 'run', queued: false } })
  assert.deepEqual(await sent, { id: 'run', queued: false })

  const refused = h.connection.command('conversation.send', { text: 'x' })
  second.receive({ type: 'result', id: JSON.parse(second.sent[1]!).id, ok: false, error: { code: 'unavailable', message: 'Hobkin is still starting.' } })
  await assert.rejects(refused, /still starting/)
})

test('reconnect view follows the bounded HostReconnect trace', () => {
  const old = applyHostMessage(applyHostMessage(initialHostState, hello('/home/one')), everything(1, true, [said('old', 'Old view')]))
  const lost = applyLink(old, 'lost')
  const opened = applyHostMessage(lost, hello('/home/one'))
  const current = applyHostMessage(opened, everything(0, false, [said('current', 'Current view')]))
  const check = (states: HostState[]) => {
    assert.deepEqual(states.map((state) => state.messages.map(({ id }) => id)), [
      ['old'], ['old'], ['old'], ['current'],
    ])
    assert.deepEqual(states.map((state) => state.snapshotReady), [true, true, false, true])
  }
  check([old, lost, opened, current])
  // A hello replacing the view early is not a transition permitted by the model.
  assert.throws(() => check([old, lost, { ...opened, messages: [] }, current]), assert.AssertionError)
})

test('stopping and starting again in one breath opens a single connection', async () => {
  // React mounts, unmounts and mounts again in development. The first start must not leave a second socket behind.
  const address = { url: 'ws://127.0.0.1:5188', token: 't' }
  const h = harness([address, address])
  h.connection.start()
  h.connection.stop()
  h.connection.start()
  await settle()

  assert.equal(h.sockets.filter((socket) => !socket.closed).length, 1)
  assert.equal(h.sockets.length, 1)
})

test('with no host the frame keeps its sample data and keeps looking', async () => {
  const h = harness([null, null])
  h.connection.start()
  await settle()

  assert.equal(h.state().link, 'none')
  assert.equal(h.sockets.length, 0)
  assert.equal(h.timers.length, 1)

  h.timers.shift()!.run()
  await settle()
  assert.equal(h.state().link, 'none', 'a host that was never there is not a lost one')

  h.connection.stop()
  h.timers.shift()!.run()
  await settle()
  assert.equal(h.timers.length, 0, 'a stopped connection stops looking')
})

test('the question Hobkin is asking is held until it is answered, put off, or the host goes away', () => {
  const question = { id: 'q1', from: 'hobkin', question: 'Ship it?', choices: [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }], other: true, askedAt: 1, expiresAt: 30001 }
  let state = applyHostMessage(initialHostState, hello('/home/one'))
  assert.equal(state.question, null)

  state = applyHostMessage(state, { type: 'ask', question })
  assert.deepEqual(state.question, question)
  // State moving on leaves the question alone.
  state = applyHostMessage(state, everything(1, false, []))
  assert.deepEqual(state.question, question)
  assert.equal(applyHostMessage(state, { type: 'ask', question: null }).question, null)

  // A host that went away is not waiting for this answer any more. A new one says what it is asking.
  assert.equal(applyLink(state, 'lost').question, null)
  assert.equal(applyHostMessage(state, hello('/home/one')).question, null)
})

const address = { url: 'ws://127.0.0.1:5188', token: 't' }
const request = (id: string, action: UiDriveAction = { kind: 'state' }, home = '/home/one', windowId = 'window-one', expiresAt = Date.now() + 5000): HostMessage => ({
  type: 'ui-request', id, home, windowId, action, expiresAt,
})
const driveView: UiDriveView = { screen: 'home', revision: 0, visible: true, focus: null, overlay: null, selection: null }
const receipts = (socket: FakeSocket): UiDriveReceipt[] => socket.sent.map(text => JSON.parse(text))

test('only opted-in authenticated window requests run, using the exact hello home and closed action vocabulary', async () => {
  let created = 0
  const actions: UiDriveAction[] = []
  const factory = () => {
    created++
    return { run: async (action: UiDriveAction) => { actions.push(action); return { ok: true as const, view: driveView } }, dispose() {} }
  }
  const h = harness([address], factory)
  h.connection.start()
  await settle()
  const socket = h.sockets[0]!
  assert.equal(socket.url, 'ws://127.0.0.1:5188/?token=t&reads=tails,extend,reports&ui=1')
  socket.receive(request('early'))
  await settle()
  assert.equal(created, 0)
  assert.deepEqual(receipts(socket), [])
  socket.receive({ ...hello('/home/one'), protocol: 2 })
  socket.receive(request('wrong-protocol'))
  await settle()
  assert.equal(created, 0)
  assert.deepEqual(receipts(socket), [])
  socket.receive(hello('/home/one'))
  await settle()
  assert.equal(created, 0, 'hello from an old host does not even load the reader')
  assert.deepEqual(receipts(socket), [])
  socket.receive(request('wrong-home', { kind: 'state' }, '/home/one/'))
  socket.receive(request('invalid', { kind: 'open', screen: 'home', selector: 'body' } as UiDriveAction))
  await settle()
  assert.equal(created, 0)
  assert.deepEqual(actions, [])
  assert.deepEqual(receipts(socket).map(r => r.ok ? null : r.error.code), ['stale', 'invalid'])
  socket.receive(request('read', { kind: 'read', within: 'r:1' }))
  await settle()
  socket.receive(request('other-window', { kind: 'state' }, '/home/one', 'other'))
  await settle()
  assert.equal(created, 1)
  assert.deepEqual(actions, [{ kind: 'read', within: 'r:1' }])
  assert.deepEqual(receipts(socket).filter(r => r.ok), [{ type: 'ui-receipt', id: 'read', ok: true, view: driveView }])

  const old = harness([address])
  old.connection.start()
  await settle()
  old.sockets[0]!.receive(hello('/home/one'))
  old.sockets[0]!.receive(request('not-opted-in'))
  await settle()
  assert.deepEqual(old.sockets[0]!.sent, [])
})

test('an expired or legacy envelope cannot start navigation even on the same live socket', async () => {
  let created = 0
  let navigated = 0
  const h = harness([address], () => {
    created++
    return { run: () => { navigated++; return { ok: true, view: driveView } }, dispose() {} }
  })
  h.connection.start()
  await settle()
  const socket = h.sockets[0]!
  socket.receive(hello('/home/one'))
  const action = { kind: 'open', screen: 'work' } as const
  socket.receive(request('expired', action, '/home/one', 'window-one', Date.now() - 1))
  socket.receive({ type: 'ui-request', id: 'legacy', home: '/home/one', windowId: 'window-one', action })
  await settle()
  assert.equal(created, 0)
  assert.equal(navigated, 0)
  assert.deepEqual(receipts(socket).map(r => r.ok ? null : [r.id, r.error.code]), [['expired', 'timeout'], ['legacy', 'invalid']])
  h.connection.stop()
})

test('lazy resolution after the absolute deadline refuses navigation even before the timer callback', async () => {
  let resolveFactory!: (drive: WindowDrive) => void
  let disposed = 0
  let calls = 0
  const h = harness([address], () => new Promise(resolve => { resolveFactory = resolve }))
  h.connection.start()
  await settle()
  const socket = h.sockets[0]!
  socket.receive(hello('/home/one'))
  const now = Date.now
  const expiry = now() + 5000
  socket.receive(request('resumed', { kind: 'open', screen: 'work' }, '/home/one', 'window-one', expiry))
  try {
    Date.now = () => expiry + 1
    resolveFactory({ run: () => { calls++; return { ok: true, view: driveView } }, dispose() { disposed++ } })
    await settle()
    assert.equal(calls, 0)
    assert.equal(disposed, 1)
    assert.deepEqual(receipts(socket).map(r => r.ok ? null : [r.id, r.error.code]), [['resumed', 'timeout']])
  } finally {
    Date.now = now
    h.connection.stop()
  }
})

test('an expiring lazy import releases the live socket seat; late resolution cannot navigate or complete on a replacement', async () => {
  let resolveFactory!: (drive: WindowDrive) => void
  let disposed = 0
  const actions: UiDriveAction[] = []
  const adapter = (): WindowDrive => ({ run: action => { actions.push(action); return { ok: true, view: driveView } }, dispose() { disposed++ } })
  let created = 0
  const h = harness([address, address], () => ++created === 1 ? new Promise(resolve => { resolveFactory = resolve }) : adapter())
  h.connection.start()
  await settle()
  const first = h.sockets[0]!
  first.receive(hello('/home/one'))
  const action = { kind: 'open', screen: 'work' } as const
  first.receive(request('expired-import', action, '/home/one', 'window-one', Date.now() + 40))
  await settle()
  assert.equal(created, 1, 'the import begins before expiry')
  await new Promise(resolve => setTimeout(resolve, 80))
  assert.deepEqual(receipts(first).map(r => r.ok ? null : [r.id, r.error.code]), [['expired-import', 'timeout']])
  assert.deepEqual(actions, [])
  first.receive(request('fresh', { kind: 'state' }))
  await settle()
  assert.deepEqual(actions, [{ kind: 'state' }])
  assert.equal(receipts(first).at(-1)?.id, 'fresh')
  first.close()
  h.timers.shift()!.run()
  await settle()
  const second = h.sockets[1]!
  second.receive(hello('/home/one'))
  resolveFactory(adapter())
  await settle()
  assert.equal(disposed, 2)
  assert.deepEqual(actions, [{ kind: 'state' }])
  assert.deepEqual(receipts(second), [])
  assert.deepEqual(receipts(first).map(r => r.id), ['expired-import', 'fresh'])
  h.connection.stop()
})

test('socket and owner epoch revoke pending work, including delayed factories, and ignore duplicates', async () => {
  let resolveFactory!: (drive: WindowDrive) => void
  let resolveRun!: (value: { ok: true; view: UiDriveView }) => void
  const signals: AbortSignal[] = []
  let disposed = 0
  let calls = 0
  const adapter = () => ({
    run: (_action: UiDriveAction, signal?: AbortSignal) => {
      calls++
      if (signal) signals.push(signal)
      return new Promise<{ ok: true; view: UiDriveView }>(resolve => { resolveRun = resolve })
    },
    dispose() { disposed++ },
  })
  let factoryCalls = 0
  const h = harness([address, address], () => ++factoryCalls === 1 ? new Promise(resolve => { resolveFactory = resolve }) : adapter())
  h.connection.start()
  await settle()
  const first = h.sockets[0]!
  first.receive(hello('/home/one'))
  first.receive(request('first'))
  await settle()
  first.close()
  resolveFactory(adapter())
  await settle()
  assert.equal(disposed, 1)
  assert.equal(calls, 0)
  assert.deepEqual(first.sent, [])
  h.timers.shift()!.run()
  await settle()
  const second = h.sockets[1]!
  second.receive(hello('/home/one'))
  second.receive(request('pending'))
  await settle()
  second.receive(request('pending'))
  second.receive(request('collision'))
  await settle()
  assert.equal(calls, 1)
  assert.deepEqual(receipts(second).map(r => r.id), ['collision'])
  second.receive({ type: 'state', rev: 1, owner: { state: 'opening' } })
  assert.equal(signals[0]?.aborted, true)
  assert.equal(disposed, 2)
  resolveRun({ ok: true, view: driveView })
  await settle()
  assert.deepEqual(receipts(second).map(r => r.id), ['collision'])
  h.connection.stop()
})


test('hello changes, manual takeover, and stop never let an old request satisfy another epoch', async () => {
  let disposed = 0
  let created = 0
  const pending: { signal?: AbortSignal; resolve: (value: Awaited<ReturnType<WindowDrive['run']>>) => void }[] = []
  const h = harness([address], () => {
    created++
    return { run: (_action, signal) => new Promise(resolve => pending.push({ signal, resolve })), dispose() { disposed++ } }
  })
  h.connection.start()
  await settle()
  const socket = h.sockets[0]!
  socket.receive(hello('/home/one'))
  socket.receive(request('old'))
  await settle()
  socket.receive(hello('/home/two'))
  assert.equal(disposed, 1)
  assert.equal(pending[0]!.signal?.aborted, true)
  socket.receive(request('new', { kind: 'open', screen: 'work' }, '/home/two'))
  await settle()
  assert.equal(created, 2)
  pending[0]!.resolve({ ok: true, view: driveView })
  // The mounted reader, not the transport, decides that the user manually superseded navigation.
  const stale = { ok: false as const, error: { code: 'stale', message: 'The window or its view has changed.' } }
  pending[1]!.resolve(stale)
  await settle()
  assert.deepEqual(receipts(socket), [{ type: 'ui-receipt', id: 'new', ...stale }])
  socket.receive(request('new', { kind: 'open', screen: 'work' }, '/home/two'))
  socket.receive(request('stop', { kind: 'read', within: 'old-ref' }, '/home/two'))
  await settle()
  assert.equal(pending.length, 3)
  // The browser's close event may arrive later; stop itself revokes the work now.
  socket.close = () => { socket.closed = true }
  h.connection.stop()
  assert.equal(disposed, 2)
  assert.equal(pending[2]!.signal?.aborted, true)
  pending[2]!.resolve({ ok: true, view: driveView })
  await settle()
  assert.deepEqual(receipts(socket), [{ type: 'ui-receipt', id: 'new', ...stale }])
})

test('a pending report landing consults the socket deadline even before the timeout callback runs', async () => {
  let resume!: () => void
  let delayedSelections = 0
  const h = harness([address], () => ({ dispose() {}, async run(_action, _signal, ready) {
    await new Promise<void>(resolve => { resume = resolve })
    assert.ok(ready, 'the authenticated owner supplies the absolute/monotonic deadline predicate')
    if (ready()) delayedSelections++
    return {ok:true, view:driveView}
  } }))
  const now = Date.now
  try {
    h.connection.start(); await settle()
    const socket = h.sockets[0]!
    socket.receive(hello('/home/one'))
    const expiry = now() + 3000
    socket.receive(request('part', {kind:'open-report', id:'fixture', part:'full'}, '/home/one', 'window-one', expiry))
    await settle()
    Date.now = () => expiry + 1
    resume(); await settle()
    assert.equal(delayedSelections, 0)
    assert.deepEqual(receipts(socket).map(r => r.ok ? null : [r.id, r.error.code]), [['part', 'timeout']])
  } finally { Date.now = now; h.connection.stop() }
})

// The socket passes the absolute deadline to precisely the newly reviewed action kinds.
test('layout receives the wire deadline but unrelated shell actions retain their two-argument adapter shape', async () => {
  const calls: number[] = []
  let resize = 0
  const clock = Date.now
  const h = harness([address], () => ({ dispose() {}, run(...args) {
    calls.push(args.length)
    if (args[0].kind === 'layout') {
      Date.now = () => expiry + 1
      if (args[2]?.() ?? true) resize++
    }
    return {ok:true, view:driveView}
  } }))
  const expiry = clock() + 3000
  try {
    h.connection.start(); await settle()
    const socket = h.sockets[0]!
    socket.receive(hello('/home/one'))
    socket.receive(request('legacy', {kind:'shell',op:'menu-list'})); await settle()
    socket.receive(request('layout', {kind:'layout',op:'show'}, '/home/one', 'window-one', expiry)); await settle()
    assert.equal(resize, 0)
    assert.deepEqual(calls, [2,3])
    assert.deepEqual(receipts(socket).map(r => [r.id, r.ok ? 'ok' : r.error.code]), [['legacy','ok'],['layout','timeout']])
  } finally { Date.now = clock; h.connection.stop() }
})

test('all native B22 families receive the exact request deadline before an effect', async () => {
  const calls: string[]=[]
  let effects=0,expiry=0
  const clock=Date.now
  const h=harness([address],()=>({dispose(){},run(action,_signal,ready){
    calls.push(action.kind)
    Date.now=()=>expiry+1
    if(ready?.()??true)effects++
    return {ok:true,view:driveView}
  }}))
  try{
    h.connection.start();await settle();const socket=h.sockets[0]!
    socket.receive(hello('/home/one'))
    const actions=[{kind:'native-window',op:'hide'},{kind:'alerts',op:'status'},{kind:'update-window',op:'status'}] as const
    for(const [index,action] of actions.entries()){
      expiry=clock()+3000
      socket.receive(request(`native-${index}`,action,'/home/one','window-one',expiry));await settle()
      Date.now=clock
    }
    assert.deepEqual(calls,['native-window','alerts','update-window'])
    assert.equal(effects,0)
    assert.deepEqual(receipts(socket).map(r=>[r.id,r.ok?'ok':r.error.code]),actions.map((_,i)=>[`native-${i}`,'timeout']))
  }finally{Date.now=clock;h.connection.stop()}
})

test('native reload consumes only its queued live receipt; protected state, stale seat and failed send never reload', async()=>{
 const {createUiDrive}=await import('../src/app/ui-drive.ts')
 const {driveNativeWindow}=await import('../src/app/native-window.ts')
 const clock=Date.now
 for(const scenario of ['success','protected','send-failure','expiry-after-send','takeover-after-send','disconnected'] as const){
  const order:string[]=[];let protectedState=scenario==='protected',takeover=0
  const state={visible:true,focused:true,fullscreen:false,minimized:false,maximized:false}
  const owner={}
  let release:(()=>void)|undefined
  const h=harness([address],()=>createUiDrive({
   observe:()=>({screen:'home',routeKey:'home',owner,visible:true,focus:null,overlay:null,selection:null,controls:[]}),currentScreen:()=> 'home',navigate:()=>assert.fail('no navigation'),subscribeView:()=>()=>{},wait:async()=>{},takeover:()=>takeover,
   canReload:()=>!protectedState,
   reloadWindow:()=>{order.push('reload')},
   driveNativeWindow:async(action,mayAct)=>{
    if(scenario==='disconnected')await new Promise<void>(resolve=>{release=resolve})
    return driveNativeWindow(action,mayAct,{shell:async()=>state,recovery:()=> 'ready',retry:()=>false,canReload:()=>!protectedState})
   },
  }))
  const expiry=clock()+3000
  try{
   h.connection.start();await settle();const socket=h.sockets[0]!
   socket.receive(hello('/home/one'))
   const send=socket.send.bind(socket)
   socket.send=data=>{
    const message=JSON.parse(data)
    if(message.type==='ui-receipt'){
     if(scenario==='send-failure')throw Error('wire closed')
     order.push('receipt')
     if(scenario==='expiry-after-send')Date.now=()=>expiry+1
     if(scenario==='takeover-after-send'){takeover++;protectedState=true}
    }
    send(data)
   }
   socket.receive(request('reload-one',{kind:'native-window',op:'reload'},'/home/one','window-one',expiry))
   if(scenario==='disconnected'){await settle();socket.close();release?.()}
   await settle()
   Date.now=clock
   const results=receipts(socket)
   if(scenario==='success'){
    assert.deepEqual(order,['receipt','reload']);assert.equal(results.length,1)
    assert.ok(results[0]?.ok);if(results[0]?.ok)assert.equal(results[0].view.nativeWindow?.effect,'reload-requested')
   }else if(scenario==='protected'){
    assert.deepEqual(order,['receipt']);assert.equal(results.length,1);assert.ok(!results[0]?.ok)
   }else if(scenario==='expiry-after-send'||scenario==='takeover-after-send'){
    assert.deepEqual(order,['receipt']);assert.equal(results.length,1)
   }else{assert.deepEqual(order,[]);assert.equal(results.length,0)}
  }finally{Date.now=clock;h.connection.stop()}
 }
})

test('send guards non-OPEN readyState and send errors, and stop nulls the socket and rejects pending commands', async () => {
  const h = harness([address])
  h.connection.start()
  await settle()
  const socket = h.sockets[0]!

  // CONNECTING (0), CLOSING (2), CLOSED (3) must return false without invoking socket.send or throwing.
  for (const state of [0, 2, 3]) {
    socket.readyState = state
    assert.equal(h.connection.send({ type: 'presence', focused: true, typing: false }), false, `readyState=${state}`)
    await assert.rejects(
      h.connection.command('conversation.send', { text: 'early' }),
      (error: unknown) => error instanceof CommandError && error.code === 'disconnected',
    )
  }
  assert.deepEqual(socket.sent, [])

  // OPEN (1): if socket.send throws synchronously, send() catches it and returns false cleanly.
  socket.readyState = 1
  const realSend = socket.send.bind(socket)
  socket.send = () => { throw new DOMException('Still in CONNECTING state', 'InvalidStateError') }
  assert.equal(h.connection.send({ type: 'presence', focused: true, typing: false }), false)
  socket.send = realSend
  assert.equal(h.connection.send({ type: 'presence', focused: true, typing: false }), true)
  assert.equal(socket.sent.length, 1)

  // stop() must null the socket immediately and reject waiting commands even when close() delays onclose.
  const waiting = h.connection.command('conversation.send', { text: 'in flight' })
  socket.close = () => { socket.closed = true }
  h.connection.stop()
  assert.equal(h.connection.send({ type: 'presence', focused: false, typing: false }), false, 'socket nulled on stop')
  await assert.rejects(
    waiting,
    (error: unknown) => error instanceof CommandError && error.code === 'disconnected' && error.mayHaveRun === true,
  )
})
