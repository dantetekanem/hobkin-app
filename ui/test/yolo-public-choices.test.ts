import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { WebSocket } from 'ws'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { SocketLike } from '../src/lib/host/connection.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'

const isolated = 'HOBKIN_YOLO_PUBLIC_CHOICES'
const cli = fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))
const project = 'public-fixture'
const prUrl = 'https://example.invalid/org/public-fixture/pull/17'
type Target = { ref: string; kind: string; label: string; target: string; effect: string }
type FixtureNodeList<T extends Element> = ReadonlyArray<T> & { item(index: number): T | null }
const fixtureNodeList = <T extends Element>(nodes: readonly T[]): FixtureNodeList<T> => {
  const list = [...nodes]
  return Object.assign(list, { item: (index: number) => list[index] ?? null })
}
const trust = [
  { key: 'by-itself', value: 0.75, unit: 'share' },
  { key: 'regressed', value: 0, unit: 'count' },
  { key: 'held', value: 2, unit: 'count' },
] as const

if (process.env[isolated] !== '1') {
  test('public YOLO choice journeys use the authenticated host and mounted window', { timeout: 45_000 }, async () => {
    const temp = realpathSync(mkdtempSync(join(tmpdir(), 'yolo-public-choices-')))
    try {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, ['test', '--timeout=30000', fileURLToPath(import.meta.url)], {
        timeout: 40_000,
        env: { ...process.env, HOME: temp, XDG_CONFIG_HOME: temp, HOBKIN_HOME: join(temp, 'home'), [isolated]: '1', PATH: process.env.PATH ?? '' },
      })
      assert.match(stdout + stderr, /1 pass/)
    } finally { rmSync(temp, { recursive: true, force: true }) }
  })
} else {
  test('public YOLO inspection, project substitution, and PR handoff stay scoped to the drawn controls', { timeout: 35_000 }, async t => {
    const temp = process.env.HOME!, home = process.env.HOBKIN_HOME!
    assert.ok(temp.includes('yolo-public-choices-'))
    assert.equal(home, join(temp, 'home'))
    const previousLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
    const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
    const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
    if (!previousLocation) Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '' } })
    const stored = new Map<string, string>()
    const localStorage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value) },
      removeItem: (key: string) => { stored.delete(key) },
    }
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage })
    Object.defineProperty(globalThis, 'window', { configurable: true, value: { ...(previousWindow?.value ?? {}), localStorage } })

    const [
      { APP_ORIGIN, DEV_UI_ORIGIN }, { startHost }, { afterTest, Client },
      { HostConnection }, { hostStore }, { useView }, { sampleWork },
      { SAMPLE_YOLO }, { createUiDrive }, { mountedShell }, { openMountedYolo }, { mountedYoloChoices },
    ] = await Promise.all([
      import('../../host/src/access.ts'), import('../../host/src/host.ts'), import('../../host/test/support.ts'),
      import('../src/lib/host/connection.ts'), import('../src/lib/host/client.ts'), import('../src/app/view-store.ts'), import('../src/features/work/sample.ts'),
      import('../src/features/settings/yolo.ts'), import('../src/app/ui-drive.ts'), import('../src/app/shell-window.ts'), import('../src/app/yolo-window.ts'), import('../src/app/yolo-choices.ts'),
    ])
    const oldHost = hostStore.getState(), oldView = useView.getState()
    const sample = sampleWork()
    const yolo = {
      ...SAMPLE_YOLO,
      on: false,
      projects: [{ ...SAMPLE_YOLO.projects[0]!, slug: project, name: 'Public fixture', on: false, ready: false, changes: [] }],
    }
    const work = { ...sample, enabled: false, agents: 0, yolo }
    const host = await startHost({
      root: home, origins: [APP_ORIGIN, DEV_UI_ORIGIN], keychain: false, integrationFolder: [],
      scripted: { reply: () => { throw new Error('Provider use is forbidden in this fixture') } },
    })
    afterTest(t, () => host.close())
    const hostClient = await Client.connect(host)
    afterTest(t, () => hostClient.close())
    await hostClient.live()

    hostStore.setState({
      ...oldHost, home, epoch: oldHost.epoch + 1, link: 'open',
      owner: { state: 'live', limits: { images: 0, imageBytes: 0 } }, snapshotReady: true,
      snapshot: { ...oldHost.snapshot, connection: 'connected' }, work,
    }, true)
    useView.setState({ screen: 'home', trail: [], openAgent: null })

    let active: HTMLElement | null = null
    let overlay: string | null = null
    let overlayStack: NonNullable<UiDriveObservation['overlayStack']> = []
    let projectClicks = 0, prClicks = 0
    const makeNode = (initial: Record<string, string> = {}, click = () => {}): HTMLElement => {
      const attrs = { ...initial }
      const dataset: Record<string, string> = {}
      for (const [key, value] of Object.entries(attrs)) {
        if (key.startsWith('data-')) dataset[key.slice(5).replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())] = value
      }
      const node = {
        tagName: 'BUTTON', attrs, dataset, isConnected: true,
        textContent: attrs['aria-label'] ?? 'Open',
        getAttribute: (key: string) => attrs[key] ?? null,
        setAttribute: (key: string, value: string) => {
          attrs[key] = value
          if (key.startsWith('data-')) dataset[key.slice(5).replace(/-([a-z])/g, (_match, letter: string) => letter.toUpperCase())] = value
        },
        hasAttribute: (key: string) => Object.hasOwn(attrs, key),
        matches: (_selector: string) => false,
        closest: (_selector: string) => null,
        scrollIntoView: () => {},
        focus: () => { active = node as unknown as HTMLElement },
        click,
        querySelectorAll: (_selector: string) => fixtureNodeList<HTMLElement>([]),
        getClientRects: () => [{}],
      }
      return node as unknown as HTMLElement
    }
    const projectTarget = makeNode({
      'aria-label': 'Open', 'data-yolo-follow-kind': 'project', 'data-yolo-follow-target': project, 'data-yolo-follow-effect': 'navigate',
    }, () => { projectClicks++; useView.getState().openProject(project) })
    const externalPr = makeNode({
      'aria-label': 'Open', href: prUrl, 'data-yolo-follow-kind': 'pr', 'data-yolo-follow-target': prUrl, 'data-yolo-follow-effect': 'handoff',
    }, () => { prClicks++ })
    let targets = [projectTarget, externalPr]
    const trustNodes = trust.map(({ key, value, unit }) => makeNode({
      'data-yolo-trust-key': key, 'data-yolo-trust-value': String(value), 'data-yolo-trust-unit': unit,
    }))
    const card = makeNode({ 'data-yolo-card': project })
    Object.defineProperty(card, 'querySelectorAll', { value: (selector: string) =>
      selector === '[data-yolo-follow-kind]' ? fixtureNodeList(targets) : fixtureNodeList<HTMLElement>([]),
    })
    const root = makeNode({ 'data-yolo-page': '' })
    Object.defineProperty(root, 'querySelectorAll', { value: (selector: string) => selector === '[data-yolo-card]' ? fixtureNodeList([card])
      : selector === '[data-yolo-trust-key]' ? fixtureNodeList(trustNodes)
        : selector === '[data-yolo-follow-kind]' ? fixtureNodeList(targets)
          : fixtureNodeList<HTMLElement>([]),
    })
    let projectDestination = makeNode({ 'data-project-drive-slug': project, 'data-project-drive-kind': 'taken' })
    const content = {
      querySelectorAll: (selector: string) => selector === '[data-project-drive-slug]' ? fixtureNodeList([projectDestination])
        : selector === '[data-yolo-page]' ? fixtureNodeList([root]) : fixtureNodeList<HTMLElement>([]),
    }
    const page = {
      get activeElement() { return active },
      querySelectorAll: (selector: string) => selector === '[data-yolo-page]' ? fixtureNodeList([root])
        : selector === '[data-yolo-rules-dialog]' ? fixtureNodeList<HTMLElement>([]) : fixtureNodeList<HTMLElement>([]),
    } as unknown as Document
    const observe = (): UiDriveObservation => {
      const view = useView.getState()
      const routeKey = view.screen === 'project' ? `project:${view.project}` : view.screen
      return {
        screen: view.screen, routeKey, owner: content, visible: true,
        focus: active ? 'screen' : null, overlay, overlayStack,
        selection: view.screen === 'project' ? `project:${view.project}` : null, controls: [],
      }
    }
    let clock = 0
    const drawn = (node: Element | null | undefined): node is HTMLElement => !!node?.isConnected && node.getClientRects().length > 0
    const mounted = createUiDrive({
      shell: mountedShell(page, (node): node is HTMLElement => !!node, () => true).shell,
      observe, currentScreen: () => observe().screen, currentRoute: () => observe().routeKey!,
      subscribeView: useView.subscribe, navigate: () => { throw new Error('unexpected generic navigation') },
      openYolo: (action, before, mayAct) => openMountedYolo(action, before, page, drawn, () => true, mayAct),
      yoloChoices: mountedYoloChoices(page, drawn, () => true),
      now: () => clock, wait: async () => { clock += 100 },
    })
    let socketOpened!: () => void, hostStateReady!: () => void
    const connection = new HostConnection({
      discover: async () => ({ url: host.url, token: host.token }),
      createSocket: url => {
        const socket = new WebSocket(url, { origin: APP_ORIGIN })
        socket.once('open', () => socketOpened())
        return socket as unknown as SocketLike
      },
      onMessage: message => { if (message.type === 'state' && message.set?.connection === 'connected') hostStateReady() },
      onLink: () => {}, createUiDrive: () => mounted,
    })
    const connected = new Promise<void>(resolve => { socketOpened = resolve })
    const hostState = new Promise<void>(resolve => { hostStateReady = resolve })

    afterTest(t, async () => {
      connection.stop()
      mounted.dispose()
      hostStore.setState(oldHost, true)
      useView.setState(oldView, true)
      if (previousLocation) Object.defineProperty(globalThis, 'location', previousLocation)
      else Reflect.deleteProperty(globalThis, 'location')
      if (previousStorage) Object.defineProperty(globalThis, 'localStorage', previousStorage)
      else Reflect.deleteProperty(globalThis, 'localStorage')
      if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
      else Reflect.deleteProperty(globalThis, 'window')
    })
    connection.start()
    await connected
    await hostState

    const run = (...args: string[]) => new Promise<{ code: number; out: string; err: string }>(resolve => {
      execFile(process.execPath, [cli, 'open', 'yolo', '--project', project, ...args, '--json', '--home', home], {
        cwd: temp, timeout: 10_000, env: { HOME: temp, HOBKIN_HOME: home, PATH: process.env.PATH ?? '' },
      }, (error, out, err) => resolve({ code: error ? 1 : 0, out, err }))
    })
    const open = async (...args: string[]) => {
      const result = await run(...args)
      assert.equal(result.code, 0, result.err)
      return JSON.parse(result.out) as { view: { yolo: Record<string, any> } }
    }
    const reject = async (...args: string[]) => {
      const result = await run(...args)
      assert.notEqual(result.code, 0, 'a substituted or stale target must not receive a success receipt')
      assert.equal(result.out, '')
      assert.match(result.err, /unavailable|stale|timeout/i)
    }

    const inspection = await open('--inspect')
    const offers = inspection.view.yolo.targets as Target[]
    assert.deepEqual(inspection.view.yolo.trust, trust)
    assert.equal(inspection.view.yolo.project, project)
    assert.equal(inspection.view.yolo.inspect, true)
    assert.equal(offers.length, 2)
    assert.deepEqual(offers.map(({ kind, label, target, effect }) => ({ kind, label, target, effect })), [
      { kind: 'project', label: 'Open', target: project, effect: 'navigate' },
      { kind: 'pr', label: 'Open', target: prUrl, effect: 'handoff' },
    ])
    assert.notEqual(offers[0]!.ref, offers[1]!.ref, 'identical visible labels still have different exact refs')

    const opened = await open('--follow', offers[0]!.ref)
    assert.deepEqual(opened.view.yolo, {
      project, follow: offers[0]!.ref, kind: 'project', target: project, status: 'opened', screen: 'project',
    })
    assert.equal(observe().routeKey, `project:${project}`)
    assert.equal(projectClicks, 1)
    assert.equal(projectDestination.getAttribute('data-project-drive-slug'), 'public-fixture')
    assert.match(projectDestination.getAttribute('data-project-drive-kind') ?? '', /^(taken|not-taken)$/)
    assert.equal(content.querySelectorAll('[data-project-drive-slug]').length, 1)
    assert(drawn(projectDestination), 'the exact project destination body is drawn')

    const toSubstitute = await open('--inspect')
    const substitutedRef = (toSubstitute.view.yolo.targets as Target[]).find(({ kind }) => kind === 'project')!.ref
    projectDestination.setAttribute('data-project-drive-slug', 'different-project')
    await reject('--follow', substitutedRef)
    assert.equal(projectClicks, 2, 'the inspected native navigation is the only action; a wrong landing is not acknowledged')
    assert.equal(observe().routeKey, `project:${project}`)
    assert.equal(projectDestination.getAttribute('data-project-drive-slug'), 'different-project', 'a correct route with the other project body is not accepted')
    projectDestination.setAttribute('data-project-drive-slug', project)

    const secondInspection = await open('--inspect')
    const currentTargets = secondInspection.view.yolo.targets as Target[]
    const prOffer = currentTargets.find(({ kind }) => kind === 'pr')!
    const beforeHandoff = observe()
    const awaiting = await open('--follow', prOffer.ref)
    assert.deepEqual(awaiting.view.yolo, {
      project, follow: prOffer.ref, kind: 'pr', target: prUrl, status: 'awaiting-user', screen: 'yolo',
    })
    assert.equal(observe().screen, 'yolo')
    assert.equal(observe().overlay, beforeHandoff.overlay)
    assert.deepEqual(observe().overlayStack, beforeHandoff.overlayStack)
    assert.equal(active, externalPr, 'the external PR is focused for the user rather than opened')
    assert.equal(projectClicks, 2)
    assert.equal(prClicks, 0)

    const coveredInspection = await open('--inspect')
    const coveredRef = (coveredInspection.view.yolo.targets as Target[]).find(({ kind }) => kind === 'pr')!.ref
    const focusBeforeCoveredRefusal = active
    assert.equal(observe().overlay, null)
    overlay = 'dialog'
    overlayStack = ['dialog']
    await reject('--follow', coveredRef)
    assert.equal(observe().overlay, 'dialog')
    assert.deepEqual(observe().overlayStack, ['dialog'])
    assert.equal(active, focusBeforeCoveredRefusal)
    assert.equal(projectClicks, 2)
    assert.equal(prClicks, 0)
    overlay = null
    overlayStack = []

    const changedInspection = await open('--inspect')
    const changedRef = (changedInspection.view.yolo.targets as Target[]).find(({ kind }) => kind === 'pr')!.ref
    externalPr.setAttribute('href', 'https://example.invalid/org/public-fixture/pull/18')
    externalPr.setAttribute('data-yolo-follow-target', 'https://example.invalid/org/public-fixture/pull/18')
    const focusBeforeChangedRefusal = active
    await reject('--follow', changedRef)
    assert.equal(observe().screen, 'yolo')
    assert.equal(active, focusBeforeChangedRefusal)
    assert.equal(prClicks, 0)

    const replacedInspection = await open('--inspect')
    const replacedRef = (replacedInspection.view.yolo.targets as Target[]).find(({ kind }) => kind === 'pr')!.ref
    externalPr.setAttribute('href', prUrl)
    externalPr.setAttribute('data-yolo-follow-target', prUrl)
    targets = [projectTarget, makeNode({
      'aria-label': 'Open', href: prUrl, 'data-yolo-follow-kind': 'pr', 'data-yolo-follow-target': prUrl, 'data-yolo-follow-effect': 'handoff',
    })]
    const focusBeforeReplacementRefusal = active
    await reject('--follow', replacedRef)
    assert.equal(observe().screen, 'yolo')
    assert.equal(active, focusBeforeReplacementRefusal)
    assert.equal(prClicks, 0)

    assert.equal(work.enabled, false)
    assert.equal(work.agents, 0)
    assert.equal(work.yolo?.on, false)
    assert.equal(projectClicks, 2)
    assert.equal(prClicks, 0)
  })
}
