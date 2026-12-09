import { expect, test } from 'bun:test'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'

function fixture() {
  const home = {}, reports = {}, control = {}
  let observation: UiDriveObservation = { screen: 'home', owner: home, visible: true, focus: null, overlay: null, selection: null, controls: [{ key: 'reports', owner: control, role: 'button', label: 'Reports', disabled: false }] }
  let intended = 'home'
  let requests = 0
  let clock = 0
  const listeners = new Set<() => void>()
  let advance = () => { observation = { ...observation, screen: intended, owner: reports } }
  const drive = createUiDrive({
    observe: () => observation, currentScreen: () => intended,
    navigate: (screen) => { requests++; intended = screen; listeners.forEach(listener => listener()) },
    subscribeView: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    wait: async () => { clock += 1000; advance() },
    now: () => clock,
  })
  return { drive, update: (patch: Partial<UiDriveObservation>) => { observation = { ...observation, ...patch } }, advanceWith: (fn: () => void) => { advance = fn }, requests: () => requests, changeRoute: (screen: string) => { intended = screen; listeners.forEach(listener => listener()) } }
}

test('reads curated opaque refs and refuses refs after a mounted owner/selection/epoch changes', async () => {
  const f = fixture()
  const first = await f.drive.run({ kind: 'read' })
  expect(first.ok).toBe(true)
  if (!first.ok) return
  const ref = first.view.controls![0]!.ref
  expect(first.view.focus).toBeNull()
  expect(ref).not.toContain('reports')
  const within = await f.drive.run({ kind: 'read', within: ref })
  expect(within.ok).toBe(true)
  f.update({ selection: 'another-entity' })
  expect(await f.drive.run({ kind: 'read', within: ref })).toMatchObject({ ok: false, error: { code: 'stale' } })
  const selected = await f.drive.run({ kind: 'state' })
  if (!selected.ok || !selected.view.selection) throw new Error('Expected selected entity')
  expect(selected.view.selection).not.toContain('another-entity')
  expect(await f.drive.run({ kind: 'read', within: selected.view.selection })).toMatchObject({ ok: false, error: { code: 'stale' } })
  f.update({ focus: 'screen' })
  expect(await f.drive.run({ kind: 'state' })).toMatchObject({ ok: true, view: { selection: selected.view.selection, focus: 'screen' } })
  expect(await fixture().drive.run({ kind: 'read', within: ref })).toMatchObject({ ok: false, error: { code: 'stale' } })
})

test('opening waits for the actual mounted owner and is idempotent', async () => {
  const f = fixture()
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: true, view: { screen: 'reports', visible: true } })
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: true, view: { screen: 'reports' } })
  expect(f.requests()).toBe(1)
})

