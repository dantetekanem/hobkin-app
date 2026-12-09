import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chooseProject } from 'hobkin/src/cli/work/store.mjs'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('B05d exact destinations, breadcrumb jumps, focus, editor guards, and Models/activity proof returns', { timeout: 60_000 }, async t => {
  const directory = temporaryDirectory(t)
  const home = join(directory, 'home')
  const slugs: string[] = []
  for (const name of ['harbor', 'ridge', 'cove']) {
    const folder = join(directory, name)
    mkdirSync(folder)
    slugs.push(chooseProject(home, folder, 'important').slug)
  }
  const [harbor] = slugs as [string, string, string]
  const proofRunId = '20260101-121212-model-abcd'
  const proofRunObj = {
    id: proofRunId,
    spec: 'Model.tla',
    project: harbor,
    item: 'main',
    head: 'a'.repeat(40),
    workers: 1,
    tool: 'fixture',
    outcome: 'holds' as const,
    started: '2026-01-01T00:00:00Z',
    steps: [],
    stats: { generated: 2, distinct: 2, queue: 0, depth: 1 },
    rules: [],
    actions: [],
    definitions: [],
    samples: [],
    log: [],
  }
  mkdirSync(join(home, 'proofs', proofRunId), { recursive: true })
  writeFileSync(join(home, 'proofs', proofRunId, 'result.json'), JSON.stringify(proofRunObj))
  const durableId = 'a1b2c3d4'
  const durableHandle = `durable:${durableId}`
  const agentCanvasId = `hobkin:${durableId}`

  let modelCalls = 0
  const host = await hostFor(t, {
    root: home,
    integrationFolder: [],
    keychain: false,
    scripted: { reply: () => { modelCalls++; return { text: 'Unexpected model call' } } },
  })
  const page = mountedPage()
  const priorLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
  const priorObserver = Object.getOwnPropertyDescriptor(globalThis, 'MutationObserver')
  const priorDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const priorHTMLElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement')
  if (!priorLocation) Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '' } })
  Object.defineProperty(globalThis, 'MutationObserver', { configurable: true, value: page.Observer })
  if (!priorHTMLElement) Object.defineProperty(globalThis, 'HTMLElement', { configurable: true, value: class {} })
  afterTest(t, () => {
    if (!priorLocation) Reflect.deleteProperty(globalThis, 'location')
    if (priorObserver) Object.defineProperty(globalThis, 'MutationObserver', priorObserver)
    else Reflect.deleteProperty(globalThis, 'MutationObserver')
    if (priorDocument) Object.defineProperty(globalThis, 'document', priorDocument)
    else Reflect.deleteProperty(globalThis, 'document')
    if (!priorHTMLElement) Reflect.deleteProperty(globalThis, 'HTMLElement')
  })

  const { createMountedUiDrive } = await import('../src/app/ui-drive-window.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { useView } = await import('../src/app/view-store.ts')
  const { useSetup } = await import('../src/features/onboarding/store.ts')
  const { useTour } = await import('../src/features/tour/store.ts')
  const { useVoice } = await import('../src/features/voice/store.ts')
  const { useWorkTab } = await import('../src/features/work/tab.ts')
  const { useProjectChoice } = await import('../src/features/work/project-choice.ts')
  const { SECTION_ID } = await import('../src/features/project/model.ts')
  const { bindProofWindow } = await import('../src/features/proofs/proof-window.ts')
  const { proofOwner } = await import('../src/features/proofs/ended-runs.ts')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page.document })
  const old = [hostStore.getState(), useView.getState(), useSetup.getState(), useTour.getState(), useVoice.getState(), useWorkTab.getState(), useProjectChoice.getState()] as const
  afterTest(t, () => {
    hostStore.setState(old[0], true)
    useView.setState(old[1], true)
    useSetup.setState(old[2], true)
    useTour.setState(old[3], true)
    useVoice.setState(old[4], true)
    useWorkTab.setState(old[5], true)
    useProjectChoice.setState(old[6], true)
  })
  useView.setState({ screen: 'home', spotlight: false, veil: null, trail: [], openAgent: null, openProof: null, project: null })
  useSetup.setState({ open: false })
  useTour.setState({ open: false })
  useVoice.setState({ open: false })
  useWorkTab.getState().choose('work')
  useProjectChoice.getState().choose(null)

  let editorInput: ReturnType<typeof page.element> | null = null
  let modelProofButton: ReturnType<typeof page.element> | null = null
  let activityProofButton: ReturnType<typeof page.element> | null = null
  let proofPageRoot: ReturnType<typeof page.element> | null = null
  let unbindProof: (() => void) | undefined
  afterTest(t, () => { unbindProof?.() })
  const baseDocQueryAll = page.document.querySelectorAll.bind(page.document)
  page.document.querySelectorAll = ((s: string) => s === '[data-proof-page]' ? (proofPageRoot?.isConnected ? [proofPageRoot] : []) : baseDocQueryAll(s)) as typeof page.document.querySelectorAll

  const syncScreen = () => {
    const view = useView.getState()
    const hostState = hostStore.getState()
    if (view.screen === 'work') {
      page.mount('work')
      const content = page.content()
      const worldBtn = Object.assign(page.element({ opens: 'world' }), { click: () => useView.getState().openScreen('world') })
      content.selectors.set('button[data-opens="world"]', worldBtn)
      return
    }
    if (view.screen === 'world') {
      page.mount('world')
      const content = page.content()
      const worldRoot = page.element({ worldDriveRoot: JSON.stringify([hostState.home, hostState.epoch]) })
      worldRoot.attrs.set('data-world-drive-root', JSON.stringify([hostState.home, hostState.epoch]))
      content.selectors.set('[data-world-drive-root]', worldRoot)
      return
    }
    if (view.screen === 'project' && view.project) {
      page.mount(`project:${view.project}`, view.project)
      const content = page.content()
      const proj = page.element({ projectDriveSlug: view.project, projectDriveKind: 'taken' })
      proj.attrs.set('data-project-drive-slug', view.project)
      proj.attrs.set('data-project-drive-kind', 'taken')
      const modelsSection = Object.assign(page.element(), { id: SECTION_ID.models, scrollIntoView: () => {} })
      modelsSection.attrs.set('id', SECTION_ID.models)
      modelProofButton = Object.assign(page.element(), { scrollIntoView: () => {} })
      modelProofButton.attrs.set('data-stop', '')
      modelProofButton.attrs.set('title', 'Opens the run')
      modelsSection.selectors.set('[data-stop]:not(:disabled):not([aria-disabled="true"])', modelProofButton)
      proj.querySelectorAll = s => s === 'section[id]' ? [modelsSection] : []
      content.querySelectorAll = s => s === '[data-project-drive-slug]' ? [proj] : []
      editorInput = page.element()
      editorInput.matches = s => s.includes('input')
      page.changed()
      return
    }
    if (view.screen === 'proof' && view.openProof) {
      unbindProof?.()
      page.mount('proof', view.openProof)
      if (view.openProof !== proofRunId) { proofPageRoot = null; page.changed(); return }
      const content = page.content()
      const root = content.firstElementChild!
      root.attrs.set('data-ui-drive-entity-kind', 'proof')
      root.attrs.set('data-ui-drive-entity-id', view.openProof)
      root.attrs.set('data-proof-page', '')
      const runPart = page.element({ proofDrivePart: 'run' })
      runPart.attrs.set('data-proof-drive-part', 'run')
      const runContent = Object.assign(page.element({ proofPart: 'run' }), { scrollIntoView: () => {} })
      runContent.attrs.set('data-proof-part', 'run')
      runPart.selectors.set('[data-proof-part="run"]', runContent)
      root.selectors.set('[data-proof-drive-part="run"]', runPart)
      proofPageRoot = root
      unbindProof = bindProofWindow(root as unknown as HTMLElement, { run: proofRunObj, complete: true, owner: proofOwner(hostState.home, hostState.epoch) })
      page.changed()
      return
    }
    proofPageRoot = null
    if (view.screen === 'agent' && view.openAgent) {
      const id = view.openAgent
      page.mount(`agent:${id}`)
      const activeScreen = page.document.querySelector('[data-active-canvas-screen]') as unknown as ReturnType<typeof page.element>
      const baseActiveQsa = activeScreen.querySelectorAll.bind(activeScreen)
      const runKey = `${id}:1`
      const stepRow = Object.assign(page.element({
        stepKey: 'step-proof-1',
        stepRun: runKey,
        stepEntries: 'cmd-proof-1',
        stepSaved: `${hostState.epoch}\ncmd-proof-1`,
        stepAuthority: `${hostState.epoch}\ncmd-proof-1`,
      }), { scrollIntoView: () => {} })
      const proofCard = page.element({ stepDetail: 'cmd-proof-1', stepProof: '' })
      proofCard.attrs.set('data-step-detail', 'cmd-proof-1')
      proofCard.attrs.set('data-step-proof', '')
      activityProofButton = Object.assign(page.element({ stepToggle: '' }), { scrollIntoView: () => {} })
      activityProofButton.attrs.set('data-step-toggle', '')
      activityProofButton.closest = s => s === '[data-step-detail]' ? proofCard : null
      proofCard.querySelectorAll = s => s === 'button[data-step-toggle]' ? [activityProofButton!] : []
      stepRow.querySelectorAll = s => s === '[data-step-detail]' ? [proofCard] : []
      activeScreen.querySelectorAll = s => s === '[data-step-key][data-step-run]' ? [stepRow] : baseActiveQsa(s)
      page.changed()
      return
    }
    page.mount(view.screen)
  }

  const unsubView = useView.subscribe(syncScreen)
  const unsubTab = useWorkTab.subscribe(syncScreen)
  afterTest(t, () => { unsubView(); unsubTab() })
  syncScreen()

  let drive: ReturnType<typeof createMountedUiDrive> | undefined
  const connection = new HostConnection({
    discover: async () => ({ url: host.url, token: host.token }),
    createSocket: url => new WebSocket(url, { headers: { origin: DEV_UI_ORIGIN } } as unknown as string[]) as unknown as SocketLike,
    onMessage: message => {
      hostStore.setState(s => {
        const next = applyHostMessage(s, message)
        if (next.snapshotReady && next.snapshot.connection === 'connected') {
          const hobkins = next.snapshot.hobkins ?? []
          if (!hobkins.some(h => h.id === durableId)) {
            return {
              ...next,
              snapshot: {
                ...next.snapshot,
                hobkins: [
                  ...hobkins,
                  { id: durableId, title: 'Fixture Agent', state: 'waiting', turns: 1, engine: { kind: 'pi', tier: 'mid' }, createdAt: '2026-01-01T00:00:00Z', cwd: join(directory, 'harbor'), updatedAt: '2026-01-01T00:00:00Z' } as never,
                ],
              },
            }
          }
        }
        return next
      }, true)
    },
    onLink: link => hostStore.setState(s => applyLink(s, link), true),
    createUiDrive: () => (drive = createMountedUiDrive(page.document)),
  })
  hostStore.setState(initialHostState, true)
  afterTest(t, () => { drive?.dispose(); connection.stop() })
  connection.start()
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { stop(); reject(Error('Host never connected')) }, 10_000)
    const stop = hostStore.subscribe(s => {
      if (isLive(s) && s.snapshotReady && s.snapshot.connection === 'connected' && s.work && s.proofs?.runs.some(r => r.id === proofRunId)) {
        clearTimeout(timer); stop(); resolve()
      }
    })
  })

  const run = (...args: string[]) => new Promise<{ code: number; out: string; err: string }>(resolve =>
    execFile(process.execPath, [entry, ...args, '--home', home, '--json'], { cwd: directory, timeout: 10_000, env: { HOME: directory, HOBKIN_HOME: home, PATH: process.env.PATH ?? '' } }, (error, out, err) => resolve({ code: error ? 1 : 0, out, err })),
  )
  const ok = async (...args: string[]) => {
    const res = await run(...args)
    assert.equal(res.code, 0, `${args.join(' ')} failed: ${res.err}`)
    return JSON.parse(res.out)
  }

  // UI-03: exact destinations (mind, world, qualified agent handles) and zero sample fallback for missing targets
  const mind = await ok('open', 'mind')
  assert.equal(mind.view.screen, 'mind')
  assert.equal((await ok('ui', 'back')).view.screen, 'home')

  const mainAgent = await ok('open', 'agent', 'main:main')
  assert.equal(mainAgent.view.screen, 'mind')
  assert.equal(mainAgent.view.selection, 'main:main')

  const workOpen = await ok('open', 'work')
  assert.equal(workOpen.view.screen, 'work')
  const worldOpen = await ok('open', 'world')
  assert.equal(worldOpen.view.screen, 'world')
  assert.equal((await ok('ui', 'back')).view.screen, 'work')

  assert.equal((await run('open', 'agent', 'durable:deadbeef')).code, 1)
  assert.equal((await run('open', 'project', 'nonexistent-slug')).code, 1)
  assert.equal((await run('open', 'proof', '20260101-121212-missing-abcd')).code, 1)
  assert.equal((await run('open', 'digest', 'missing-digest-id')).code, 1)

  // UI-05: focus chat, dock, canvas; refuse ui forward (no invented Forward stack)
  assert.equal((await ok('ui', 'focus', 'chat')).view.focus, 'chat')
  assert.equal((await ok('ui', 'focus', 'dock')).view.focus, 'agents')
  assert.equal((await ok('ui', 'focus', 'canvas')).view.focus, 'screen')
  assert.equal((await run('ui', 'forward')).code, 1)

  // PF-01 (Models origin) + UI-05 (editor guard, multi-stop trail, breadcrumb jump restoring Work tab + project filter)
  await ok('open', 'work')
  useWorkTab.getState().choose('reviews')
  useProjectChoice.getState().choose(harbor)
  const modelsOpen = await ok('open', 'project', harbor, '--section', 'models')
  assert.equal(modelsOpen.view.screen, 'project')
  assert.equal(useView.getState().project, harbor)
  assert.equal(page.activeElement(), modelProofButton)

  // Active non-composer editor blocks ui back / ui leave / ui trail jump
  editorInput!.focus()
  assert.equal((await run('ui', 'back')).code, 1)
  assert.equal((await run('ui', 'leave')).code, 1)
  assert.equal((await run('ui', 'trail', '0')).code, 1)
  // Retained main chat composer permits navigation
  const composer = page.document.querySelector('[data-chat-side] [data-part="composer"] textarea[aria-label="Message hobkin"]') as unknown as { matches: (s: string) => boolean; focus: () => void }
  composer.matches = (s: string) => s.includes('Message hobkin')
  composer.focus()

  const proofFromModels = await ok('open', 'proof', proofRunId)
  assert.equal(proofFromModels.view.screen, 'proof')
  assert.equal(proofFromModels.view.proofWindow.id, proofRunId)
  const trail = await ok('ui', 'trail')
  assert.deepEqual(trail.view.trail.map((s: { screen: string }) => s.screen), ['work', 'project', 'proof'])

  // Return one step from proof to exact project (PF-01 Models return)
  const backToProject = await ok('ui', 'back')
  assert.equal(backToProject.view.screen, 'project')
  assert.equal(useView.getState().project, harbor)

  // Re-open proof and breadcrumb-jump directly to index 0 (Work), verifying Work tab + project filter restoration
  await ok('open', 'proof', proofRunId)
  assert.equal((await run('ui', 'trail', '2')).code, 1, 'cannot jump to current stop')
  assert.equal((await run('ui', 'trail', '4')).code, 1, 'cannot jump past trail end')
  const jumped = await ok('ui', 'trail', '0')
  assert.equal(jumped.view.screen, 'work')
  assert.equal(jumped.view.effect, 'back')
  assert.equal(useWorkTab.getState().tab, 'reviews')
  assert.equal(useProjectChoice.getState().slug, harbor)

  // PF-01 (activity proof origin + return) + UI-05 (focus agent)
  const agentProofFocus = await ok('open', 'agent', durableHandle, '--entry-detail', 'cmd-proof-1')
  assert.equal(agentProofFocus.view.screen, 'agent')
  assert.equal(agentProofFocus.view.agentDetail.id, 'cmd-proof-1')
  assert.equal(page.activeElement(), activityProofButton)
  assert.equal((await ok('ui', 'focus', 'agent')).view.focus, 'agent-chat')

  const proofFromActivity = await ok('open', 'proof', proofRunId)
  assert.equal(proofFromActivity.view.screen, 'proof')
  const backToAgent = await ok('ui', 'back')
  assert.equal(backToAgent.view.screen, 'agent')
  assert.equal(useView.getState().openAgent, agentCanvasId)

  assert.equal(modelCalls, 0)
})
