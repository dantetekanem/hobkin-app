import { expect, test } from 'bun:test'
import { mock } from 'node:test'
import { watchInternet, type InternetStatus } from '../src/app/internet-status.ts'

const flush = () => new Promise<void>(resolve => setImmediate(resolve))

function pendingProbe() {
  let resolve!: (reachable: boolean) => void
  const promise = new Promise<boolean>(done => { resolve = done })
  return { promise, resolve }
}

function agentRequests() {
  const listeners = new Set<() => void>()
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener) } },
    fail() { for (const listener of listeners) listener() },
  }
}

test('only a new agent request failure starts a probe; idle time and a successful check schedule nothing', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const requests = agentRequests()
  const changes: InternetStatus[] = []
  let checks = 0
  const monitor = watchInternet(requests.subscribe, async () => { checks++; return true }, status => changes.push(status))
  try {
    mock.timers.tick(600_000) // Includes waking after a long idle period.
    expect(checks).toBe(0)
    expect(changes).toEqual([])
    requests.fail()
    requests.fail() // Another agent failed while the probe was still running.
    await flush()
    mock.timers.tick(600_000)
    expect(checks).toBe(1)
    expect(changes).not.toContain('retrying')
    requests.fail()
    await flush()
    expect(checks).toBe(2)
  } finally { monitor.stop(); mock.timers.reset() }
})

test('a confirmed outage retries after 2, 4, then 8 seconds; Retry checks again after it pauses', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const requests = agentRequests()
  const changes: InternetStatus[] = []
  let checks = 0, reachable = false
  const monitor = watchInternet(requests.subscribe, async () => { checks++; return reachable }, status => changes.push(status))
  try {
    requests.fail()
    expect(changes).toEqual([]) // The failure alone is not proof of an outage.
    await flush()
    expect(changes.at(-1)).toBe('retrying')
    for (const delay of [2_000, 4_000, 8_000]) {
      const before = checks
      requests.fail() // More failures do not start another loop or reset the budget.
      mock.timers.tick(delay - 1)
      expect(checks).toBe(before)
      mock.timers.tick(1)
      await flush()
      expect(checks).toBe(before + 1)
    }
    expect(changes.at(-1)).toBe('paused')
    mock.timers.tick(600_000)
    expect(checks).toBe(4)
    reachable = true
    monitor.retry()
    await flush()
    expect(checks).toBe(5)
    expect(changes.at(-1)).toBe('clear')
  } finally { monitor.stop(); mock.timers.reset() }
})

test('a successful automatic retry clears the banner and returns the monitor to idle', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const requests = agentRequests()
  const changes: InternetStatus[] = []
  let checks = 0
  const monitor = watchInternet(requests.subscribe, async () => ++checks > 1, status => changes.push(status))
  try {
    requests.fail()
    await flush()
    mock.timers.tick(2_000)
    await flush()
    mock.timers.tick(600_000)
    expect(checks).toBe(2)
    expect(changes).toEqual(['retrying', 'clear'])
  } finally { monitor.stop(); mock.timers.reset() }
})

test('the outage deadline still stops a pending check and ignores its late result', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  const requests = agentRequests()
  const changes: InternetStatus[] = []
  const pending = pendingProbe()
  let checks = 0
  const monitor = watchInternet(requests.subscribe, async () => ++checks === 1 ? false : pending.promise,
    status => changes.push(status), { delays: [1, 2, 4], budget: 10 })
  try {
    requests.fail()
    await flush()
    mock.timers.tick(1)
    expect(checks).toBe(2)
    mock.timers.tick(9)
    pending.resolve(true)
    await flush()
    expect(changes).toEqual(['retrying', 'paused'])
  } finally { monitor.stop(); mock.timers.reset() }
})

test('a disconnected local host is not an internet outage; stopping ignores even an in-flight result', async () => {
  const requests = agentRequests()
  const changes: InternetStatus[] = []
  const pending = pendingProbe()
  let checks = 0
  const monitor = watchInternet(requests.subscribe, async () => {
    if (++checks === 1) throw Error('host restarting')
    return pending.promise
  }, status => changes.push(status))
  requests.fail()
  await flush()
  expect(changes).not.toContain('retrying')
  requests.fail()
  monitor.stop()
  pending.resolve(false)
  requests.fail()
  await flush()
  expect(checks).toBe(2)
  expect(changes).not.toContain('retrying')
})
