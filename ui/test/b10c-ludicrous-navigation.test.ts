import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { atomicJson } from 'hobkin/src/cli/config.mjs'
import { chooseProject, fileItem, readMode } from 'hobkin/src/cli/work/store.mjs'
import { ludicrousHome, PLAN, write } from '../../packages/hobkin/test/helpers/ludicrous.mjs'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'

const runModule = await import(`${'../../packages/hobkin/src/cli/ludicrous/run.mjs'}`) as {
  changeRun: (root: string, run: Record<string, unknown>, patch: Record<string, unknown>) => Record<string, unknown>
  readRun: (root: string, id?: string) => Record<string, unknown>
}
const workFixtureModule = await import(`${'../../packages/hobkin/test/helpers/work-fixture.mjs'}`) as {
  git: (cwd: string, ...args: string[]) => string
}
const { changeRun, readRun } = runModule
const { git } = workFixtureModule
import { LudicrousOperations } from '../../host/src/ludicrous-operations.ts'
import { ludicrousOperationsHttp } from '../../host/src/ludicrous-operations-http.ts'
import { ludicrousPlanHttp } from '../../host/src/ludicrous-plan-http.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { pathOf } from '../src/features/work/ludicrous-page.ts'
import { ludicrousUnavailableReason } from '../src/app/ludicrous-window.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

