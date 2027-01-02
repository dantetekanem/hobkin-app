import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { PoolJob, PoolMachine, PoolOverview } from '#shared/protocol/pool.ts'
import { DelegatedJobs, poolJobWords } from '../src/app/pool-jobs.tsx'
import { POOL_ACTIVE_MS, POOL_IDLE_MS, refreshPool, type PoolReading } from '../src/lib/host/pool.ts'

const job: PoolJob = {
  id: 'p1', title: 'Check the build', state: 'queued', machine: null, pin: null, contactLost: false, cancelPending: false,
}
const overview = (jobs: PoolJob[]): PoolOverview => ({ jobs, machines: [] })

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

test('a pin waits for a machine; it does not say the job is already running there', () => {
  expect(poolJobWords(job)).toBe('Queued · Unassigned')
  expect(poolJobWords({ ...job, pin: 'studio' })).toBe('Queued · Waiting for studio')
  expect(poolJobWords({ ...job, state: 'sending', machine: 'studio' })).toBe('Sending · studio')
  expect(poolJobWords({ ...job, state: 'accepted', machine: 'studio' })).toBe('Accepted · studio')
})

test('losing contact or asking to cancel does not claim a known outcome', () => {
  const running: PoolJob = { ...job, state: 'running', machine: 'studio' }
  const offline: PoolMachine = { name: 'studio', eligible: true, revoked: false, reachable: false, occupied: 1, slots: 2, free: 1 }
  expect(poolJobWords(running)).toBe('Running · studio')
  expect(poolJobWords({ ...running, contactLost: true })).toBe('Contact lost · studio')
  expect(poolJobWords({ ...running, cancelPending: true })).toBe('Cancellation pending · studio')
  expect(poolJobWords({ ...job, pin: 'studio' }, [offline])).toBe('Queued · Waiting for studio (offline)')
  expect(poolJobWords(running, [offline])).toBe('Contact lost · studio (offline)')
})

test('the dock follows a job from the queue to its machine and removes it on completion', async () => {
  const replies = [overview([job]), overview([{ ...job, state: 'running', machine: 'studio' }]), overview([])]
  const dock: string[] = []
  const subscribed = deferred<() => Promise<void>>()
  const stop = refreshPool(async () => replies.shift()!, ({ snapshot }) => {
    dock.push(renderToStaticMarkup(createElement(DelegatedJobs, { pool: snapshot })))
  }, refresh => {
    subscribed.resolve(refresh)
    return () => {}
  })
  const tick = await subscribed.promise
  await tick()
  await tick()
  stop()

  expect(dock[0]).toContain(job.title)
  expect(dock[0]).toContain('Queued · Unassigned')
  expect(dock[1]).toContain('Running · studio')
  expect(dock[2]).toBe('')
})

test('a slow read cannot overlap the next one, and a failure clears old facts', async () => {
  const replies: PoolReading[] = []
  const slow = deferred<PoolOverview>()
  const subscribed = deferred<() => Promise<void>>()
  let reads = 0
  const stop = refreshPool(async () => ++reads === 1 ? overview([job]) : slow.promise, value => replies.push(value), refresh => {
    subscribed.resolve(refresh)
    return () => {}
  })
  const tick = await subscribed.promise
  const pending = tick()
  await tick()
  slow.reject(new Error('host lost'))
  await pending
  stop()

  expect(reads).toBe(2)
  expect(replies).toEqual([{ status: 'live', snapshot: overview([job]) }, { status: 'unavailable', snapshot: null }])
})

test('an older host is identified once and is not polled again until reconnect', async () => {
  const answer = deferred<PoolReading>()
  let subscriptions = 0
  const olderHost = Object.assign(new Error('Unsupported command'), { code: 'unknown-command' })
  const stop = refreshPool(async () => { throw olderHost }, answer.resolve, () => {
    subscriptions++
    return () => {}
  })
  expect(await answer.promise).toEqual({ status: 'older-host', snapshot: null })
  expect(subscriptions).toBe(0)
  stop()
})

test('a stopped read cannot publish or subscribe after a host or project change', async () => {
  const pending = deferred<PoolOverview>()
  const values: PoolReading[] = []
  let subscriptions = 0
  const stop = refreshPool(() => pending.promise, value => values.push(value), () => {
    subscriptions++
    return () => {}
  })
  stop()
  pending.resolve(overview([job]))
  await pending.promise
  expect(values).toEqual([])
  expect(subscriptions).toBe(0)
})

test('pool polling backs off to 30s when idle (no machines or jobs) and snaps back to 2s when active', async () => {
  const replies: PoolOverview[] = [
    { machines: [], jobs: [] },
    { machines: [], jobs: [job] },
    { machines: [], jobs: [] },
  ]
  const intervals: number[] = []
  let tick!: () => Promise<void>
  const stop = refreshPool(
    async () => replies.shift()!,
    () => {},
    (refresh, everyMs) => {
      intervals.push(everyMs)
      tick = refresh
      return () => {}
    },
  )
  await Promise.resolve()
  await Promise.resolve()
  expect(intervals).toEqual([POOL_IDLE_MS])

  await tick()
  expect(intervals).toEqual([POOL_IDLE_MS, POOL_ACTIVE_MS])

  await tick()
  expect(intervals).toEqual([POOL_IDLE_MS, POOL_ACTIVE_MS, POOL_IDLE_MS])
  stop()
})

test('usePoolVisibility deduplicates concurrent callers sharing (home, epoch, cwd) into one ref-counted poll', async () => {
  const { spyOn } = await import('bun:test')
  const { HostConnection } = await import('../src/lib/host/connection.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { usePoolVisibility } = await import('../src/lib/host/pool.ts')
  const { mountView } = await import('./view-draws.ts')

  const previous = hostStore.getState()
  const command = spyOn(HostConnection.prototype, 'command').mockResolvedValue({ machines: [], jobs: [job] })
  hostStore.setState({ ...previous, home: '/pool-dedup-home', epoch: 77, link: 'open', snapshotReady: true }, true)

  const seen: PoolReading[] = []
  function Reader({ cwd }: { cwd?: string }) {
    seen.push(usePoolVisibility(cwd))
    return null
  }

  const view = await mountView(() => createElement('div', null, createElement(Reader), createElement(Reader)))
  try {
    await new Promise((resolve) => setTimeout(resolve, 25))
    expect(command.mock.calls.filter(([name]) => name === 'pool.overview')).toHaveLength(1)
    expect(seen.at(-1)).toEqual({ status: 'live', snapshot: { machines: [], jobs: [job] } })
  } finally {
    await view.unmount()
    command.mockRestore()
    hostStore.setState(previous, true)
  }
})
