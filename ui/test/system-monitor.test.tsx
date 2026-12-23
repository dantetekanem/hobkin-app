import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { mountView, readViews } from './view-draws.ts'
import { useSettings } from '../src/features/settings/store.ts'
import * as host from '../src/lib/host/index.ts'
import { SystemMonitor, MonitorValues, monitorDetails, watchMonitor } from '../src/app/SystemMonitor.tsx'

test('hover cards explain busy cores, equivalent load, and both sides of each capacity', () => {
  const gb = 1024 ** 3
  const cards = monitorDetails({
    cpu: { model: 'Apple M5 Pro', arch: 'arm64', cores: 18, active: 12, groups: [{ name: 'Super', count: 6 }, { name: 'Performance', count: 12 }] },
    cpuPercent: 25, memory: { usedBytes: 48 * gb, totalBytes: 64 * gb },
    disk: { usedBytes: 1200 * gb, totalBytes: 2000 * gb }, cpuTemperatureC: 60,
  })
  expect(cards.cpu).toContainEqual(['Processor', 'Apple M5 Pro'])
  expect(cards.cpu).toContainEqual(['Active cores', '12 of 18'])
  expect(cards.cpu).toContainEqual(['Equivalent load', '4.5 full cores'])
  expect(cards.cpu).toContainEqual(['Super cores', '6'])
  expect(cards.cpu).toContainEqual(['Performance cores', '12'])
  expect(cards.memory).toContainEqual(['Used', '48.0 GB · 75%'])
  expect(cards.memory).toContainEqual(['Available', '16.0 GB · 25%'])
  expect(cards.disk).toContainEqual(['Free', '800 GB · 40%'])
  expect(cards.disk).toContainEqual(['Total', '2000 GB'])
  expect(cards.temperature).toContainEqual(['Temperature', '60°C · 140°F'])
})

test('the strip shows busy CPU, used memory, free disk and only a measured CPU temperature', () => {
  const metrics = { cpuPercent: 25.5, memory: { usedBytes: 3, totalBytes: 4 },
    disk: { usedBytes: 80 * 1024 ** 3, totalBytes: 100 * 1024 ** 3 }, cpuTemperatureC: 86 }
  const strip = renderToStaticMarkup(<MonitorValues metrics={metrics} />)
  for (const label of ['CPU usage: 26%', 'Memory used: 75%', 'Disk free: 20.0 GB', 'CPU temperature: 86°C']) {
    expect(strip).toContain(label)
  }
  const partial = renderToStaticMarkup(<MonitorValues metrics={{ ...metrics, disk: null, cpuTemperatureC: null }} />)
  expect(partial).toContain('Disk free: —')
  expect(partial).not.toContain('°C')
})

test('the setting mounts one monitor, hides it when off and reads again on re-enable', async () => {
  const previous = host.hostStore.getState()
  const original = useSettings.getState().systemMonitor
  const api = { ...host }
  const requests: unknown[] = []
  const runCommand = async (name: string, args: unknown) => {
    requests.push([name, args])
    return { cpuPercent: 48, memory: { usedBytes: 1, totalBytes: 2 }, disk: null, cpuTemperatureC: 59 }
  }
  readViews({ 'lib/host/index.ts': { ...api, runCommand } })
  host.hostStore.setState({ link: 'open', model: 'live', snapshotReady: true })
  const toggle = useSettings.getState().setSystemMonitor
  toggle(false)
  const view = await mountView(() => <SystemMonitor />, true)
  const listeners = { addEventListener: window.addEventListener, removeEventListener: window.removeEventListener }
  Object.assign(window, { addEventListener() {}, removeEventListener() {} })
  try {
    expect(requests).toHaveLength(0)
    await view.change(() => toggle(true))
    expect(requests).toEqual([['system.metrics', { temperature: true }]])
    expect(view.container.textContent).toContain('59°C')
    await view.change(() => toggle(false))
    expect(view.container.textContent).toBe('')
    await view.change(() => toggle(true))
    expect(requests).toHaveLength(2)
  } finally {
    await view.unmount()
    Object.assign(window, listeners)
    toggle(original)
    host.hostStore.setState(previous)
    readViews({ 'lib/host/index.ts': api })
  }
})

test('an old host is probed once and a stopped probe cannot start a fallback read', async () => {
  const unsupported = Object.assign(new Error('older host'), { code: 'invalid-arguments' })
  const requests: boolean[] = []
  let tick!: () => Promise<void>
  let show!: () => void
  const first = new Promise<void>(resolve => { show = resolve })
  const cleanup = watchMonitor(async temperature => {
    requests.push(temperature)
    if (temperature) throw unsupported
    return { cpuPercent: 21, memory: { usedBytes: 1, totalBytes: 2 }, disk: null }
  }, show, refresh => {
    tick = refresh
    return () => {}
  })
  await first
  await tick()
  cleanup()
  expect(requests).toEqual([true, false, false])
  const stop = watchMonitor(async temperature => { requests.push(temperature); throw unsupported }, () => {}, () => () => {})
  stop()
  await Promise.resolve()
  expect(requests).toEqual([true, false, false, true])
})

test('one immediate read, no overlap, recovery after failure and no publications or ticks after stop', async () => {
  const sample = { cpuPercent: 21, memory: { usedBytes: 1, totalBytes: 2 }, disk: null }
  let finish!: (result: typeof sample) => void
  const slow = new Promise<typeof sample>(resolve => { finish = resolve })
  const seen: unknown[] = []
  let reads = 0, stops = 0
  let tick!: () => Promise<void>
  const stop = watchMonitor(async () => {
    reads++
    if (reads === 1) throw Error('offline')
    return reads === 2 ? sample : slow
  }, reading => seen.push(reading), refresh => {
    tick = refresh
    return () => { stops++ }
  })
  await tick()
  expect(seen).toEqual([null])
  await tick()
  expect(seen).toEqual([null, sample])
  const pending = tick()
  await tick()
  stop()
  finish(sample)
  await pending
  await tick()
  expect(stops).toBe(1)
  expect(reads).toBe(3)
  expect(seen).toEqual([null, sample])
})
