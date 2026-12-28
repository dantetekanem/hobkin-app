import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chooseProject, fileItem, proposeProject, readProjects, readMode, readItems, updateItem } from 'hobkin/src/cli/work/store.mjs'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

// It runs the real CLI again and again, one after another, and nearly all of its time is those runs. On a busy Mac they take
// longer than a minute, so it has the time CI gives a test.
test('public Work reads, exact Finished sorting/layers, Try it and native handoffs do not enable or start work', { timeout: 120_000 }, async t => {
  const directory = temporaryDirectory(t)
  const home = join(directory, 'home')
  const folder = join(directory, 'harbor')
  mkdirSync(folder)
  const { slug } = chooseProject(home, folder, 'important')
  const waiting=join(directory,'waiting'); mkdirSync(waiting); proposeProject(home,{name:'waiting',path:waiting,level:'important'})
  fileItem(home, slug, { key: 'fixture', kind: 'fix', title: 'Fixture work', brief: 'No workers.' })
  const secondFolder = join(directory, 'ridge'); mkdirSync(secondFolder)
  const other = chooseProject(home, secondFolder, 'important').slug
  const baseHead = '0'.repeat(40), firstHead = 'a'.repeat(40), secondHead = 'b'.repeat(40), oldHead = 'c'.repeat(40)
  const score = Object.fromEntries(['coverage','proof','safety','visibility','rollback'].map((name, i) => [name,{score: i+5, evidence: `${name} evidence`}]))
  const review = (head: string, base: string) => ({kind:'bug-fix',scores:score,head,base,by:'change-review'})
  const finish = (project: string, branch: string, grade: unknown = null) => {
    const {id} = fileItem(home,project,{key:branch,kind:'fix',title:'Same title',brief:'No external actions.'})
    updateItem(home,project,id,{state:'branch',branch, proof:'Saved proof', review:grade} as never)
    return id
  }
  const low = finish(slug,'hobkin/low',review(firstHead,baseHead))
  const layer = finish(slug,'hobkin/high',review(oldHead,firstHead))
  const twin = finish(other,'hobkin/twin')
  const unseen = finish(other,'hobkin/unseen')
  const unit = (branch:string,sha:string,diffBase:string,heldBy:string[]=[]) => ({branch,sha,diffBase,heldBy,kind:'branch',homeActionable:true,behind:0,conflict:false,size:{additions:3,deletions:1,files:1}})
  writeFileSync(join(home,'work','unmerged.json'),JSON.stringify({at:new Date().toISOString(),projects:{[slug]:{open:[unit('hobkin/low',firstHead,baseHead,['hobkin/high']),unit('hobkin/high',secondHead,baseHead)]},[other]:{open:[{...unit('hobkin/twin',oldHead,baseHead),behind:2}]}}}))
  const originalItems = [readItems(home,slug),readItems(home,other)]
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
  const { queueSignature } = await import('../src/features/work/queue-sheet.ts')
  const { useOrderChoice } = await import('../src/features/work/order-choice.ts')
  const { tryItVersion } = await import('../src/features/work/try-it-drive.ts')
  const { mountFinishedDraft } = await import('../src/features/work/finished-action-drive.ts')
  const { finishedActionRowVersion, finishedMenuId } = await import('#shared/protocol/finished-action-navigation.ts')
  const { entriesOf, sortEntries } = await import('../src/features/work/change-list.ts')
  const { useProjectChoice } = await import('../src/features/work/project-choice.ts')
  const old = [hostStore.getState(), useView.getState(), useSetup.getState(), useTour.getState(), useVoice.getState(), useWorkTab.getState(), useProjectChoice.getState(), useOrderChoice.getState()] as const
  afterTest(t, () => {
    hostStore.setState(old[0], true); useView.setState(old[1], true); useSetup.setState(old[2], true)
    useTour.setState(old[3], true); useVoice.setState(old[4], true); useWorkTab.setState(old[5], true); useProjectChoice.setState(old[6], true); useOrderChoice.setState(old[7],true)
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
  let guideRequests = 0
  let rowActions = 0
  let layerOpen = false
  let layerRow: ReturnType<typeof page.element> | undefined
  let replaceOnLayer = false
  let currentOrder: string[] = []
  let nestedDialog: ReturnType<typeof page.element> | undefined
  let coverNextSheet = false
  let changeNextSheet: (() => void) | undefined
  let popup: ReturnType<typeof page.element> | undefined
  let setting: ReturnType<typeof page.element> | undefined
  let focusedAction: ReturnType<typeof page.element> | undefined
  let nativeDraft: (ReturnType<typeof page.element> & {value:string}) | undefined
  let dismissDraft: (() => void) | undefined
  let sheetAllProjects = false
  let queueResponseTone: 'done' | 'refused' | null = 'done'
  let rowResponseTone: 'done' | 'refused' | null = 'refused'
  let previewRowEl: ReturnType<typeof page.element> | undefined
  let sheetOtherRowEl: ReturnType<typeof page.element> | undefined
  let workingAgentEl: ReturnType<typeof page.element> | undefined
  let queueActionClicks = 0
  let closeActionMenu: (() => void) | undefined
  const query = page.document.querySelectorAll.bind(page.document)
  page.document.querySelectorAll = ((selector: string) => {
    if (selector === '[data-active-canvas-screen="work"] [data-canvas-screen="work"] > [data-ui-drive-content]') return page.mounted() === 'work' ? [page.content()] : []
    if (popup && (selector.includes('[data-ui-drive-overlay]') || selector.includes('[role="dialog"]') || popup.matches(selector))) return [...query(selector), popup, ...(nestedDialog && selector.includes('[role="dialog"]') ? [nestedDialog] : [])]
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
    const tabs = (['work', 'numbers'] as const).map(tab => button({ role: 'tab', 'data-ui-drive-tab': tab }, () => useWorkTab.getState().choose(tab)))
    const chips = [null, slug, other].map(project => button({ role: 'radio', 'data-slug': project ?? '' }, () => useProjectChoice.getState().choose(project)))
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
    const workingArea = button({'data-work-section':'working'},()=>rowActions++)
    workingAgentEl = button({'data-agent-node':'work-run-fixture'},()=>rowActions++,workingArea)
    workingArea.querySelectorAll = selector => {
      const hasRun = (hostStore.getState().snapshot.runs ?? []).some(run => run.id === 'work-run-fixture')
      return hasRun && workingAgentEl!.matches(selector) ? [workingAgentEl!] : []
    }
    const queueArea = button({'data-work-section':'queue'},()=>queueActionClicks++)
    const queuePreviewKey = () => hostStore.getState().work?.queue.find(row => row.slug === slug)?.key ?? `look:${slug}`
    const queueOtherKey = () => hostStore.getState().work?.queue.find(row => row.slug === other)?.key ?? `look:${other}`
    previewRowEl = button({'data-queue-row':''},()=>queueActionClicks++,queueArea)
    const pageRespEl = page.element({workQueueResponse:'done'}); pageRespEl.parentElement = queueArea
    const pageDismissEl = button({'data-work-queue-dismiss':''},()=>{ queueResponseTone = null; page.changed() },queueArea)
    const pageRowRespEl = page.element(); pageRowRespEl.parentElement = queueArea
    queueArea.querySelectorAll = selector => {
      previewRowEl!.attrs.set('data-queue-row', queuePreviewKey())
      pageRowRespEl.attrs.set('data-work-queue-row-response', queuePreviewKey())
      pageRowRespEl.attrs.set('data-work-queue-response-tone', rowResponseTone ?? '')
      if (queueResponseTone) pageRespEl.attrs.set('data-work-queue-response', queueResponseTone)
      return [previewRowEl!, ...(queueResponseTone ? [pageRespEl, pageDismissEl] : []), ...(rowResponseTone ? [pageRowRespEl] : [])].filter(n => n.matches(selector))
    }
    const queueSheetButton = button({'data-work-queue':''},()=>queueMicrotask(()=>{
      sheetAllProjects = false
      const sheet = page.element({uiDriveOverlay:'detail-queue'}); sheet.attrs.set('data-open',''); sheet.attrs.set('role','dialog')
      const header = page.element(); header.parentElement = sheet
      const showAll = button({'data-work-queue-show-all':''},()=>{ sheetAllProjects = true; page.changed() },sheet)
      const closeBtn = button({'data-work-queue-close':''},()=>{ popup = undefined; sheet.isConnected = false; page.changed() },sheet)
      const slugRow = button({'data-sheet-row':queuePreviewKey(),'data-work-queue-slug':slug},()=>queueActionClicks++,sheet)
      sheetOtherRowEl = button({'data-sheet-row':queueOtherKey(),'data-work-queue-slug':other},()=>queueActionClicks++,sheet)
      const sheetResp = page.element(); sheetResp.parentElement = sheet
      const sheetDismiss = button({'data-work-queue-dismiss':''},()=>{ queueResponseTone = null; page.changed() },sheet)
      sheet.querySelectorAll = selector => {
        const w = hostStore.getState().work!
        const chosen = sheetAllProjects ? '' : (useProjectChoice.getState().slug ?? '')
        header.attrs.set('data-work-queue-project', chosen)
        header.attrs.set('data-work-queue-signature', queueSignature(w.queue, w.queued))
        if (queueResponseTone) sheetResp.attrs.set('data-work-queue-response', queueResponseTone)
        const rows = chosen ? [slugRow, sheetOtherRowEl!].filter(r => r.getAttribute('data-work-queue-slug') === chosen) : [slugRow, sheetOtherRowEl!]
        const showAllNodes = useProjectChoice.getState().slug && !sheetAllProjects ? [showAll] : []
        const respNodes = queueResponseTone ? [sheetResp, sheetDismiss] : []
        return [header, closeBtn, ...rows, ...showAllNodes, ...respNodes].filter(n => n.matches(selector))
      }
      popup = sheet; page.changed()
    }))
    const area = button({'data-work-section':'finished'},()=>rowActions++)
    const orders = (['easiest','priority','grade','oldest','smallest'] as const).map(value => button({'data-order':value},()=>useOrderChoice.getState().choose(value),area))
    const renderedRows = new Map<string,ReturnType<typeof button>>()
    const projectLayerKey = `${slug}:${layer}`
    const layerChange=hostStore.getState().work!.finished.flatMap(group=>group.changes).find(change=>change.key===projectLayerKey)!
    const layerMarker = button({'data-layer':projectLayerKey,'data-work-action-row':projectLayerKey,'data-work-action-project':slug,'data-work-action-version':finishedActionRowVersion(layerChange),'data-work-head':secondHead,'aria-expanded':'false'},()=>{
      layerOpen = !layerOpen; layerMarker.attrs.set('aria-expanded',String(layerOpen));
      if (replaceOnLayer) {
        const w=hostStore.getState().work!
        hostStore.setState({work:{...w,finished:w.finished.map(group=>({...group,changes:group.changes.map(change=>change.key===projectLayerKey?{...change,head:oldHead}:change)}))}})
      }
      page.changed()
    },area)
    const finishedRows=()=> {
      const work=hostStore.getState().work
      const entries=sortEntries(entriesOf(work?.finished??[]),useOrderChoice.getState().order)
      const changes=entries.flatMap(e=>e.kind==='stack'?e.layers.map(l=>l.change):[e.at.change]); currentOrder=changes.map(c=>c.key)
      const rows=changes.filter(c=>c.key!==projectLayerKey||layerOpen).map(change=>{
        let row=renderedRows.get(change.key)
        if(!row) {
          const version=finishedActionRowVersion(change)
          row=button({'data-change':change.key,[change.key===projectLayerKey?'data-work-action-inline-row':'data-work-action-row']:change.key,'data-work-action-project':change.slug,'data-work-action-version':version,'data-work-head':change.head??'','data-work-expanded':String(change.key===projectLayerKey)},()=>rowActions++,area)
          let field: typeof nativeDraft
          const inline=button({'data-work-action-inline':change.left?'reply':'ask-changes','aria-expanded':'false'},()=>{
            if(field) { field.isConnected=false; field=undefined; inline.attrs.set('aria-expanded','false') }
            else {
              const node=button({'data-work-action-draft':''},()=>rowActions++,row)
              field=Object.assign(node,{value:''})
              const mounted=field
              mountFinishedDraft(mounted as unknown as HTMLTextAreaElement, words=>{mounted.value=words;page.changed();return true})
              nativeDraft=field
              inline.attrs.set('aria-expanded','true'); field.focus()
            }
            page.changed()
          },row)
          if(change.key===projectLayerKey) dismissDraft=()=>inline.click()
          if(change.key===projectLayerKey) focusedAction=inline
          const toggle=button({'data-work-detail-toggle':''},()=>{row!.attrs.set('data-work-expanded',String(row!.getAttribute('data-work-expanded')!=='true'));page.changed()},row)
          const mount=`mount:${change.key}`
          const menuTrigger=button({'data-work-try-menu':change.key,'data-work-action-trigger':change.key,'data-work-action-mount':mount,'data-work-action-version':version,'aria-expanded':'false'},()=>{
            const menu = button({'data-ui-drive-overlay':'menu','data-work-try-popup':change.key,'data-work-action-popup':mount,'data-work-action-version':version,'data-open':'','role':'menu'},()=>rowActions++)
            menu.parentElement=null; popup=menu; menuTrigger.attrs.set('aria-expanded','true')
            closeActionMenu=()=>{ popup=undefined; menu.isConnected=false; menuTrigger.attrs.set('aria-expanded','false'); page.changed() }
            const options=change.choices.map(choice=>button({'data-work-action-option':choice.value,'data-work-action-armed':'false','role':'menuitem'},()=>rowActions++,menu))
            const tryItem=button({'data-work-try-item':change.key},()=>{
              const sheet=button({'data-ui-drive-overlay':'detail-try-it','data-work-try-key':change.key,'data-open':'','role':'dialog'},()=>rowActions++)
              sheet.parentElement=null; popup=sheet; menuTrigger.attrs.set('aria-expanded','false')
              const panel=button({'data-work-try-version':tryItVersion(change),'data-work-try-guide':'read','data-work-try-guide-slug':change.slug},()=>rowActions++,sheet)
              const lines=page.element({workTryRunLines:''}); lines.textContent='No run guide yet. Not run yet.'; lines.parentElement=panel
              const ask=button({'data-work-guide-request':''},()=>guideRequests++,panel)
              panel.querySelectorAll=selector=>[lines,ask].filter(n=>n.matches(selector)); panel.querySelector=selector=>panel.querySelectorAll(selector)[0]??null
              sheet.querySelectorAll=selector=>[panel].filter(n=>n.matches(selector)); page.changed()
            },menu)
            menu.querySelectorAll=selector=>[tryItem,...options].filter(n=>n.matches(selector)); page.changed()
          },row)
          const reviewControl=button({'data-work-evidence-review':`review:change:${change.key}`},()=>rowActions++,row)
          const matchReview=reviewControl.matches
          reviewControl.matches=selector=>selector==='button'||matchReview(selector)
          row.querySelectorAll=selector=>[toggle,menuTrigger,inline,...(field?[field]:[]),...(row!.getAttribute('data-work-expanded')==='true'&&change.choices.some(choice=>choice.value==='diff')?[reviewControl]:[])].filter(n=>n.matches(selector))
          renderedRows.set(change.key,row)
        }
        if(change.key===projectLayerKey) layerRow=row
        return row
      })
      return rows
    }
    area.querySelectorAll=selector=>[...orders,layerMarker,...finishedRows()].filter(node=>node.matches(selector))
    root.querySelectorAll = selector => [...tabs, ...chips, workload,queueSheetButton,discover,newProject,workingArea,queueArea,area].filter(node => node.matches(selector))
    const draw = () => {
      for (const tab of tabs) tab.attrs.set('aria-selected', String(tab.getAttribute('data-ui-drive-tab') === useWorkTab.getState().tab))
      for (const chip of chips) chip.attrs.set('aria-checked', String(chip.getAttribute('data-slug') === (useProjectChoice.getState().slug ?? '')))
      for (const order of orders) order.attrs.set('aria-checked', String(order.getAttribute('data-order')===useOrderChoice.getState().order))
      page.changed()
    }
    draw()
    afterTest(t, useWorkTab.subscribe(draw)); afterTest(t, useProjectChoice.subscribe(draw)); afterTest(t,useOrderChoice.subscribe(draw))
  }
  afterTest(t, useView.subscribe(({ screen, project: openSlug }, prev) => {
    if (screen !== prev.screen || openSlug !== prev.project) queueMicrotask(() => {
      if (screen === 'work') mountWork()
      else if (screen === 'project' && openSlug) {
        page.mount(`project:${openSlug}`)
        const child = page.element({ uiDriveSelection: openSlug, projectDriveSlug: openSlug, projectDriveKind: 'taken' })
        child.parentElement = page.content()
        page.content().firstElementChild = child
        const prevQuery = page.content().querySelectorAll
        page.content().querySelectorAll = selector => selector === '[data-project-drive-slug]' ? [child] : prevQuery(selector)
        page.changed()
      } else if (screen === 'reviews') {
        page.mount(screen)
        const content = page.content(), query = content.querySelectorAll
        const queue = page.element({ reviewQueue: '' }); queue.parentElement = content
        content.querySelectorAll = selector => selector === '[data-review-queue]' ? [queue] : query(selector)
      } else page.mount(screen)
    })
  }))
  let state = initialHostState
  let ready!: () => void
  const live = new Promise<void>(resolve => { ready = resolve })
  // Only the mounted window has this simulated worker. Never modify the real host snapshot or start a run.
  const worker = { id: 'work-run-fixture', title: 'Active fixture worker', state: 'running', kind: 'background', work: { slug, item: 'fixture' } } as const
  let showWorker = false
  const publish = () => {
    hostStore.setState(showWorker
      ? { ...state, snapshot: { ...state.snapshot, runs: [...(state.snapshot.runs ?? []), worker] } }
      : state, true)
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
  const legacy = await open('--tab', 'reviews')
  assert.deepEqual(legacy.work, { tab: 'reviews' })
  assert.equal(legacy.screen, 'reviews')
  assert.equal(useWorkTab.getState().tab, 'numbers')
  assert.equal((await success('open', 'work', '--json')).view.screen, 'work')
  // Working section & exact running agent row (non-durable) without starting or opening it.
  showWorker = true
  // A host snapshot can arrive while the CLI starts. The mounted worker stays until this fixture removes it.
  publish()
  assert.ok(hostStore.getState().snapshot.runs?.some(run => run.id === 'work-run-fixture'))
  const working = await open('--tab', 'work', '--project', slug, '--section', 'working', '--item', 'work-run-fixture')
  assert.deepEqual(working.work, { tab: 'work', project: slug, section: 'working', item: 'work-run-fixture' })
  assert.equal(page.activeElement(), workingAgentEl)
  assert.notEqual((await run('open', 'work', '--section', 'working', '--item', 'no-such-run', '--json')).code, 0)
  showWorker = false
  publish()
  // Queue preview, offered row response, temporary Show-all sheet filter, queue response dismissal, and close preserving project filter.
  const queueDetails = await success('work', 'queue', '--details')
  const slugQueueKey = queueDetails.rows.find((row: { slug: string }) => row.slug === slug)?.key
  const otherQueueKey = queueDetails.rows.find((row: { slug: string }) => row.slug === other)?.key
  assert.ok(slugQueueKey && otherQueueKey, 'live queue details expose both project rows')
  const preview = await open('--project', slug, '--section', 'queue', '--part', 'preview', '--item', slugQueueKey)
  assert.deepEqual(preview.work, { tab: 'work', project: slug, section: 'queue', part: 'preview', item: slugQueueKey })
  assert.equal(preview.overlay, null); assert.equal(page.activeElement(), previewRowEl)
  const rowNotice = await open('--project', slug, '--section', 'queue', '--part', 'response', '--item', slugQueueKey)
  assert.deepEqual(rowNotice.work, { tab: 'work', project: slug, section: 'queue', part: 'response', item: slugQueueKey, responseTone: 'refused', dismissible: false })
  const allSheet = await open('--project', slug, '--section', 'queue', '--part', 'all-projects', '--item', otherQueueKey)
  assert.deepEqual(allSheet.work, { tab: 'work', project: slug, section: 'queue', part: 'all-projects', item: otherQueueKey, sheetFilter: 'all' })
  assert.equal(allSheet.overlay, 'detail-queue'); assert.equal(page.activeElement(), sheetOtherRowEl)
  assert.equal(useProjectChoice.getState().slug, slug, 'temporary Show all projects keeps page filter pinned')
  const sheetNotice = await open('--section', 'queue', '--part', 'response')
  assert.deepEqual(sheetNotice.work, { tab: 'work', project: slug, section: 'queue', part: 'response', responseTone: 'done', dismissible: true, sheet: true })
  const dismissed = await open('--section', 'queue', '--part', 'dismiss-response')
  assert.deepEqual(dismissed.work, { tab: 'work', project: slug, section: 'queue', part: 'dismiss-response', dismissed: true, responseTone: 'done', sheet: true })
  assert.notEqual((await run('open', 'work', '--section', 'queue', '--part', 'dismiss-response', '--json')).code, 0, 'dismissed response cannot be dismissed twice')
  const closedSheet = await open('--section', 'queue', '--part', 'close')
  assert.deepEqual(closedSheet.work, { tab: 'work', project: slug, section: 'queue', part: 'close', closed: true })
  assert.equal(closedSheet.overlay, null); assert.equal(useProjectChoice.getState().slug, slug)
  assert.equal(queueActionClicks, 0, 'queue inspection and dismissal never click row actions')
  // Leave Work to a project page and return via ui back: both tab and project filter restore.
  const openedProject = await success('open', 'project', slug, '--json')
  assert.equal(openedProject.view.screen, 'project')
  useWorkTab.getState().choose('numbers'); useProjectChoice.getState().choose(null)
  const backToWork = await success('ui', 'back', '--json')
  assert.equal(backToWork.view.screen, 'work')
  assert.equal(useWorkTab.getState().tab, 'work')
  assert.equal(useProjectChoice.getState().slug, slug, 'ui back restores the kept project filter')
  assert.deepEqual((await open('--project', slug)).work, { tab: 'work', project: slug })
  assert.equal(useProjectChoice.getState().slug, slug)
  assert.deepEqual((await open('--all-projects')).work, { tab: 'work', project: null })
  assert.equal(useProjectChoice.getState().slug, null)
  const one = await success('work','change','show',slug,low,'--grades')
  const oldGrade = await success('work','change','show',slug,layer,'--grades')
  const noGrade = await success('work','change','show',other,twin,'--grades')
  const unsampledGrade = await success('work','change','show',other,unseen,'--grades')
  assert.equal(one.grades.current.state,'current'); assert.equal(one.head,firstHead); assert.equal(one.grades.current.grades.length,5)
  assert.equal(one.grades.current.rate,7); assert.ok(['P0','P1','P2','P3'].includes(one.schedulingGrade))
  assert.equal(oldGrade.grades.current.state,'not-graded'); assert.equal(oldGrade.grades.historical.head,oldHead); assert.equal(oldGrade.head,secondHead)
  assert.equal(noGrade.grades.current.state,'not-graded'); assert.equal(unsampledGrade.grades.current.state,'head-not-sampled')
  const nativeLow=state.work!.finished.flatMap(group=>group.changes).find(c=>c.key===`${slug}:${low}`)!
  const nativeHigh=state.work!.finished.flatMap(group=>group.changes).find(c=>c.key===`${slug}:${layer}`)!
  assert.equal(nativeLow.scoring?.head,firstHead); assert.equal(nativeLow.scoring?.scores.length,5)
  assert.equal(nativeHigh.scoring,null); assert.equal(nativeHigh.historicalScoring?.head,oldHead)
  const effectPreview=await success('work','change','refresh-merge',other,twin,oldHead,'--preview')
  assert.equal(effectPreview.status,'preview'); assert.equal(effectPreview.head,oldHead)
  assert.notEqual((await run('work','change','refresh-merge',other,twin,oldHead)).code,0,'scripted host never shows/approves a native confirmation')
  assert.notEqual((await run('work','change','refresh-merge',other,twin,firstHead,'--preview')).code,0,'wrong head does not preview')
  for(const order of ['easiest','priority','grade','oldest','smallest']) {
    const view = await open('--section','finished','--order',order)
    assert.equal(view.work.order,order); assert.equal(useOrderChoice.getState().order,order)
    assert.ok(currentOrder.includes(`${slug}:${low}`))
  }
  const detail = await open('--section','finished','--item',`${slug}:${layer}`,'--head',secondHead,'--part','details')
  assert.equal(detail.work.item,`${slug}:${layer}`); assert.equal(detail.work.head,secondHead)
  assert.equal(layerOpen,true); assert.equal(page.activeElement(),layerRow)
  assert.notEqual((await run('open','work','--section','finished','--item',`${other}:${twin}`,'--head',secondHead,'--json')).code,0)
  assert.equal(rowActions,0)
  const folded = await open('--section','finished','--item',`${slug}:${layer}`,'--head',secondHead,'--part','summary')
  assert.equal(folded.work.part,'summary'); assert.equal(layerOpen,false)
  replaceOnLayer=true
  assert.notEqual((await run('open','work','--section','finished','--item',`${slug}:${layer}`,'--head',secondHead,'--part','details','--json')).code,0,'replacement during layer expansion refuses')
  hostStore.setState(state,true); replaceOnLayer=false
  assert.equal(rowActions,0)
  // Scripted host intentionally refuses the native confirmation. Its preview still identifies
  // an exact mounted navigation destination: no choice or reply is executed by open.
  const actionArgs=(preview:typeof effectPreview)=>['--section','finished','--project',preview.project,'--item',`${preview.project}:${preview.item}`,'--head',preview.head,'--part','action','--verb',preview.action,'--version',preview.version,'--expires',String(preview.expires)]
  const nativeAction=await open(...actionArgs(effectPreview))
  assert.equal(nativeAction.work.menu,'menu'); assert.equal(nativeAction.work.verb,'refresh-merge')
  assert.equal(nativeAction.work.head,oldHead); assert.equal(nativeAction.work.version,effectPreview.version)
  assert.equal(page.activeElement().getAttribute('data-work-action-option'),finishedMenuId('refresh-merge'))
  assert.equal(page.activeElement().getAttribute('data-work-action-armed'),'false')
  assert.notEqual((await run('open','work',...actionArgs(effectPreview),'--json')).code,0,'an already open menu is not a replay success')
  closeActionMenu!()
  const askPreview=await success('work','change','ask-changes',slug,layer,secondHead,'--note','Fixture words only','--preview')
  const nativeAsk=await open(...actionArgs(askPreview))
  assert.equal(nativeAsk.work.menu,'inline'); assert.equal(nativeAsk.work.head,secondHead)
  assert.equal(page.activeElement(),focusedAction); assert.equal(page.activeElement().getAttribute('aria-expanded'),'false')
  const draftedAsk=await open(...actionArgs(askPreview),'--draft','Fixture words only')
  assert.equal(draftedAsk.work.drafted,true); assert.equal(draftedAsk.work.menu,'inline')
  assert.equal(nativeDraft?.value,'Fixture words only'); assert.equal(page.activeElement(),nativeDraft)
  assert.equal(rowActions,0,'only native reply opener and unsent text were handled')
  assert.notEqual((await run('open','work',...actionArgs(askPreview),'--draft','Different words','--json')).code,0,'cannot overwrite open draft')
  assert.equal(nativeDraft?.value,'Fixture words only'); dismissDraft!()
  assert.notEqual((await run('open','work',...actionArgs({...askPreview,expires:Date.now()-1}),'--json')).code,0,'expired navigation reference')
  assert.notEqual((await run('open','work',...actionArgs({...askPreview,version:'f'.repeat(64)}),'--json')).code,0,'same-head changed version')
  assert.equal(rowActions,0)
  const reviewHandoff=await open('--project',slug,'--section','finished','--item',`${slug}:${low}`,'--head',firstHead,'--part','review')
  assert.equal(reviewHandoff.work.destination,`review:change:${slug}:${low}`)
  assert.equal(page.activeElement().getAttribute('data-work-evidence-review'),reviewHandoff.work.destination)
  assert.equal(rowActions,0,'review preparation remains a focused human handoff')
  await open('--all-projects')
  const instructions = await success('work','try',other,twin)
  assert.equal(instructions.guide.slug,other); assert.equal(instructions.state,'not-ready'); assert.equal(instructions.reason,'No run guide yet.')
  const trySheet = await open('--item',`${other}:${twin}`,'--part','try-it','--head',oldHead)
  assert.equal(trySheet.work.item,`${other}:${twin}`); assert.equal(trySheet.overlay,'detail-try-it')
  assert.equal(guideRequests,0); assert.equal(rowActions,0)
  popup=undefined; page.changed()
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
  changeNextSheet = () => useWorkTab.getState().choose('numbers')
  assert.notEqual((await run('open','work','--section','workload','--item','dailyTokens','--json')).code,0,'a changed tab after the reviewed trigger must not certify the original landing')
  assert.equal(useWorkTab.getState().tab, 'numbers')
  dismiss()
  changeNextSheet = () => useProjectChoice.getState().choose(slug)
  assert.notEqual((await run('open','work','--all-projects','--section','workload','--item','dailyTokens','--json')).code,0,'a changed project after the reviewed trigger must not certify the original landing')
  assert.equal(useProjectChoice.getState().slug, slug)
  assert.equal(settingClicks,0)
  await assertOff()
  assert.deepEqual(readMode(home), mode)
  assert.deepEqual([readItems(home,slug),readItems(home,other)],originalItems)
  assert.deepEqual(state.snapshot.runs, runs, 'navigation must not create even a completed run')
})
