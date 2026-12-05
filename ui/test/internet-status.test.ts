import { expect, test } from 'bun:test'
import { mock } from 'node:test'
import { watchInternet, type InternetStatus } from '../src/app/internet-status.ts'

const flush = () => new Promise<void>(resolve => setImmediate(resolve))

test('the default backoff waits 2, 4, then 8 seconds and schedules nothing after that', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  let checks = 0
  const monitor = watchInternet(new EventTarget(), () => true, async () => { checks++; return false }, () => {})
  try {
    await flush()
    for (const delay of [2_000, 4_000, 8_000]) {
      const before = checks
      mock.timers.tick(delay - 1)
      expect(checks).toBe(before)
      mock.timers.tick(1)
      await flush()
      expect(checks).toBe(before + 1)
    }
    mock.timers.tick(600_000)
    expect(checks).toBe(4)
  } finally { monitor.stop(); mock.timers.reset() }
})

test('an upstream outage pauses after three retries until the user asks to check again', async () => {
  const changes: InternetStatus[] = []
  let attempts = 0
  let pause!: () => void
  const paused = new Promise<void>(resolve => { pause = resolve })
  const monitor = watchInternet(new EventTarget(), () => true, async () => ++attempts > 4, status => {
    changes.push(status)
    if (status === 'paused') pause()
  }, { delays: [1, 2, 4], budget: 1000 })
  try {
    await paused
    expect(attempts).toBe(4)
    expect(changes).toEqual(['retrying', 'retrying', 'retrying', 'paused'])
    monitor.retry()
    await flush()
    expect(changes.at(-1)).toBe('clear')
  } finally { monitor.stop() }
})

test('the outage deadline stops even a pending check and its late result cannot restart the timer', async () => {
  const events = new EventTarget()
  const changes: InternetStatus[] = []
  let answer!: (up: boolean) => void, pause!: () => void
  const paused = new Promise<void>(resolve => { pause = resolve })
  let online = false
  const monitor = watchInternet(events, () => online, () => new Promise(resolve => { answer = resolve }), status => {
    changes.push(status)
    if (status === 'paused') pause()
  }, { delays: [1, 2, 4], budget: 10 })
  try {
    online = true // Wi-Fi still connected; no online event from the Mac.
    await paused
    answer(true)
    await flush()
    expect(changes).toEqual(['retrying', 'paused'])
  } finally { monitor.stop() }
})

test('an offline event supersedes an old probe, and a local host failure is not an internet outage', async () => {
  const events = new EventTarget()
  const changes: InternetStatus[] = []
  let answer!: (value: boolean) => void
  const pending = new Promise<boolean>(resolve => { answer = resolve })
  let online = true
  let calls = 0
  const monitor = watchInternet(events, () => online, async () => {
    if (++calls === 1) return pending
    throw Error('host restarting')
  }, status => changes.push(status))
  try {
    online = false
    events.dispatchEvent(new Event('offline'))
    answer(true)
    await flush()
    expect(changes).toEqual(['retrying'])
    online = true
    events.dispatchEvent(new Event('online'))
    await flush()
    expect(changes.at(-1)).toBe('clear')
  } finally { monitor.stop() }
  events.dispatchEvent(new Event('online'))
  expect(calls).toBe(2)
})
