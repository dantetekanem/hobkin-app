import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { isCommand, isScreen } from '#shared/commands/registry.ts'
import conference from '../../integrations/conference-room/integration.ts'
import { fixturePart } from './integration-fixture.ts'
import { mountCounting } from './render-count.ts'
import { loadWindowParts } from '../src/integration/load-parts.ts'
import { partScreens } from '../src/integration/screens.ts'
import { homeContributions } from '../src/integration/home.ts'
import { usePullRequests } from '../src/integration/use-pulls.ts'
import { useSpotlightTargets } from '../src/app/spotlight-entries.ts'
import { inMenu, walkScreens } from '../src/app/screens.ts'
import { hostStore } from '../src/lib/host/client.ts'

const row = (running: boolean) => [{ id: 'github', name: 'Forge', line: 'Tracks projects', running }, { id: 'studio', name: 'Studio', line: '', running: true }]

test('Conference Room requires opt-in and appears immediately before GitHub in the menu and shortcuts', async () => {
  const before = hostStore.getState()
  const { id, name, line, experimental } = conference
  const room = { ...fixturePart, manifest: conference, screens: [{ ...fixturePart.screens![0]!, id }] }
  const reviewed = { id: 'notes', integration: 'studio', label: 'Notes', line: '', keywords: [], url: `http://127.0.0.1:1234/reviewed-window/${'a'.repeat(64)}#notes` }
  try {
    hostStore.setState({ integrationCatalog: null, reviewedScreens: [] })
    await loadWindowParts({ github: async () => ({ default: fixturePart }), room: async () => ({ default: room }) })
    assert.deepEqual(partScreens().map(s => s.id), ['github'])
    assert.equal(isCommand('conference-room.watch'), false)
    hostStore.setState({ integrationCatalog: [...row(true), { id, name, line, running: true }], reviewedScreens: [reviewed] })
    assert.equal(inMenu(id), false, 'a legacy registration with the same id is not an opt-in')
    for (const running of [false, true, false, true]) {
      hostStore.setState({ integrationCatalog: [...row(true), { id, name, line, experimental, running }] })
      assert.equal(isCommand('conference-room.watch'), running)
      assert.equal(isScreen(id), running)
      assert.equal(inMenu(id), running)
      assert.equal(inMenu(id, [id]), false)
      const expected = running ? [id, 'github', 'notes'] : ['github', 'notes']
      assert.deepEqual(partScreens().map(s => s.id), expected)
      const walk = walkScreens({ screen: 'home', reviewOpen: false })
      assert.deepEqual(walk.slice(walk.indexOf('work') + 1), expected)
    }
  } finally {
    await loadWindowParts({})
    hostStore.setState(before,true)
  }
})

test('a live pause removes all contributions even with stale slices; resume restores them without pinning a hidden screen', async () => {
  const hadWindow = Object.hasOwn(globalThis, 'window')
  const before = hostStore.getState()
  const listeners = new Set<() => void>()
  const part = { ...fixturePart,
    subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener) },
    home: () => ({ cards: [] }),
    spotlight: () => [{ id: 'fixture:pull', kind: 'pull' as const, title: 'A pull', mark: { icon: fixturePart.screens![0]!.icon }, go() {} }],
    pulls: () => [{ repo: 'org/project', number: 1, title: 'A pull', labels: [], updatedAt: '', url: '', draft: false, author: null, review: 'none' as const, checks: 'none' as const }],
  }
  const schedule = { id: 'github/check', title: 'Check', integration: 'github', enabled: true, on: ['press'] }
  const reviewed = { id: 'reviewed', integration: 'github', label: 'Details', line: '', keywords: [], url: `http://127.0.0.1:1234/reviewed-window/${'a'.repeat(64)}#reviewed` }
  hostStore.setState({ link: 'open', home: '/fixture', integrationCatalog: row(true), reviewedScreens: [reviewed, { ...reviewed, id: 'notes', integration: 'studio', url: reviewed.url.replace('#reviewed', '#notes') }], snapshot: { schedules: [schedule] } })
  await loadWindowParts({ fixture: async () => ({ default: part }) })
  let targets: string[] = [], pulls = 0
  const Capture = () => {
    targets = useSpotlightTargets().map(({ id }) => id)
    pulls = usePullRequests().length
    return null
  }
  const mounted = await mountCounting(() => createElement(Capture))
  const otherPage = partScreens().find(screen => screen.id === 'notes')!.component
  try {
    for (const running of [true, false, true]) {
      const catalog = row(running)
      await mounted.change(() => hostStore.setState({ integrationCatalog: catalog }))
      assert.equal(partScreens().find(screen => screen.id === 'notes')!.component, otherPage, 'another open reviewed page keeps its iframe')
      assert.equal(isCommand('github.refresh'), running)
      assert.equal(isScreen('github'), running)
      assert.equal(listeners.size > 0, running, 'paused parts have no active subscribers')
      assert.equal(inMenu('github'), running)
      assert.equal(inMenu('github', ['github']), false)
      assert.equal(partScreens().some(screen => screen.id === 'reviewed'), running)
      for (const id of ['screen:github', 'screen:reviewed', 'fixture:pull', 'workflow:github/check']) assert.equal(targets.includes(id), running, id)
      assert.equal(pulls, Number(running))
      assert.equal(homeContributions(0, () => part.unknown, catalog).length, Number(running))
    }
  } finally {
    await mounted.unmount()
    if (!hadWindow) Reflect.deleteProperty(globalThis, 'window')
    await loadWindowParts({})
    hostStore.setState(before, true)
  }
})
