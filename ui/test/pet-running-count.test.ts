import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { RunSummary, WireSnapshot } from '#shared/protocol/snapshot.ts'
import type { TeamsAgent } from '#shared/protocol/teams.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { useSettings } from '../src/features/settings/store.ts'
import { mountView } from './view-draws.ts'

const { ChatAvatar } = await import('../src/features/chat/ChatAvatar.tsx')

const workingHobkin = (id: string): HobkinSummary => ({
  id,
  title: `Hobkin ${id}`,
  cwd: '/fake/app',
  engine: { kind: 'tier', tier: 'high' },
  state: 'working',
  run: `hobkin:${id}:1`,
  turns: 1,
  last: null,
  waiting: null,
  createdAt: '2026-12-18T10:00:00.000Z',
})

const waitingHobkin = (id: string): HobkinSummary => ({
  ...workingHobkin(id),
  state: 'waiting',
  run: null,
  waiting: { since: '2026-12-18T10:01:00.000Z', seen: true },
})

const runningJob = (id: string): RunSummary => ({
  id,
  title: `Job ${id}`,
  state: 'running',
  kind: 'background',
  cwd: '/fake/app',
})

function findBadge(root: { childNodes: any[]; attributes: Record<string, string> }): any | null {
  if ('data-running-hobkins-count' in root.attributes) return root
  for (const child of root.childNodes) {
    const found = findBadge(child)
    if (found) return found
  }
  return null
}

test('ChatAvatar shows the total listed agents count badge near the pet when 4 or more agents are listed', async () => {
  const previousHost = hostStore.getState()
  const previousSettings = useSettings.getState()
  const setSnapshot = (snapshot: WireSnapshot) =>
    hostStore.setState({ link: 'open', home: '/fake/.hobkin', snapshotReady: true, snapshot })

  try {
    useSettings.setState({ pet: 'ears' })
    // 2 working + 1 waiting = 3 listed -> no badge below 4.
    setSnapshot({
      hobkins: [workingHobkin('h1'), workingHobkin('h2'), waitingHobkin('w1')],
      runs: [],
    })

    const view = await mountView(() => createElement(ChatAvatar, { typing: false, followWithin: { current: null } }))
    try {
      const pet = view.container.firstChild!
      assert.ok('data-hob-home' in pet.attributes)
      assert.ok('data-chat-pet' in pet.attributes)
      assert.ok('data-mood' in (pet.firstChild?.attributes ?? {}), 'Hob stays the first child of the pet button')
      assert.equal(findBadge(pet), null, 'hidden when fewer than 4 agents are listed')
      assert.equal(pet.attributes['aria-label'], 'hobkin')

      // 3 working + 3 waiting = 6 listed -> shows 6 (counts waiting agents in the dock too).
      await view.change(() =>
        setSnapshot({
          hobkins: [workingHobkin('h1'), workingHobkin('h2'), workingHobkin('h3'), waitingHobkin('w1'), waitingHobkin('w2'), waitingHobkin('w3')],
          runs: [],
        }),
      )
      const six = findBadge(pet)
      assert.ok(six, 'shown when 4 or more agents are listed')
      assert.equal(six.attributes['data-running-hobkins-count'], '6')
      assert.equal(six.textContent, '6')
      assert.equal(pet.attributes['aria-label'], 'hobkin, 6 agents')
      assert.ok('data-mood' in (pet.firstChild?.attributes ?? {}), 'Hob remains the first child')

      // 6 working + 3 waiting + 1 running job = 10 listed -> updates to 10.
      await view.change(() =>
        setSnapshot({
          hobkins: [
            workingHobkin('h1'), workingHobkin('h2'), workingHobkin('h3'),
            workingHobkin('h4'), workingHobkin('h5'), workingHobkin('h6'),
            waitingHobkin('w1'), waitingHobkin('w2'), waitingHobkin('w3'),
          ],
          runs: [runningJob('r1')],
        }),
      )
      const ten = findBadge(pet)
      assert.equal(ten?.attributes['data-running-hobkins-count'], '10')
      assert.equal(ten?.textContent, '10')

      const listed = hostStore.getState().snapshot
      const child = (from: TeamsAgent['from']): TeamsAgent => ({ key: 'scan', name: 'scan', task: 'scan', state: 'running', from })
      const active: WireSnapshot = {
        ...listed,
        teamsAgents: { '#main': [child('teams')], 'hobkin:h1:1': [child('claude')], r1: [child('antigravity')] },
        mainChildren: [{ id: 'a', name: 'review', state: 'running' }],
        jobChildren: { 'hobkin:h2:1': [{ id: 'b', name: 'review', state: 'queued' }] },
      }
      await view.change(() => setSnapshot(active))
      assert.equal(findBadge(pet)?.textContent, '10+5')
      assert.equal(pet.attributes['aria-label'], 'hobkin, 10 agents, 5 active subagents')
      assert.equal(pet.attributes.title, '10 agents, 5 active subagents')

      await view.change(() => hostStore.setState({ snapshotReady: false }))
      assert.equal(findBadge(pet)?.textContent, '10', 'retained rows during reconnect are not live')
      await view.change(() => setSnapshot({ ...active, connection: 'offline' }))
      assert.equal(findBadge(pet)?.textContent, '10')
      await view.change(() => setSnapshot(active))
      assert.equal(findBadge(pet)?.textContent, '10+5')

      await view.change(() => setSnapshot({
        ...listed,
        teamsAgents: { r1: [{ ...child('antigravity'), state: 'done' }] },
        mainChildren: [{ id: 'a', name: 'review', state: 'stopped' }],
        jobChildren: active.jobChildren,
      }))
      assert.equal(findBadge(pet)?.textContent, '10+1')
      assert.equal(pet.attributes['aria-label'], 'hobkin, 10 agents, 1 active subagent')
      await view.change(() => setSnapshot(listed))
      assert.equal(findBadge(pet)?.textContent, '10')
      assert.equal(pet.attributes.title, '10 agents')

      // In No Pet mode, the pet-anchored badge is hidden too.
      await view.change(() => {
        setSnapshot(active)
        useSettings.setState({ pet: 'none' })
      })
      assert.equal(findBadge(pet), null)

      // Back to pet mode and dropping to 3 listed hides the badge again.
      await view.change(() => {
        useSettings.setState({ pet: 'ears' })
        setSnapshot({
          ...active,
          hobkins: [workingHobkin('h1'), workingHobkin('h2'), waitingHobkin('h3')],
          runs: [],
        })
      })
      assert.equal(findBadge(pet), null)
    } finally {
      await view.unmount()
    }
  } finally {
    hostStore.setState(previousHost, true)
    useSettings.setState(previousSettings, true)
  }
})
