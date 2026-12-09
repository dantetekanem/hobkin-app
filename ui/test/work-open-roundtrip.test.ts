import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chooseProject, fileItem, proposeProject, readProjects, readMode } from 'hobkin/src/cli/work/store.mjs'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('public Work navigation attests a mounted tab, filter and workload setting without enabling Work', { timeout: 60_000 }, async t => {
  const directory = temporaryDirectory(t)
  const home = join(directory, 'home')
  const folder = join(directory, 'harbor')
  mkdirSync(folder)
  const { slug } = chooseProject(home, folder, 'important')
  const waiting=join(directory,'waiting'); mkdirSync(waiting); proposeProject(home,{name:'waiting',path:waiting,level:'important'})
  fileItem(home, slug, { key: 'fixture', kind: 'fix', title: 'Fixture work', brief: 'No workers.' })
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
  const { useWorkTab } = await import('../src/features/work/tab.ts')
  const { useProjectChoice } = await import('../src/features/work/project-choice.ts')
  const old = [hostStore.getState(), useView.getState(), useSetup.getState(), useTour.getState(), useVoice.getState(), useWorkTab.getState(), useProjectChoice.getState()] as const
  afterTest(t, () => {
    hostStore.setState(old[0], true); useView.setState(old[1], true); useSetup.setState(old[2], true)
    useTour.setState(old[3], true); useVoice.setState(old[4], true); useWorkTab.setState(old[5], true); useProjectChoice.setState(old[6], true)
  })
  useView.setState({ screen: 'home', spotlight: false, veil: null, trail: [] })
  useSetup.setState({ open: false }); useTour.setState({ open: false }); useVoice.setState({ open: false })
  useWorkTab.getState().choose('work'); useProjectChoice.getState().choose(null)
  // Simulate painting the ordinary controls and browser events, not an open-work handler or a receipt.
  // Clicks drive the same Work tab and chip stores as the React controls. Only a sheet's local onClick is simulated.
  let settingClicks = 0
  let discoveryClicks=0
  let discoveryRow: ReturnType<typeof page.element> | undefined
  let folderInput: ReturnType<typeof page.element> | undefined
  let nestedDialog: ReturnType<typeof page.element> | undefined
  let coverNextSheet = false
  let changeNextSheet: (() => void) | undefined
  let popup: ReturnType<typeof page.element> | undefined
  let setting: ReturnType<typeof page.element> | undefined
  const query = page.document.querySelectorAll.bind(page.document)
  page.document.querySelectorAll = ((selector: string) => {
    if (selector === '[data-active-canvas-screen="work"] [data-canvas-screen="work"] > [data-ui-drive-content]') return page.mounted() === 'work' ? [page.content()] : []
    if (popup && (selector.includes('[data-ui-drive-overlay]') || selector.includes('[role="dialog"]'))) return [...query(selector), popup, ...(nestedDialog && selector.includes('[role="dialog"]') ? [nestedDialog] : [])]
    return query(selector)
  }) as unknown as typeof page.document.querySelectorAll
  const mountWork = () => {
    page.mount('work')
    const content = page.content()
    const root = page.element({ workDriveRoot: '' }); root.parentElement = content
    const oldQuery = content.querySelectorAll
    content.querySelectorAll = selector => selector === '[data-work-drive-root]' ? [root] : selector === '[data-ui-drive-tab]' ? tabs : oldQuery(selector)
    const button = (attrs: Record<string, string>, click: () => void, parent = root) => {
      const element = page.element(); element.parentElement = parent
      for (const [name, value] of Object.entries(attrs)) element.attrs.set(name, value)
      return Object.assign(element, { click, scrollIntoView: () => {} })
    }
    const tabs = (['work', 'reviews', 'numbers'] as const).map(tab => button({ role: 'tab', 'data-ui-drive-tab': tab }, () => useWorkTab.getState().choose(tab)))
    const chips = [null, slug].map(project => button({ role: 'radio', 'data-slug': project ?? '' }, () => useProjectChoice.getState().choose(project)))
    const workload = button({ 'data-work-workload': '' }, () => {
      // Paint separately from the click as a React commit would do.
      queueMicrotask(() => {
        popup = page.element({ uiDriveOverlay: 'detail-workload' })
        popup.attrs.set('data-open', ''); popup.attrs.set('role', 'dialog')
        const row = page.element({ setting: 'dailyTokens' }); row.parentElement = popup
        setting = button({ role: 'button' }, () => settingClicks++, row)
        row.selectors.set('button:not(:disabled), input:not(:disabled), [role="spinbutton"]', setting)
        popup.querySelectorAll = selector => selector === '[data-setting]' ? [row] : []
        if (coverNextSheet) { nestedDialog = page.element(); nestedDialog.attrs.set('role','alertdialog'); nestedDialog.parentElement = popup }
        changeNextSheet?.()
        page.changed()
      })
    })
    const discover=button({'data-work-discover':''},()=>queueMicrotask(()=>{
      popup=page.element({uiDriveOverlay:'detail-discover'});popup.parentElement=root
      discoveryRow=button({'data-world-project':'waiting'},()=>discoveryClicks++,popup)
      popup.querySelectorAll=selector=>selector==='[data-world-project]'?[discoveryRow]:[]
      page.changed()
    }))
    const newProject=button({'data-new-project':''},()=>queueMicrotask(()=>{
      popup=page.element({uiDriveOverlay:'detail-new-project'});popup.attrs.set('data-open','');popup.attrs.set('role','dialog')
      folderInput=button({'data-new-folder':''},()=>discoveryClicks++,popup)
      popup.selectors.set('input[data-new-folder]',folderInput)
      page.changed()
    }))
    root.querySelectorAll = selector => [...tabs, ...chips, workload,discover,newProject].filter(node => node.matches(selector))
    const draw = () => {
      for (const tab of tabs) tab.attrs.set('aria-selected', String(tab.getAttribute('data-ui-drive-tab') === useWorkTab.getState().tab))
      for (const chip of chips) chip.attrs.set('aria-checked', String(chip.getAttribute('data-slug') === (useProjectChoice.getState().slug ?? '')))
      page.changed()
    }
    draw()
    afterTest(t, useWorkTab.subscribe(draw)); afterTest(t, useProjectChoice.subscribe(draw))
  }
  afterTest(t, useView.subscribe(({ screen }, prev) => {
    if (screen !== prev.screen) queueMicrotask(() => { if (screen === 'work') mountWork(); else page.mount(screen) })
  }))
  let state = initialHostState
  let ready!: () => void
  const live = new Promise<void>(resolve => { ready = resolve })
  const publish = () => {
    hostStore.setState(state, true)
    if (isLive(state) && state.snapshotReady && state.snapshot.connection === 'connected' && state.work?.projects.some(project => project.slug === slug)) ready()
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
  try { await live; assert.ok(state.work?.projects.some(project => project.slug === slug), 'owner published the real Work project') } finally { clearTimeout(timer) }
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
  const plain = await success('open', 'work', '--json')
  assert.equal(plain.view.screen, 'work')
  assert.equal(page.mounted(), 'work')
  const open = async (...args: string[]) => {
    const result = await success('open', 'work', ...args, '--json')
    assert.equal(result.home, home); assert.equal(result.windowId, plain.windowId)
    return result.view
  }
  assert.deepEqual((await open('--tab', 'statistics')).work, { tab: 'statistics' })
  assert.equal(useWorkTab.getState().tab, 'numbers')
  assert.deepEqual((await open('--project', slug)).work, { tab: 'work', project: slug })
  assert.equal(useProjectChoice.getState().slug, slug)
  assert.deepEqual((await open('--all-projects')).work, { tab: 'work', project: null })
  assert.equal(useProjectChoice.getState().slug, null)
  const load = await open('--section', 'workload', '--item', 'dailyTokens')
  assert.deepEqual(load.work, { tab: 'work', project: null, section: 'workload', item: 'dailyTokens' })
  assert.deepEqual(load.overlayStack, ['detail-workload'])
  assert.ok(setting && page.activeElement() === setting)
  assert.equal(settingClicks, 0, 'navigation must not click the setting')
  assert.notEqual((await run('open','work','--tab','reviews','--json')).code,0,'an existing Work sheet is not an overlay exemption')
  const dismiss = () => { popup = nestedDialog = undefined; page.changed() }
  dismiss()
  const listed=await success('work','discovery','list')
  assert.equal(listed.projects.find((row:{slug:string})=>row.slug==='waiting')?.state,'proposed')
  assert.deepEqual((await open('--section','discovery','--item','waiting')).work,{tab:'work',project:null,section:'discovery',item:'waiting'})
  assert.equal(page.activeElement(),discoveryRow)
  assert.equal(discoveryClicks,0,'read/focus never takes the project')
  dismiss()
  assert.deepEqual((await open('--new-project')).work,{tab:'work',project:null,section:'new-project'})
  assert.ok(folderInput && page.activeElement()===folderInput,'new project opens the exact focused folder input')
  assert.equal(discoveryClicks,0,'opening the form never picks a folder')
  dismiss()
  assert.equal(readProjects(home).find(row=>row.slug==='waiting')?.state,'proposed')
  coverNextSheet = true
  assert.notEqual((await run('open','work','--section','workload','--item','dailyTokens','--json')).code,0,'an unmarked protected dialog nested inside the newly opened sheet must refuse')
  dismiss()
  coverNextSheet = false
  changeNextSheet = () => useWorkTab.getState().choose('reviews')
  assert.notEqual((await run('open','work','--section','workload','--item','dailyTokens','--json')).code,0,'a changed tab after the reviewed trigger must not certify the original landing')
  assert.equal(useWorkTab.getState().tab, 'reviews')
  dismiss()
  changeNextSheet = () => useProjectChoice.getState().choose(slug)
  assert.notEqual((await run('open','work','--all-projects','--section','workload','--item','dailyTokens','--json')).code,0,'a changed project after the reviewed trigger must not certify the original landing')
  assert.equal(useProjectChoice.getState().slug, slug)
  assert.equal(settingClicks,0)
  await assertOff()
  assert.deepEqual(readMode(home), mode)
  assert.deepEqual(state.snapshot.runs, runs, 'navigation must not create even a completed run')
})
