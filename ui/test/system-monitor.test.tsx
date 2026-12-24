import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { mountView, readViews } from './view-draws.ts'
import { useSettings } from '../src/features/settings/store.ts'
import * as host from '../src/lib/host/index.ts'
import { SystemMonitor, MonitorValues, MonitorCard, fanSpinDuration, usageColor, watchMonitor } from '../src/app/SystemMonitor.tsx'

const gb = 1024 ** 3
const metrics = {
  cpu: { model: 'Apple M5 Pro', arch: 'arm64', cores: 18, active: 12, groups: [{ name: 'Super', count: 6 }, { name: 'Performance', count: 12 }] },
  cpuPercent: 25, memory: { usedBytes: 48 * gb, totalBytes: 64 * gb },
  disk: { usedBytes: 1200 * gb, totalBytes: 2000 * gb }, cpuTemperatureC: 81, fanSpeeds: [2460, 2610],
}

test('usage gradually intensifies, with disk color based on used rather than free space', () => {
  for (const percent of [0, 39, 49.9, 50]) expect(usageColor(percent)).toBe('var(--meter-start)')
  expect(usageColor(50.1)).not.toBe(usageColor(50))
  expect(usageColor(62.5)).toContain('var(--meter-orange) 50%)')
  expect(usageColor(75)).toContain('var(--meter-orange) 100%)')
  expect(usageColor(87.5)).toBe('color-mix(in srgb, var(--meter-orange), var(--meter-end) 50%)')
  expect(usageColor(100)).toContain('var(--meter-end) 100%)')
  expect(usageColor(null)).toBeUndefined()
  for (const percent of [60, 79.9, 80]) expect(usageColor(percent, 'Disk')).toBe('var(--meter-start)')
  expect(usageColor(80.1, 'Disk')).not.toBe(usageColor(80, 'Disk'))
  expect(usageColor(90, 'Disk')).toContain('var(--meter-orange) 100%)')
  expect(usageColor(100, 'Disk')).toContain('var(--meter-end) 100%)')
  for (const percent of [80, 80.1, 95]) {
    const sample = { ...metrics, cpuPercent: 100, memory: { usedBytes: 100, totalBytes: 100 }, disk: { usedBytes: percent, totalBytes: 100 } }
    const color = usageColor(percent, 'Disk')!
    expect(renderToStaticMarkup(<MonitorValues metrics={sample} />)).toContain(`color:${color}`)
    expect(renderToStaticMarkup(<MonitorCard metrics={sample} />)).toContain(`background-color:${color}`)
  }
})

test('all readings share one hover target and one keyboard stop', () => {
  const strip = renderToStaticMarkup(<MonitorValues metrics={metrics} />)
  expect(strip.match(/data-slot="tooltip-trigger"/g)).toHaveLength(1)
  expect(strip.match(/tabindex="0"/gi)).toHaveLength(1)
  for (const value of ['CPU usage: 25%', 'Memory used: 75%', 'Disk free: 800GB', 'CPU temperature: 81°C', 'Fans above idle']) {
    expect(strip).toContain(value)
  }
})

test('one card summarizes load, rounded capacity, heat and fan speeds without repeating the chip', () => {
  const card = renderToStaticMarkup(<MonitorCard metrics={metrics} />)
  const words = card.replace(/<[^>]+>/g, '')
  expect(words.match(/Apple M5 Pro/g)).toHaveLength(1)
  for (const value of ['12 of 18 cores active', '6 Super · 12 Performance', 'Load ≈ 4.5 full cores',
    '64GB', '48GB used', '16GB available', '2,000GB', '1,200GB used', '40% free', 'Running warm', 'Fans at ~2,535 RPM']) {
    expect(words).toContain(value)
  }
  expect(card).toContain('aria-valuenow="75"')
  expect(card).toContain('aria-valuenow="60"')
  expect(card.match(/data-meter-energy=""/g)).toHaveLength(2)
  expect(card.match(/class="context-spark/g)).toHaveLength(6)
  expect(card).toContain('data-monitor-fan=""')
  expect(card).toContain('class="lucide lucide-fan monitor-fan')
})

test('fan spin duration scales smoothly with RPM and zero-usage bars omit the energy edge', () => {
  expect(fanSpinDuration(1200)).toBe('1.60s')
  expect(fanSpinDuration(2713)).toBe('0.88s')
  expect(fanSpinDuration(6000)).toBe('0.45s')
  const empty = { ...metrics, memory: { usedBytes: 0, totalBytes: 64 * gb }, disk: { usedBytes: 0, totalBytes: 1000 * gb }, fanSpeeds: [] }
  const card = renderToStaticMarkup(<MonitorCard metrics={empty} />)
  expect(card).not.toContain('data-meter-energy')
  expect(card).not.toContain('data-monitor-fan')
})

test('temperature stays neutral below 80°C and uses the same warm, hot and very hot colors in both views', () => {
  for (const [temp, label, color] of [
    [72, '', 'var(--meter-start)'], [79, '', 'var(--meter-start)'],
    [80, 'Running warm', 'var(--meter-orange) 10%'], [89, 'Running warm', 'var(--meter-orange) 100%'],
    [90, 'Running hot', 'var(--meter-end) 17%'], [94, 'Running hot', 'var(--meter-end) 83%'],
    [95, 'Very hot', 'var(--meter-end)'], [99, 'Very hot', 'var(--meter-end)'],
  ] as const) {
    const sample = { ...metrics, cpuTemperatureC: temp, fanSpeeds: [] }
    const strip = renderToStaticMarkup(<MonitorValues metrics={sample} />)
    const card = renderToStaticMarkup(<MonitorCard metrics={sample} />)
    expect(strip.split(`CPU temperature: ${temp}°C`)[1]?.split('>')[0]).toContain(color)
    if (label) {
      expect(card).toContain(label)
      expect(card).toContain(color)
    } else expect(card).not.toMatch(/Running warm|Running hot|Very hot/)
  }
})

test('hot, quiet, and missing readings are independent', () => {
  const quiet = { ...metrics, fanSpeeds: [], cpuTemperatureC: 55 }
  expect(renderToStaticMarkup(<MonitorValues metrics={quiet} />)).not.toContain('Fans above idle')
  expect(renderToStaticMarkup(<MonitorCard metrics={quiet} />)).not.toContain('RPM')
  expect(renderToStaticMarkup(<MonitorCard metrics={{ ...quiet, fanSpeeds: [2100] }} />)).toContain('2,100 RPM')
  const partial = renderToStaticMarkup(<MonitorValues metrics={{ ...metrics, disk: null, cpuTemperatureC: null }} />)
  expect(partial).toContain('Disk free: —')
  expect(partial).not.toContain('°C')
  expect(partial).toContain('Fans above idle')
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