const runCli = (home: string, cwd: string, args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
  execFile(process.execPath, [entry, ...args, '--home', home], {
    cwd,
    timeout: 15_000,
    env: { HOME: cwd, HOBKIN_HOME: home, HOBKIN_TURN: '', PATH: process.env.PATH ?? '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
})

test('B10c LD-01/LD-02: stage, area, chart and folder facts match the live LudicrousConductor producer without starting work', async t => {
  const h = ludicrousHome(t, { origin: false })
  const conductor = h.conductor()
  const run = await h.building(PLAN, {
    statuses: { foundation: { step: 'S1', done: ['S1'] } },
    queues: { foundation: [{ id: 'p1', step: 'S2', title: 'Next step' }] },
  })
  const prUrl = 'https://github.com/example/harbor/pull/42'
  changeRun(h.root, readRun(h.root, run.id), {
    phase: 'building',
    tokens: 1450,
    spawned: 6,
    builtMs: 22_000,
    pr: { url: prUrl, draft: true },
  })
  writeFileSync(join(h.root, 'ludicrous', run.id, 'counts.jsonl'), [
    JSON.stringify({ at: '2026-11-27T12:01:00.000Z', running: 3, spawned: 4 }),
    JSON.stringify({ at: '2026-11-27T12:02:00.000Z', running: 2, spawned: 6 }),
  ].join('\n') + '\n')

  const token = 'b10c-producer-token'
  const seat = () => ({ home: h.root, root: h.root, epoch: 'e1', conductor: conductor as never, state: conductor.view() })
  const ops = ludicrousOperationsHttp(token, seat, new LudicrousOperations({ capture: seat }))
  const plans = ludicrousPlanHttp(token, () => ({ home: h.root, epoch: 'e1', state: conductor.view() }))
  const server = createServer((req, res) => {
    if (!ops(req, res) && !plans(req, res)) res.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  mkdirSync(join(h.root, 'client'), { recursive: true })
  atomicJson(join(h.root, 'client', 'host.json'), { port: (server.address() as { port: number }).port, token })

  const view = conductor.view()
  assert.ok(view.run)
  const expectedPath = pathOf(view.run)
  assert.deepEqual(expectedPath, { at: 'building', passed: ['idea', 'planning', 'plan'], working: true })

  const followRes = await runCli(h.root, h.base, ['ludicrous', 'follow', run.id, '--json'])
  assert.equal(followRes.code, 0, followRes.stderr)
  const follow = JSON.parse(followRes.stdout)
  assert.equal(follow.run, view.run.id)
  assert.equal(follow.project, view.run.slug)
  assert.equal(follow.phase, view.run.phase)
  assert.equal(follow.tier, view.run.tier)
  assert.equal(follow.planned, view.run.planned)
  assert.deepEqual(follow.pr, { url: prUrl, draft: true })
  assert.deepEqual(follow.activity.history, view.run.history)
  assert.equal(follow.activity.tokens, view.run.tokens)
  assert.equal(follow.activity.spawned, view.run.spawned)
  assert.equal(follow.activity.running, view.run.running)
  assert.equal(follow.activity.buildingMs, view.run.buildingMs)
  assert.deepEqual(follow.activity.areas.map((a: { id: string }) => a.id), view.run.areas.map(a => a.id))
  assert.deepEqual(follow.activity.areas[1].depends, ['foundation'])

  // While building, `plan show` refuses (only plan-ready / stopped expose the pre-approval plan); once stopped, it publishes cleanly.
  const planWhileBuilding = await runCli(h.root, h.base, ['ludicrous', 'plan', 'show', run.id, '--json'])
  assert.notEqual(planWhileBuilding.code, 0)
  changeRun(h.root, readRun(h.root, run.id), { phase: 'stopped' })
  const planRes = await runCli(h.root, h.base, ['ludicrous', 'plan', 'show', run.id, '--json'])
  assert.equal(planRes.code, 0, planRes.stderr)
  const published = JSON.parse(planRes.stdout)
  assert.deepEqual(published.run.plan.areas.map((a: { id: string }) => a.id), ['foundation', 'api'])
  assert.equal(published.run.plan.questions[0].pick, 'b')
  changeRun(h.root, readRun(h.root, run.id), { phase: 'building' })

  const statusRes = await runCli(h.root, h.base, ['ludicrous', 'status', '--json'])
  assert.equal(statusRes.code, 0, statusRes.stderr)
  const status = JSON.parse(statusRes.stdout)
  assert.equal(status.liveVerified, false)
  assert.equal(status.run.id, run.id)
  assert.equal(status.run.phase, 'building')

  const tiersRes = await runCli(h.root, h.base, ['ludicrous', 'tiers', '--json'])
  assert.equal(tiersRes.code, 0, tiersRes.stderr)
  assert.deepEqual(JSON.parse(tiersRes.stdout).tiers.map((row: { agents: number }) => row.agents), [30, 50, 100])

  const checkClean = await runCli(h.root, h.base, ['ludicrous', 'check', 'harbor', '--json'])
  assert.equal(checkClean.code, 0, checkClean.stderr)
  assert.equal(JSON.parse(checkClean.stdout).clean, true)

  write(h.folder, 'uncommitted.txt', 'dirty\n')
  const checkDirty = await runCli(h.root, h.base, ['ludicrous', 'check', 'harbor', '--json'])
  assert.equal(checkDirty.code, 0, checkDirty.stderr)
  assert.equal(JSON.parse(checkDirty.stdout).clean, false)
  assert.equal(git(h.folder, 'status', '--porcelain').includes('uncommitted.txt'), true)
  assert.equal(h.pis.started.length, 0, 'read-only inspection never starts any agent')
})

test('B10c LD-02/LD-05: open/cancel New project, leave & return to draft, reopen saved result or explain refusal without side effects', { timeout: 60_000 }, async t => {
  const directory = temporaryDirectory(t)
  const home = join(directory, 'home')
  const folder = join(directory, 'harbor')
  mkdirSync(folder)
  const { slug } = chooseProject(home, folder, 'important')
  fileItem(home, slug, { key: 'fixture', kind: 'fix', title: 'Fixture work', brief: 'No workers.' })

  let modelCalls = 0
  const host = await hostFor(t, { root: home, integrationFolder: [], keychain: false, scripted: { reply: () => { modelCalls++; return { text: 'Unexpected' } } } })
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

  let danger = 0
  let draftProject = ''
  let newProjectOpen = false
  const sheet = page.element({ uiDriveOverlay: 'detail-new-project', open: '' })
  sheet.attrs.set('data-ui-drive-overlay', 'detail-new-project')
  sheet.attrs.set('data-open', '')
  const cancelBtn = Object.assign(page.element({ newProjectCancel: '' }), {
    textContent: 'Cancel',
    scrollIntoView: () => {},
    click: () => {
      newProjectOpen = false
      page.changed()
    },
  })
  cancelBtn.attrs.set('data-new-project-cancel', '')
  cancelBtn.parentElement = sheet
  sheet.querySelectorAll = selector => selector === '[data-new-project-cancel]' || selector === 'button' ? [cancelBtn] : []

  const baseQuery = page.document.querySelectorAll.bind(page.document)
  page.document.querySelectorAll = ((selector: string) => {
    if (selector === '[data-active-canvas-screen="ludicrous"] [data-canvas-screen="ludicrous"] > [data-ui-drive-content]') {
      return page.mounted() === 'ludicrous' ? [page.content()] : []
    }
    if (selector === '[data-ui-drive-overlay="detail-new-project"]') {
      return newProjectOpen ? [sheet] : []
    }
    if (selector === '[data-ui-drive-overlay], [data-canvas-browser-area], [data-detail]') {
      return newProjectOpen ? [sheet] : []
    }
    return baseQuery(selector)
  }) as unknown as typeof page.document.querySelectorAll

  const mountLudicrous = () => {
    page.mount('ludicrous')
    const content = page.content()
    const currentRun = hostStore.getState().ludicrous?.run ?? null
    const root = page.element({
      ludicrousDriveRoot: '',
      ludicrousRun: currentRun?.id ?? '',
      ludicrousPhase: currentRun?.phase ?? '',
      ludicrousRunProject: currentRun?.slug ?? '',
      ludicrousDraftProject: draftProject,
    })
    root.parentElement = content
    const oldQuery = content.querySelectorAll
    content.querySelectorAll = selector => selector === '[data-ludicrous-drive-root]' ? [root] : oldQuery(selector)
    const picker = Object.assign(page.element({ ludicrousProject: '' }), {
      value: draftProject,
      options: [{ value: '', disabled: false }, { value: slug, disabled: false }],
      scrollIntoView: () => {},
      dispatchEvent: (event: Event) => {
        assert.equal(event.type, 'change')
        draftProject = picker.value
        queueMicrotask(() => { root.dataset.ludicrousDraftProject = picker.value; page.changed() })
        return true
      },
      click: () => danger++,
    })
    picker.parentElement = root
    const newBtn = Object.assign(page.element({ ludicrousNewProject: '' }), {
      textContent: 'New project',
      scrollIntoView: () => {},
      click: () => {
        newProjectOpen = true
        page.changed()
      },
    })
    newBtn.attrs.set('data-ludicrous-new-project', '')
    newBtn.parentElement = root
    const summary = Object.assign(page.element({ ludicrousRunSummary: '' }), { scrollIntoView: () => {} })
    summary.parentElement = root
    const pr = currentRun?.pr ?? null
    const link = Object.assign(page.element({ ludicrousResult: String(pr?.draft ?? false) }), { click: () => danger++ })
    if (pr) link.attrs.set('href', pr.url)
    link.parentElement = root
    root.querySelectorAll = selector => {
      if (selector === 'select[data-ludicrous-project]') return !currentRun ? [picker] : []
      if (selector === 'button[data-ludicrous-new-project]') return !currentRun ? [newBtn] : []
      if (selector === '[data-ludicrous-run-summary]') return currentRun ? [summary] : []
      if (selector === 'a[data-ludicrous-result]') return pr ? [link] : []
      return []
    }
    page.changed()
  }

  afterTest(t, useView.subscribe(({ screen }, prev) => {
    if (screen !== prev.screen) queueMicrotask(() => { if (screen === 'ludicrous') mountLudicrous(); else page.mount(screen) })
  }))

  let state = initialHostState
  let ready!: () => void
  const live = new Promise<void>(resolve => { ready = resolve })
  const publish = () => {
    hostStore.setState(state, true)
    if (isLive(state) && state.snapshotReady && state.snapshot.connection === 'connected' && state.work?.projects.some(p => p.slug === slug) && state.ludicrous) ready()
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
  try { await live } finally { clearTimeout(timer) }

  const modeBefore = readMode(home)
  const projectsBefore = readFileSync(join(home, 'work', 'projects.jsonl'), 'utf8')

  // 1. Open preflight draft, leave, and return to the draft.
  const firstOpen = await runCli(home, directory, ['open', 'ludicrous', '--project', slug, '--source', 'preflight', '--json'])
  assert.equal(firstOpen.code, 0, firstOpen.stderr)
  assert.deepEqual(JSON.parse(firstOpen.stdout).view.ludicrous, { source: 'preflight', project: slug })
  assert.equal(draftProject, slug)

  useView.getState().back()
  await Promise.resolve()
  assert.equal(page.mounted(), 'home')

  const returned = await runCli(home, directory, ['open', 'ludicrous', '--project', slug, '--source', 'preflight', '--json'])
  assert.equal(returned.code, 0, returned.stderr)
  assert.deepEqual(JSON.parse(returned.stdout).view.ludicrous, { source: 'preflight', project: slug })

  // 2. Open and cancel New project from Ludicrous preflight without adding any project.
  const openedSheet = await runCli(home, directory, ['open', 'ludicrous', '--new-project', '--json'])
  assert.equal(openedSheet.code, 0, openedSheet.stderr)
  const sheetView = JSON.parse(openedSheet.stdout).view
  assert.equal(sheetView.overlay, 'detail')
  assert.deepEqual(sheetView.overlayStack, ['detail-new-project'])
  assert.deepEqual(sheetView.ludicrous, { source: 'preflight', project: slug, newProject: 'open' })
  assert.equal(newProjectOpen, true)

  const cancelledSheet = await runCli(home, directory, ['open', 'ludicrous', '--new-project', '--cancel', '--json'])
  assert.equal(cancelledSheet.code, 0, cancelledSheet.stderr)
  const afterCancel = JSON.parse(cancelledSheet.stdout).view
  assert.equal(afterCancel.overlay, null)
  assert.deepEqual(afterCancel.overlayStack, [])
  assert.deepEqual(afterCancel.ludicrous, { source: 'preflight', project: slug, newProject: 'cancelled' })
  assert.equal(newProjectOpen, false)
  assert.equal(readFileSync(join(home, 'work', 'projects.jsonl'), 'utf8'), projectsBefore)

  // 3. Refusing a missing saved run explains why it cannot be reopened.
  useView.getState().back()
  await Promise.resolve()
  const missingRun = await runCli(home, directory, ['open', 'ludicrous', '--run', 'older-run', '--json'])
  assert.notEqual(missingRun.code, 0)
  assert.match(ludicrousUnavailableReason({ run: 'older-run' }, { screen: 'home', visible: true, owner: page.content(), focus: null, overlay: null, overlayStack: [], selection: null, controls: [] }), /no current saved run/i)

  // 4. Publish a saved done run and verify exact saved result opens without clicking external PR link,
  //    while a different run ID is refused with a concrete reason.
  const savedResult = { url: 'https://github.com/example/harbor/pull/19', draft: false }
  const savedRun = {
    id: 'saved-run-19', slug, name: 'Harbor', branch: `ludicrous/${slug}`, idea: 'Fixture', tier: 30 as const,
    phase: 'done' as const, step: null, round: null, planned: true, compiling: null, waitingUntil: null,
    pr: savedResult, lines: [], running: 0, spawned: 5, tokens: 1200, buildingMs: 9000, areas: [], plan: null, history: [],
  }
  hostStore.setState({ ...hostStore.getState(), ludicrous: { ...hostStore.getState().ludicrous!, run: savedRun } }, true)

  const replacedReason = ludicrousUnavailableReason({ run: 'older-run' }, { screen: 'home', visible: true, owner: page.content(), focus: null, overlay: null, overlayStack: [], selection: null, controls: [] })
  assert.match(replacedReason, /currently holds run saved-run-19/i)
  const wrongRun = await runCli(home, directory, ['open', 'ludicrous', '--run', 'older-run', '--json'])
  assert.notEqual(wrongRun.code, 0)

  const exactSaved = await runCli(home, directory, ['open', 'ludicrous', '--run', 'saved-run-19', '--source', 'run', '--json'])
  assert.equal(exactSaved.code, 0, exactSaved.stderr)
  assert.deepEqual(JSON.parse(exactSaved.stdout).view.ludicrous, {
    source: 'run',
    project: slug,
    run: 'saved-run-19',
    phase: 'done',
    result: savedResult,
  })

  assert.equal(danger, 0, 'no external link or native start button was clicked')
  assert.equal(modelCalls, 0)
  assert.deepEqual(readMode(home), modeBefore)
})
