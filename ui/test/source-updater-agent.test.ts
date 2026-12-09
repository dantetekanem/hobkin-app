import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import { initialHostState, type HostState } from '../src/lib/host/state.ts'
import { createSourceUpdaterAccess } from '../src/features/update/source-updater-agent.ts'

const id = '01234567'
const row = { id, title: 'Update hobkin', cwd: '/copy', createdAt: '2026-12-03T00:00:00Z', state: 'working', run: 'first' } as HobkinSummary
const proof = { id, createdAt: row.createdAt, home: '/home', epoch: 'native1' }
function live(epoch: number): HostState {
  return { ...initialHostState, link: 'open', home: '/home', snapshotReady: true, epoch,
    owner: { state: 'live', limits: { images: 1, imageBytes: 1 } }, snapshot: { connection: 'connected', hobkins: [row], sourceUpdater: proof } }
}

test('a fresh renderer independently attests the already-existing updater; open needs actual rendered creation identity', async () => {
  let host = live(1)
  let opened: string[] = []
  let drawn = true
  const access = () => createSourceUpdaterAccess({ host: () => host, navigate: value => opened.push(value), painted: async () => {},
    rendered: (agent, createdAt, epoch) => drawn && agent === `hobkin:${id}` && createdAt === row.createdAt && epoch === proof.epoch })
  assert.deepEqual(access().read(), { id, state: 'working', run: 'first' })
  host = live(2)
  assert.deepEqual(access().read(), { id, state: 'working', run: 'first' })
  assert.equal(await access().open(id), true)
  drawn = false
  assert.equal(await access().open(id), false)
  assert.deepEqual(opened, [`hobkin:${id}`, `hobkin:${id}`])
  opened = []
  host.snapshot.hobkins = [{ ...row, createdAt: '2026-12-04T00:00:00Z' }]
  assert.deepEqual(access().read(), { id: null, state: 'unknown', run: null })
  assert.equal(await access().open(id), false)
  host = live(3)
  delete host.snapshot.sourceUpdater
  assert.equal(await access().open(id), false)
  host = live(4)
  host.snapshotReady = false
  assert.equal(await access().open(id), false)
  assert.deepEqual(opened, [])
})

test('owner, renderer epoch or original agent change during a paint cannot report open', async () => {
  for (const replace of [
    (host: HostState) => ({ ...host, epoch: host.epoch + 1 }),
    (host: HostState) => ({ ...host, snapshot: { ...host.snapshot, sourceUpdater: { ...proof, epoch: 'native2' } } }),
    (host: HostState) => ({ ...host, snapshot: { ...host.snapshot, hobkins: [] } }),
    (host: HostState) => ({ ...host, snapshot: { ...host.snapshot, hobkins: [{ ...row, createdAt: '2026-12-04T00:00:00Z' }] } }),
  ]) {
    let host = live(1)
    const access = createSourceUpdaterAccess({ host: () => host, navigate: () => {}, painted: async () => { host = replace(host) }, rendered: () => true })
    assert.equal(await access.open(id), false)
  }
})
