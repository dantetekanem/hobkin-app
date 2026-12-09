import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { FinishedChange } from '#shared/protocol/work.ts'
import { finishedActionRowVersion } from '#shared/protocol/finished-action-navigation.ts'
import type { ProofRunSummary } from '#shared/protocol/proofs.ts'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { readMode } from 'hobkin/src/cli/work/store.mjs'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
const head = 'a'.repeat(40)
const savedId = 'saved-proof'
const slug = 'harbor'
const key = `${slug}:first`

test('public CLI opens only the saved proof mounted for its exact finished item, full head, and run', { timeout: 60_000 }, async t => {
  const directory = temporaryDirectory(t)
  const home = join(directory, 'home')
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
  const priorStores = [hostStore.getState(), useView.getState(), useSetup.getState(), useTour.getState(), useVoice.getState(), useWorkTab.getState(), useProjectChoice.getState()] as const
  afterTest(t, () => {
    hostStore.setState(priorStores[0], true)
    useView.setState(priorStores[1], true)
    useSetup.setState(priorStores[2], true); useTour.setState(priorStores[3], true); useVoice.setState(priorStores[4], true)
    useWorkTab.setState(priorStores[5], true); useProjectChoice.setState(priorStores[6], true)
  })
  useView.setState({ screen: 'home', spotlight: false, veil: null, trail: [] })
  useSetup.setState({ open: false }); useTour.setState({ open: false }); useVoice.setState({ open: false })
  useWorkTab.getState().choose('work')
  useProjectChoice.getState().choose(null)

  const saved = {
    id: savedId, project: slug, item: 'first', spec: '_specs/tla/WorkItem.tla', head,
    tool: 'TLC fixture', workers: 0, started: '2026-11-20T14:05:00.000Z', finished: '2026-11-20T14:05:01.000Z',
    outcome: 'holds', steps: [], stats: { generated: 0, distinct: 0, queue: 0, depth: 0 }, rules: [], actions: [],
  } as ProofRunSummary
  const card = (item: string): FinishedChange => ({
    key: `${slug}:${item}`, slug, project: 'Harbor', item, title: 'Same finished title', grade: null,
    branch: `hobkin/${item}`, head, pr: null, about: 'Fixture only', proof: 'Saved proof', review: '', yes: '', reason: '',
    safety: null, size: null, behind: 0, conflict: false, landing: {} as FinishedChange['landing'], choices: [],
    models: [{ spec: saved.spec, state: 'holds', run: savedId }],
  })
  const first = card('first')
  const sameTitleDifferentItem = card('second')
  const work = {
    projects: [{ slug, kind: 'app', title: 'Harbor' }],
    finished: [{ slug, changes: [first, sameTitleDifferentItem] }],
  }
  let state = initialHostState
  let connected!: () => void
  const live = new Promise<void>(resolve => { connected = resolve })
  const publish = () => {
    hostStore.setState({ ...state, work: work as never, proofs: { runs: [saved] } }, true)
    if (isLive(state) && state.snapshotReady && state.snapshot.connection === 'connected') connected()
  }
  const connection = new HostConnection({
    discover: async () => ({ url: host.url, token: host.token }),
    createSocket: url => new WebSocket(url, { headers: { origin: DEV_UI_ORIGIN } } as unknown as string[]) as unknown as SocketLike,
    onMessage: message => { state = applyHostMessage(state, message); publish() },
    onLink: link => { state = applyLink(state, link); publish() },
    createUiDrive: () => createMountedUiDrive(page.document),
  })
  afterTest(t, () => connection.stop())

  const route = (screen: string, proof: string | null) => queueMicrotask(() => {
    if (screen === 'work') { mountWork(); return }
    page.mount(screen, screen === 'proof' ? proof ?? undefined : undefined)
    if (screen === 'proof' && proof) {
      const selection = page.content().querySelector('[data-ui-drive-selection]')!
      selection.attrs.set('data-ui-drive-entity-kind', 'proof')
      selection.attrs.set('data-ui-drive-entity-id', proof)
      page.mark('complete-proof', 'div', {
        'data-work-proof-complete': proof, 'data-work-proof-project': slug, 'data-work-proof-item': 'first', 'data-work-proof-head': head,
        'data-ui-drive-entity-id': proof,
      })
    }
  })
  const stopRoute = useView.subscribe(({ screen, openProof }, previous) => {
    if (screen !== previous.screen || openProof !== previous.openProof) route(screen, openProof)
  })
  afterTest(t, stopRoute)

  function mountWork() {
    page.mount('work')
    const content = page.content()
    const originalContentQuery = content.querySelectorAll
    const root = page.element({ workDriveRoot: '' }); root.parentElement = content
    content.querySelectorAll = selector => selector === '[data-work-drive-root]' ? [root] : originalContentQuery(selector)
    const button = (attrs: Record<string, string>, click: () => void, parent = root) => {
      const element = page.element(); element.parentElement = parent
      for (const [name, value] of Object.entries(attrs)) element.attrs.set(name, value)
      const matches = element.matches
      element.matches = selector => selector === 'button' || matches(selector)
      return Object.assign(element, { click, scrollIntoView: () => {} })
    }
    const tabs = (['work', 'reviews', 'numbers'] as const).map(tab => button({ role: 'tab', 'data-ui-drive-tab': tab }, () => useWorkTab.getState().choose(tab)))
    const projects = [null, slug].map(project => button({ role: 'radio', 'data-slug': project ?? '' }, () => useProjectChoice.getState().choose(project)))
    const area = button({ 'data-work-section': 'finished' }, () => {})
    const rows = [first, sameTitleDifferentItem].map(change => {
      const row = button({
        'data-change': change.key, 'data-work-action-row': change.key, 'data-work-action-project': change.slug,
        'data-work-action-version': finishedActionRowVersion(change), 'data-work-head': change.head!, 'data-work-expanded': 'false',
      }, () => {}, area)
      const toggle = button({ 'data-work-detail-toggle': '' }, () => {
        row.attrs.set('data-work-expanded', 'true'); page.changed()
      }, row)
      const proof = button({ 'data-work-proof-run': savedId }, () => useView.getState().openProofRun(savedId), row)
      row.querySelectorAll = selector => [toggle, proof].filter(node => node.matches(selector))
      return row
    })
    area.querySelectorAll = selector => rows.filter(node => node.matches(selector))
    root.querySelectorAll = selector => [...tabs, ...projects, area].filter(node => node.matches(selector))
    const draw = () => {
      for (const tab of tabs) tab.attrs.set('aria-selected', String(tab.getAttribute('data-ui-drive-tab') === useWorkTab.getState().tab))
      for (const project of projects) project.attrs.set('aria-checked', String(project.getAttribute('data-slug') === (useProjectChoice.getState().slug ?? '')))
      page.changed()
    }
    draw()
    afterTest(t, useWorkTab.subscribe(draw))
    afterTest(t, useProjectChoice.subscribe(draw))
  }

  const query = page.document.querySelectorAll.bind(page.document)
  page.document.querySelectorAll = ((selector: string) => {
    if (selector === '[data-active-canvas-screen="work"] [data-canvas-screen="work"] > [data-ui-drive-content]') return page.mounted() === 'work' ? [page.content()] : []
    if (selector === '[data-active-canvas-screen="proof"] [data-canvas-screen="proof"] > [data-ui-drive-content]') return page.mounted() === 'proof' ? [page.content()] : []
    return query(selector)
  }) as unknown as typeof page.document.querySelectorAll

  connection.start()
  const timer = setTimeout(connected, 5000)
  try {
    await live
    assert.ok(isLive(state) && state.snapshotReady && state.snapshot.connection === 'connected', 'the public CLI reaches its loopback host')
  } finally { clearTimeout(timer) }
  const originalRuns = structuredClone(state.snapshot.runs)
  const originalMode = readMode(home)
  const run = (...args: string[]) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, [entry, ...args, '--home', home], {
      cwd: directory, timeout: 15_000,
      env: { HOME: directory, HOBKIN_HOME: home, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' },
    }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
  })
  const openProof = (...args: string[]) => run('open', 'work', '--project', slug, '--section', 'finished', '--item', key, '--part', 'proof', '--run', savedId, '--head', head, ...args, '--json')
  const okay = await openProof()
  assert.equal(okay.code, 0, `${okay.stdout}\n${okay.stderr}`)
  const receipt = JSON.parse(okay.stdout)
  assert.equal(receipt.view.screen, 'proof')
  assert.equal(receipt.view.selection, savedId)
  assert.deepEqual(receipt.view.selectedEntity, { kind: 'proof', id: savedId })
  assert.deepEqual(receipt.view.work, {
    tab: 'work', project: slug, section: 'finished', item: key, part: 'proof', run: savedId,
    destination: `proof:${savedId}`, head,
  })
  assert.equal(page.mounted(), 'proof')
  assert.equal(useView.getState().openProof, savedId)

  const staleHead = 'b'.repeat(40)
  const stale = await run('open', 'work', '--project', slug, '--section', 'finished', '--item', key, '--part', 'proof', '--run', savedId, '--head', staleHead, '--json')
  assert.notEqual(stale.code, 0, 'a stale full head is refused')
  assert.match(stale.stderr, /stale|refus|unavailable/i)
  const missing = await run('open', 'work', '--project', slug, '--section', 'finished', '--item', key, '--part', 'proof', '--run', 'missing-proof', '--head', head, '--json')
  assert.notEqual(missing.code, 0, 'an unlisted/missing saved run is refused')
  assert.match(missing.stderr, /stale|refus|unavailable/i)
  const twin = await run('open', 'work', '--project', slug, '--section', 'finished', '--item', `${slug}:second`, '--part', 'proof', '--run', savedId, '--head', head, '--json')
  assert.notEqual(twin.code, 0, 'an identical title and named run cannot substitute for the exact native item')
  assert.match(twin.stderr, /stale|refus|unavailable/i)
  assert.equal(page.mounted(), 'proof', 'refusals do not replace the already mounted proof')
  assert.equal(useView.getState().openProof, savedId)
  assert.deepEqual(state.snapshot.runs, originalRuns, 'navigation starts no worker')
  assert.deepEqual(hostStore.getState().proofs, { runs: [saved] }, 'navigation performs no proof check or saved-run write')
  assert.equal(modelCalls, 0, 'navigation makes no model call')
  assert.deepEqual(readMode(home), originalMode, 'navigation does not enable work')
})
