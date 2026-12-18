import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { RunSummary, WireSnapshot } from '#shared/protocol/snapshot.ts'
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

test('ChatAvatar shows a running count badge near the pet only when 4 or more hobkins are running', async () => {
  const previousHost = hostStore.getState()
  const previousSettings = useSettings.getState()
  const setSnapshot = (snapshot: WireSnapshot) =>
    hostStore.setState({ link: 'open', home: '/fake/.hobkin', snapshotReady: true, snapshot })

  try {
    useSettings.setState({ pet: 'ears' })
    // 3 running + 3 waiting = 6 listed, only 3 active -> no badge.
    setSnapshot({
      hobkins: [workingHobkin('h1'), workingHobkin('h2'), workingHobkin('h3'), waitingHobkin('w1'), waitingHobkin('w2'), waitingHobkin('w3')],
      runs: [],
    })

    const view = await mountView(() => createElement(ChatAvatar, { typing: false, followWithin: { current: null } }))
    try {
      const pet = view.container.firstChild!
      assert.ok('data-hob-home' in pet.attributes)
      assert.ok('data-chat-pet' in pet.attributes)
      assert.ok('data-mood' in (pet.firstChild?.attributes ?? {}), 'Hob stays the first child of the pet button')
      assert.equal(findBadge(pet), null, 'hidden when fewer than 4 are running')
      assert.equal(pet.attributes['aria-label'], 'hobkin')

      // 4th active starts (3 working durable + 1 active run, plus waiting durable) -> shows 4.
      await view.change(() =>
        setSnapshot({
          hobkins: [workingHobkin('h1'), workingHobkin('h2'), workingHobkin('h3'), waitingHobkin('w1')],
          runs: [runningJob('r1')],
        }),
      )
      const four = findBadge(pet)
      assert.ok(four, 'shown when 4 are running')
      assert.equal(four.attributes['data-running-hobkins-count'], '4')
      assert.equal(four.textContent, '4')
      assert.equal(pet.attributes['aria-label'], 'hobkin, 4 hobkins running')
      assert.ok('data-mood' in (pet.firstChild?.attributes ?? {}), 'Hob remains the first child')

      // 5th active starts -> updates to 5.
      await view.change(() =>
        setSnapshot({
          hobkins: [workingHobkin('h1'), workingHobkin('h2'), workingHobkin('h3'), workingHobkin('h4')],
          runs: [runningJob('r1')],
        }),
      )
      const five = findBadge(pet)
      assert.equal(five?.attributes['data-running-hobkins-count'], '5')
      assert.equal(five?.textContent, '5')

      // In No Pet mode, the pet-anchored badge is hidden too.
      await view.change(() => useSettings.setState({ pet: 'none' }))
      assert.equal(findBadge(pet), null)

      // Back to pet mode and dropping to 3 active hides the badge again.
      await view.change(() => {
        useSettings.setState({ pet: 'ears' })
        setSnapshot({
          hobkins: [workingHobkin('h1'), workingHobkin('h2'), workingHobkin('h3'), waitingHobkin('h4')],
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
