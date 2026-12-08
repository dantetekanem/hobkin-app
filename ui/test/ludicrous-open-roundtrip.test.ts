import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chooseProject, fileItem, readMode } from 'hobkin/src/cli/work/store.mjs'
import { atomicJson } from 'hobkin/src/cli/config.mjs'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

for (const seeded of [false,true]) test(`public Ludicrous opening selects the rendered ${seeded ? 'final run' : 'preflight draft'} without invoking native Plan, Go or Stop`, { timeout: 60_000 }, async t => {
  const directory = temporaryDirectory(t)
  const home = join(directory, 'home')
  const folder = join(directory, 'harbor')
  mkdirSync(folder)
  const { slug } = chooseProject(home, folder, 'important')
  fileItem(home, slug, { key: 'fixture', kind: 'fix', title: 'Fixture work', brief: 'No workers.' })
  const id = 'fixture-run'
  const result = {url:'https://example.invalid/pull/17', draft:true}
  const runPath = join(home,'ludicrous',id,'run.json')
  if (seeded) {
    // Publication fixture only: a real planner, build, commit, transfer or PR is never invoked.
    atomicJson(runPath,{id,slug,name:'Harbor',folder,remote:null,base:'main',branch:'ludicrous/harbor',idea:'Fixture',tier:30,phase:'done',step:null,round:null,planned:true,approved:true,answers:{},startedAt:'2026-11-27T12:00:00.000Z',buildingSince:null,builtMs:0,waitingUntil:null,stoppedAt:null,doneAt:'2026-11-27T12:00:00.000Z',spawned:0,tokens:0,pr:result,lines:[]})
    atomicJson(join(home,'ludicrous','current.json'),{run:id})
    atomicJson(join(folder,'_specs','ludicrous','plan.json'),{areas:[{id:'foundation',name:'Foundation',depends:[],summary:null}],questions:[]})
  }
  const savedRun = seeded ? readFileSync(runPath) : null
  let modelCalls = 0
  const host = await hostFor(t, { root: home, integrationFolder: [], keychain: false, scripted: { reply: () => { modelCalls++; return { text: 'Unexpected model call' } } } })
  const page = mountedPage()
  const priorLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
  const priorObserver = Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver')
  if (!priorLocation) Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '' } })
  Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: page.Observer })
  afterTest(t, () => {
    if (!priorLocation) Reflect.deleteProperty(globalThis, 'location')
    if (priorObserver) Object.defineProperty(globalThis, 'MutationObserver', priorObserver)
    else Reflect.deleteProperty(globalThis, 'MutationObserver')
  })
  const { createMountedUiDrive } = await import('../src/app/ui-drive-window.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { useView } = await import('../src/app/view-store.ts')
  const { useSetup } = await import('../src/features/onboarding/store.ts')
  const { useTour } = await import('../src/features/tour/store.ts')
  const { useVoice } = await import('../src/features/voice/store.ts')
  const old = [hostStore.getState(), useView.getState(), useSetup.getState(), useTour.getState(), useVoice.getState()] as const
  afterTest(t, () => {
    hostStore.setState(old[0], true); useView.setState(old[1], true); useSetup.setState(old[2], true)
    useTour.setState(old[3], true); useVoice.setState(old[4], true)
  })
  useView.setState({ screen: 'home', spotlight: false, veil: null, trail: [] })
  useSetup.setState({ open: false }); useTour.setState({ open: false }); useVoice.setState({ open: false })
  // Render the app's actual reviewed markers and commit the local draft selection asynchronously.
  // Native Plan, Go, Stop and result clicks are deliberately fatal if called.
  let danger = 0
  const query = page.document.querySelectorAll.bind(page.document)
  page.document.querySelectorAll = ((selector: string) => selector === '[data-active-canvas-screen="ludicrous"] [data-canvas-screen="ludicrous"] > [data-ui-drive-content]'
    ? page.mounted() === 'ludicrous' ? [page.content()] : [] : query(selector)) as unknown as typeof page.document.querySelectorAll
  let picker: ReturnType<typeof page.element> | undefined
  const mountLudicrous = () => {
    page.mount('ludicrous')
    const content = page.content()
    const root = page.element({ludicrousDriveRoot:'', ludicrousRun:seeded?id:'', ludicrousPhase:seeded?'done':'', ludicrousRunProject:seeded?slug:'', ludicrousDraftProject:''})
    root.parentElement = content
    const oldQuery = content.querySelectorAll
    content.querySelectorAll = selector => selector === '[data-ludicrous-drive-root]' ? [root] : oldQuery(selector)
    const control = Object.assign(page.element({ludicrousProject:''}), {
      value:'', options:[{value:'',disabled:false},{value:slug,disabled:false}], scrollIntoView:()=>{},
      dispatchEvent:(event:Event) => {
        assert.equal(event.type,'change')
        queueMicrotask(()=>{root.dataset.ludicrousDraftProject=control.value;page.changed()})
        return true
      }, click:()=>danger++,
    })
    picker = control
    control.parentElement = root
    const nativeButtons = ['Plan','Go','Stop'].map(name=>Object.assign(page.element(),{textContent:name,click:()=>danger++}))
    const summary = Object.assign(page.element({ludicrousRunSummary:''}),{scrollIntoView:()=>{}})
    summary.parentElement = root
    const link = Object.assign(page.element({ludicrousResult:'true'}),{click:()=>danger++})
    link.attrs.set('href',result.url); link.parentElement = root
    root.querySelectorAll = selector => selector === 'select[data-ludicrous-project]' && !seeded ? [control] : selector === 'button' ? nativeButtons : seeded && selector === '[data-ludicrous-run-summary]' ? [summary] : seeded && selector === 'a[data-ludicrous-result]' ? [link] : []
    page.changed()
  }
  afterTest(t, useView.subscribe(({screen},prev)=>{
    if(screen!==prev.screen) queueMicrotask(()=>{if(screen==='ludicrous') mountLudicrous();else page.mount(screen)})
  }))
  let state = initialHostState
  let ready!: () => void
  const live = new Promise<void>(resolve => { ready = resolve })
  const publish = () => {
    hostStore.setState(state, true)
    if (isLive(state) && state.snapshotReady && state.snapshot.connection === 'connected' && state.work?.projects.some(project => project.slug === slug) && state.ludicrous) ready()
  }
  const connection = new HostConnection({
    discover: async () => ({ url: host.url, token: host.token }),
    createSocket: url => new WebSocket(url, { headers: { origin: DEV_UI_ORIGIN } } as unknown as string[]) as unknown as SocketLike,
    onMessage: message => { state = applyHostMessage(state, message); publish() },
    onLink: link => { state = applyLink(state, link); publish() },
    createUiDrive: () => createMountedUiDrive(page.document),
  })
  afterTest(t, () => connection.stop()); connection.start()
  const timer = setTimeout(ready, 5000)
  try { await live; assert.ok(state.work?.projects.some(project => project.slug === slug), 'owner published the real Work project'); assert.ok(state.ludicrous, 'owner published Ludicrous preflight') } finally { clearTimeout(timer) }
  const run = (...args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, [entry, ...args, '--home', home], { cwd: directory, timeout: 15_000, env: { HOME: directory, HOBKIN_HOME: home, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' } }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
  })
  const success = async (...args: string[]) => {
    const result = await run(...args)
    assert.equal(result.code, 0, `${args.join(' ')}\n${result.stdout}\n${result.stderr}`)
    assert.ok(!result.stdout.includes(host.token))
    return JSON.parse(result.stdout)
  }
  const assertOff = async () => {
    const { on, running } = await success('work', 'status')
    assert.deepEqual({ on, running }, { on: false, running: 0 })
    assert.equal(modelCalls, 0)
  }
  await assertOff()
  const mode = readMode(home)
  const runs = structuredClone(state.snapshot.runs)
  const before = state.ludicrous
  const opened = await success('open', 'ludicrous', '--project', slug, '--source', seeded?'run':'preflight', ...(seeded?['--run',id,'--phase','done']:[]), '--json')
  assert.equal(opened.home,home)
  assert.equal(page.mounted(),'ludicrous')
  assert.deepEqual(opened.view.ludicrous,seeded?{source:'run',project:slug,run:id,phase:'done',result}:{source:'preflight',project:slug})
  if (!seeded) assert.equal(page.activeElement(),picker)
  else assert.notEqual(page.activeElement(),picker)
  assert.equal(danger,0)
  const stateReceipt = await success('ui','state','--json')
  assert.ok(!Object.hasOwn(stateReceipt.view,'ludicrous'),'ordinary state must never publish request-local receipt')
  // Ludicrous contains a native draft editor; generic CLI Back intentionally cannot
  // bypass that page's exit behavior. The native view retains its normal trail.
  assert.equal(useView.getState().trail.at(-1)?.screen, 'home')
  assert.notEqual((await run('ui','back','--json')).code,0)
  useView.getState().back()
  await Promise.resolve()
  assert.equal(page.mounted(),'home')
  assert.notEqual((await run('open','ludicrous','--run','missing','--json')).code,0)
  assert.equal(page.mounted(),'home')
  page.dialog(true)
  assert.notEqual((await run('open','ludicrous','--project',slug,'--json')).code,0)
  page.dialog(false)
  assert.equal(page.mounted(),'home')
  assert.equal(danger,0)
  await assertOff()
  assert.deepEqual(readMode(home),mode)
  assert.equal(state.ludicrous?.run,before?.run)
  assert.deepEqual(state.snapshot.runs,runs)
  if (seeded) assert.deepEqual(readFileSync(runPath),savedRun)
})