test('never navigates behind the protected overlay or a hidden window', async () => {
  const f = fixture()
  f.update({ overlay: 'dialog' })
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  const read = await f.drive.run({ kind: 'read' })
  expect(read).toMatchObject({ ok: true, view: { overlay: 'dialog', controls: [] } })
  f.update({ overlay: null, visible: false })
  expect(await f.drive.run({ kind: 'state' })).toMatchObject({ ok: true, view: { visible: false, focus: null } })
  expect(await f.drive.run({ kind: 'read' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  expect(f.requests()).toBe(0)
})

test('open fails rather than certifying a competing navigation or cancelled epoch', async () => {
  const f = fixture()
  f.advanceWith(() => f.update({ overlay: 'dialog' }))
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  const g = fixture()
  const pending = g.drive.run({ kind: 'open', screen: 'reports' })
  g.drive.dispose()
  expect(await pending).toMatchObject({ ok: false, error: { code: 'stale' } })
  const h = fixture()
  h.advanceWith(() => { h.changeRoute('work'); h.changeRoute('reports') })
  expect(await h.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'stale' } })
})

test('disabled or missing rendered control is not navigable', async () => {
  const f = fixture()
  f.update({ controls: [{ key: 'reports', owner: {}, role: 'button', label: 'Reports', disabled: true }] })
  expect(await f.drive.run({ kind: 'read' })).toMatchObject({ ok: true, view: { controls: [{ disabled: true }] } })
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  f.update({ controls: [] })
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  expect(f.requests()).toBe(0)
})

test('missing mount times out without a second navigation, and does not accept overlapping requests', async () => {
  const f = fixture()
  f.advanceWith(() => f.update({ screen: 'unavailable', owner: null }))
  const pending = f.drive.run({ kind: 'open', screen: 'reports' })
  expect(await f.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
  expect(await pending).toMatchObject({ ok: false, error: { code: 'timeout' } })
  expect(f.requests()).toBe(1)
})

test('all seven named destinations open only through an entitled navigation path', async () => {
  const destinations = ['home', 'reports', 'routines', 'actions', 'work', 'settings', 'integrations'] as const
  const f = fixture()
  f.update({ controls: destinations.filter(key => key !== 'integrations').map(key => ({ key, owner: {}, role: 'button', label: key, disabled: false })), shortcuts: ['integrations'] })
  for (const screen of destinations) {
    expect(await f.drive.run({ kind: 'open', screen })).toMatchObject({ ok: true, view: { screen, visible: true } })
  }
  expect(f.requests()).toBe(6)
})

test('state does not invent a mount and read refuses the unavailable screen', async () => {
  const f = fixture()
  f.update({ owner: null, screen: 'unavailable' })
  expect(await f.drive.run({ kind: 'state' })).toMatchObject({ ok: true, view: { screen: 'unavailable', focus: null, selection: null } })
  expect(await f.drive.run({ kind: 'read' })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
})

test('click resolves only a read-issued rendered route and waits for its owner', async () => {
  const f = fixture()
  const read = await f.drive.run({ kind: 'read' })
  if (!read.ok) throw new Error('Expected mounted read')
  const ref = read.view.controls![0]!.ref
  const forged = `${ref}x`
  expect(await f.drive.run({ kind: 'click', ref: forged })).toMatchObject({ ok: false, error: { code: 'stale' } })
  expect(await fixture().drive.run({ kind: 'click', ref })).toMatchObject({ ok: false, error: { code: 'stale' } })
  expect(f.requests()).toBe(0)
  expect(await f.drive.run({ kind: 'click', ref })).toMatchObject({ ok: true, view: { screen: 'reports', visible: true } })
  expect(await f.drive.run({ kind: 'click', ref })).toMatchObject({ ok: false, error: { code: 'stale' } })
  const after = await f.drive.run({ kind: 'read' })
  if (!after.ok) throw new Error('Expected destination read')
  expect(await f.drive.run({ kind: 'click', ref: after.view.controls![0]!.ref })).toMatchObject({ ok: true, view: { screen: 'reports' } })
  expect(f.requests()).toBe(1)
})

test('click refuses disabled, hidden, unrendered, foreign-role and non-route controls without navigation', async () => {
  const rejected = [
    { key: 'reports', owner: {}, role: 'button', label: 'Reports', disabled: true },
    { key: 'reports', owner: {}, role: 'checkbox', label: 'Reports', disabled: false },
    { key: 'approve', owner: {}, role: 'button', label: 'Approve', disabled: false },
  ]
  for (const control of rejected) {
    const f = fixture()
    f.update({ controls: [control] })
    const read = await f.drive.run({ kind: 'read' })
    if (!read.ok) throw new Error('Expected mounted read')
    expect(await f.drive.run({ kind: 'click', ref: read.view.controls![0]!.ref })).toMatchObject({ ok: false, error: { code: 'unavailable' } })
    expect(f.requests()).toBe(0)
  }
  for (const patch of [{ visible: false }, { overlay: 'dialog' }, { controls: [], shortcuts: ['reports'] as const }, { owner: {} }, { routeKey: 'different' }, { controls: [{ key: 'reports', owner: {}, role: 'button', label: 'Reports', disabled: false }] }]) {
    const f = fixture()
    const read = await f.drive.run({ kind: 'read' })
    if (!read.ok) throw new Error('Expected mounted read')
    f.update(patch)
    expect(await f.drive.run({ kind: 'click', ref: read.view.controls![0]!.ref })).toMatchObject({ ok: false, error: { code: 'stale' } })
    expect(f.requests()).toBe(0)
  }
})

test('ref is stale on an owner replacement even if the screen label remains the same', async () => {
  const f = fixture()
  const first = await f.drive.run({ kind: 'read' })
  if (!first.ok) throw new Error('Expected a mounted read')
  f.update({ owner: {} })
  expect(await f.drive.run({ kind: 'read', within: first.view.controls![0]!.ref })).toMatchObject({ ok: false, error: { code: 'stale' } })
  const g = fixture()
  g.advanceWith(() => g.update({ owner: {} }))
  expect(await g.drive.run({ kind: 'open', screen: 'reports' })).toMatchObject({ ok: false, error: { code: 'stale' } })
})

test('a pending shell operation cannot resume under an old entitlement after manual input or a transient modal', async () => {
  for (const interrupt of ['manual', 'nested dialog', 'hidden'] as const) {
    let obs: UiDriveObservation = { screen: 'home', visible: true, owner: {}, focus: null, overlay: null, selection: null, controls: [] }
    let userIntent = 0, attempts = 0, changed = () => {}
    const drive = createUiDrive({
      observe: () => obs, currentScreen: () => 'home', takeover: () => userIntent,
      subscribeView: () => () => {}, navigate: () => {},
      watchObservation: listener => { changed = listener; return () => {} },
      shell: () => () => ++attempts > 1,
      wait: async () => {
        if (interrupt === 'manual') userIntent++
        const previous = obs
        obs = { ...obs, visible: interrupt !== 'hidden', overlay: interrupt === 'nested dialog' ? 'dialog' : null }
        changed()
        obs = previous
        changed()
      },
    })
    try {
      expect(await drive.run({ kind: 'shell', op: 'spotlight' })).toMatchObject({ ok: false, error: { code: interrupt === 'manual' ? 'stale' : 'unavailable' } })
      expect(attempts).toBe(1)
    } finally { drive.dispose() }
  }
})

test('entity openers require a current live row AND matching rendered selection, never a route or previous render alone', async () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'location')
  if (!prior) Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '' } })
  const { mountedShell } = await import('../src/app/shell-window.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { useView } = await import('../src/app/view-store.ts')
  const { useRoutines, routinesHost } = await import('../src/features/routines/store.ts')
  const routineCommand = routinesHost.run
  let routineCommands = 0
  routinesHost.run = async () => { routineCommands++; throw new Error('Detail navigation must never invoke routine commands') }
  const beforeHost = hostStore.getState(), beforeView = useView.getState()
  const shell = mountedShell({} as Document, (_): _ is HTMLElement => false, () => false)
  const obs: UiDriveObservation = { screen:'home', routeKey:'home', owner:{}, visible:true, focus:null, overlay:null, selection:null, controls:[] }
  try {
    hostStore.setState({ home:'fixture', link:'open', owner:{ state:'live', limits:{ images:4, imageBytes:1024 } } })
    hostStore.setState({ snapshotReady:true,
      messages:[{ id:'d1', role:'notice', content:'Fixture', digest:{items:[{id:'line',content:'Entry'}]} }],
      proofs:{runs:[{ id:'p1', spec:'spec', tool:'fixture', workers:1, started:'', outcome:'holds', steps:[], stats:{queue:0, depth:0, distinct:1, generated:1}, rules:[], actions:[] }]},
      work:{enabled:false, folder:null, autoPick:false, held:null, forecast:null, agents:0, agentsAllowed:1, maxAgents:1, queue:[], queued:0, finished:[],
        projects:[{slug:'slug', name:'Test', state:'chosen', priority:'P2', prMode:'off', level:'casual', paused:false, open:0, prs:0, branches:0, left:0, unmerged:0, nextLookAt:null, lookError:null}]},
      snapshot:{ connection:'connected', schedules:['first','second'].map(id => ({ id, title:'Twin routine', enabled:false, cadence:'daily', at:'12:00', timezone:'UTC', harness:'pi', model:null, effort:'medium', cwd:'', context:[], path:'', prompt:'' })), reports:[{id:'r1', title:'Report', outcome:'completed',body:'Test'}] },
    })
    for (const [target, screen, id] of [['project','project','slug'], ['proof','proof','p1'], ['digest','digest','d1'], ['report','reports','r1'], ['routine','routines','second']] as const) {
      const start = target==='proof' ? {...obs,screen:'project',routeKey:'project:slug',selection:'project:slug'} : obs
      if(target==='proof') useView.getState().openProject('slug')
      else useView.setState({screen:'home',trail:[]})
      expect(shell.shell({kind:'shell', op:'open-target', target, id:'missing'}, start)).toBeUndefined()
      expect(useView.getState().screen).toBe(start.screen)
      const schedules = hostStore.getState().snapshot.schedules, runs = hostStore.getState().snapshot.runs
      const routineState = useRoutines.getState().data
      const landed = shell.shell({kind:'shell', op:'open-target', target, id}, start)
      expect(typeof landed).toBe('function')
      if (target === 'routine') {
        expect(useRoutines.getState().openId).toBe('second')
        expect(useRoutines.getState().data).toBe(routineState)
        expect(hostStore.getState().snapshot.schedules).toBe(schedules)
        expect(hostStore.getState().snapshot.runs).toBe(runs)
        expect(routineCommands).toBe(0)
      }
      expect(landed!({...obs, screen})).toBe(false)
      expect(landed!({...obs, screen, selection:`${screen}:another`})).toBe(false)
      expect(landed!({...obs, screen, selection:`${screen}:${id}`})).toBe(true)
      hostStore.setState({link:'lost'})
      expect(landed!({...obs, screen, selection:`${screen}:${id}`})).toBe(false)
      expect(shell.shell({kind:'shell',op:'open-target',target,id},obs)).toBeUndefined()
      hostStore.setState({link:'open'})
    }
  } finally {
    routinesHost.run = routineCommand
    hostStore.setState(beforeHost, true)
    useView.setState(beforeView, true)
    if (!prior) Reflect.deleteProperty(globalThis, 'location')
  }
})
