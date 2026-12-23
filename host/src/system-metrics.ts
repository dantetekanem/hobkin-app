import { existsSync } from 'node:fs'
import { arch, cpus, freemem, loadavg, release, totalmem, type, uptime } from 'node:os'
import type { Battery, Pool, SystemMetrics } from '#shared/protocol/system.ts'

// Keep the host runtime local: importing Bun's global declarations also changes the web client's DOM types.
declare const Bun: {
  spawn(cmd: string[], options: {
    stdin: 'ignore'; stdout: 'pipe'; stderr: 'ignore'; timeout: number; killSignal: 'SIGKILL'; maxBuffer: number
  }): { exited: Promise<number>; stdout: ReadableStream<Uint8Array> }
}

/** One slow or missing Mac utility must not wedge the shared reading. Drain stdout while it runs. */
async function output(command: string, args: string[] = []): Promise<string> {
  try {
    const child = Bun.spawn([command, ...args], {
      stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: 2000, killSignal: 'SIGKILL', maxBuffer: 512 * 1024,
    })
    const [code, text] = await Promise.all([child.exited, new Response(child.stdout).text()])
    return code === 0 ? text : ''
  } catch {
    return ''
  }
}

const VM_PAGE_SIZE = /page size of (\d+) bytes/
const VM_ACTIVE = /Pages active:\s+(\d+)/
const VM_WIRED = /Pages wired down:\s+(\d+)/
const VM_COMPRESSED = /Pages occupied by compressor:\s+(\d+)/
const BATT_PERCENT = /(\d+)%;\s*([^;]+)/
const BATT_NOT_CHARGING = /discharging|not charging/i
const SWAP_TOTAL = /total = ([\d.]+)([KMG])/
const SWAP_USED = /used = ([\d.]+)([KMG])/
const SWAP_UNITS: Record<'K' | 'M' | 'G', number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 }

/** Milliseconds a core has spent idle and in total, as `os.cpus()` counts them since boot. */
export interface CpuTimes {
  idle: number
  total: number
}

function cpuSnapshot(list = cpus()) {
  const cores: CpuTimes[] = []
  let idle = 0
  let total = 0
  for (let i = 0; i < list.length; i++) {
    const times = list[i]!.times
    const elapsed = times.user + times.nice + times.sys + times.idle + times.irq
    cores.push({ idle: times.idle, total: elapsed })
    idle += times.idle
    total += elapsed
  }
  return { at: Date.now(), times: { idle, total }, cores }
}

export function sampleCpu(): CpuTimes {
  return cpuSnapshot().times
}

export function activeCores(before: CpuTimes[], after: CpuTimes[]): number | null {
  if (before.length !== after.length || !after.length) return null
  let active = 0
  for (const [index, core] of after.entries()) {
    const start = before[index]!
    const elapsed = core.total - start.total
    const idle = core.idle - start.idle
    if (elapsed <= 0 || idle < 0 || idle > elapsed) return null
    if (elapsed > idle) active++
  }
  return active
}

const levels = [0, 1, 2, 3].map(index => `hw.perflevel${index}`)
export function parseCoreGroups(output: string) {
  const fields = new Map(output.trim().split('\n').map(line => {
    const [key, value] = line.split(': ')
    return [key, value] as const
  }))
  return levels.flatMap(level => {
    const name = fields.get(`${level}.name`)
    const count = Number(fields.get(`${level}.physicalcpu`))
    return name && Number.isSafeInteger(count) && count > 0 ? [{ name, count }] : []
  })
}

// Core types are fixed for the life of the host. Ask for all levels in one call, ignoring absent keys.
let topology: Promise<ReturnType<typeof parseCoreGroups>> | undefined
function coreGroups() {
  return topology ??= output('/usr/sbin/sysctl', [
    '-i', ...levels.flatMap(level => [`${level}.name`, `${level}.physicalcpu`]),
  ]).then(parseCoreGroups)
}

/** Busy share of all cores between two samples, 0 to 100. Null when no time passed between them. */
export function cpuPercent(before: CpuTimes, after: CpuTimes): number | null {
  const total = after.total - before.total
  if (total <= 0) return null
  const busy = 1 - (after.idle - before.idle) / total
  return Math.round(Math.min(1, Math.max(0, busy)) * 1000) / 10
}

/** `df -k` for one path: total and used-by-everything kilobytes, as bytes. Occupied is total less what is free to use. */
export function parseDf(output: string): Pool | null {
  const row = output.trim().split('\n')[1]?.trim().split(/\s+/)
  if (!row || row.length < 4) return null
  const total = Number(row[1])
  const available = Number(row[3])
  if (!Number.isFinite(total) || !Number.isFinite(available) || total <= 0) return null
  return { usedBytes: (total - available) * 1024, totalBytes: total * 1024 }
}

/**
 * macOS `vm_stat`: memory in use the way Activity Monitor counts it (active, wired, compressed), not the total less
 * the free pages, which counts the file cache as used.
 */
export function parseVmStat(output: string): number | null {
  const size = VM_PAGE_SIZE.exec(output)?.[1]
  if (!size) return null
  const active = Number(VM_ACTIVE.exec(output)?.[1] ?? NaN)
  const wired = Number(VM_WIRED.exec(output)?.[1] ?? NaN)
  const compressed = Number(VM_COMPRESSED.exec(output)?.[1] ?? NaN)
  const used = active + wired + compressed
  return Number.isFinite(used) ? used * Number(size) : null
}

/** `pmset -g batt`: " -InternalBattery-0 (id=1)  87%; charging; 1:02 remaining". Null without a battery. */
export function parseBattery(output: string): Battery | null {
  const percent = BATT_PERCENT.exec(output)
  if (!percent) return null
  return { percent: Number(percent[1]), charging: !BATT_NOT_CHARGING.test(percent[2] ?? '') }
}

/** `sysctl vm.swapusage`: "vm.swapusage: total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)". */
export function parseSwap(output: string): Pool | null {
  const totalMatch = SWAP_TOTAL.exec(output)
  if (!totalMatch) return null
  const usedMatch = SWAP_USED.exec(output)
  if (!usedMatch) return null
  const total = Number(totalMatch[1]) * SWAP_UNITS[totalMatch[2] as 'K' | 'M' | 'G']
  const used = Number(usedMatch[1]) * SWAP_UNITS[usedMatch[2] as 'K' | 'M' | 'G']
  return { usedBytes: Math.round(used), totalBytes: Math.round(total) }
}

async function memoryUsed(): Promise<number> {
  if (process.platform === 'darwin') {
    const used = parseVmStat(await output('/usr/bin/vm_stat'))
    if (used !== null) return used
  }
  return totalmem() - freemem()
}

/** The same sensor order as pi-system-monitor. Never substitute a battery, GPU or thermal headroom. */
function cpuTemperature(sensors: unknown): number | null {
  if (!sensors || typeof sensors !== 'object' || Array.isArray(sensors)) return null
  const entries: [string, unknown][] = Object.entries(sensors)
  const byKey = (key: string) => entries.find(([, value]) =>
    value && typeof value === 'object' && 'key' in value && value.key === key)?.[1]
  const byName = (name: string) => entries.find(([label]) => label === name)?.[1]
  for (const sensor of [byKey('TCMb'), byName('CPU Die Average'), byKey('tcal'), byName('PMU tcal')]) {
    if (!sensor || typeof sensor !== 'object' || !('quantity' in sensor)) continue
    const c = sensor.quantity
    if (typeof c === 'number' && c > 0 && c <= 150) return Math.round(c)
  }
  return null
}

/** Compare actual speeds to each fan's minimum, not the target or a single Mac-specific RPM. */
function fanSpeeds(sensors: unknown): number[] {
  if (!sensors || typeof sensors !== 'object') return []
  const speeds = new Map<string, number>()
  for (const sensor of Object.values(sensors) as unknown[]) {
    if (!sensor || typeof sensor !== 'object' || !('key' in sensor) || !('quantity' in sensor)) continue
    const { key, quantity } = sensor
    if (typeof key === 'string' && /^F[0-9A-F](Ac|Mn)$/.test(key) &&
        typeof quantity === 'number' && Number.isFinite(quantity) && quantity >= 0) {
      speeds.set(key, Math.round(quantity))
    }
  }
  const measured: number[] = []
  let elevated = false
  for (const key of [...speeds.keys()].sort()) {
    if (!key.endsWith('Ac')) continue
    const rpm = speeds.get(key)!
    const minimum = speeds.get(key.slice(0, 2) + 'Mn')
    if (minimum === undefined) continue
    measured.push(rpm)
    // Ignore small fluctuations even on fans that never stop spinning.
    if (rpm - minimum >= Math.max(200, minimum * 0.15)) elevated = true
  }
  return elevated ? measured : []
}

type Cooling = Required<Pick<SystemMetrics, 'cpuTemperatureC' | 'fanSpeeds'>>
export function parseCooling(stdout: string): Cooling {
  let data: unknown
  try { data = JSON.parse(stdout) } catch { data = null }
  if (!data || typeof data !== 'object') return { cpuTemperatureC: null, fanSpeeds: [] }
  return {
    cpuTemperatureC: 'Temperature' in data ? cpuTemperature(data.Temperature) : null,
    fanSpeeds: 'Fans' in data ? fanSpeeds(data.Fans) : [],
  }
}

let coolingRead: Promise<Cooling> | undefined

function cooling(): Promise<Cooling> {
  if (coolingRead) return coolingRead
  const command = process.platform === 'darwin' && ['/opt/homebrew/bin/iSMC', '/usr/local/bin/iSMC'].find(existsSync)
  if (!command) return Promise.resolve({ cpuTemperatureC: null, fanSpeeds: [] })
  // iSMC provides both sensor groups in a single snapshot. Discard the unrelated groups here.
  coolingRead = output(command, ['-o', 'json', 'all'])
    .then(parseCooling)
    .finally(() => { coolingRead = undefined })
  return coolingRead
}

/** The previous reading, so the next call compares over the time between them rather than waiting. */
let previous: ReturnType<typeof cpuSnapshot> | null = null
const FRESH_MS = 10_000
const WAIT_MS = 250
let cachedMacVersion: Promise<string> | null = null
const inFlightMetrics = new Map<string, Promise<SystemMetrics>>()

function macProductVersion(): Promise<string> {
  return (cachedMacVersion ??= output('/usr/bin/sw_vers', ['-productVersion']).then(version => version.trim()))
}

async function cpuNow() {
  const now = Date.now()
  let before = previous && now - previous.at < FRESH_MS && now - previous.at >= WAIT_MS ? previous : null
  if (!before) {
    before = cpuSnapshot()
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS))
  }
  const list = cpus()
  const after = cpuSnapshot(list)
  previous = after
  return {
    percent: cpuPercent(before.times, after.times),
    active: activeCores(before.cores, after.cores),
    model: list[0]?.model ?? 'unknown',
    cores: list.length,
  }
}

/** Current CPU, memory and disk use of the machine the host runs on. `path` picks the volume to measure. */
export function systemMetrics(path: string, temperature = false): Promise<SystemMetrics> {
  const metrics = sharedMetrics(path)
  if (!temperature) return metrics
  return Promise.all([metrics, cooling()]).then(([base, sensors]) => ({ ...base, ...sensors }))
}

function sharedMetrics(path: string): Promise<SystemMetrics> {
  const active = inFlightMetrics.get(path)
  if (active) return active
  const work = measureSystemMetrics(path).finally(() => {
    if (inFlightMetrics.get(path) === work) inFlightMetrics.delete(path)
  })
  inFlightMetrics.set(path, work)
  return work
}

async function measureSystemMetrics(path: string): Promise<SystemMetrics> {
  const mac = process.platform === 'darwin'
  const [cpuInfo, used, disk, swap, battery, version, groups] = await Promise.all([
    cpuNow(),
    memoryUsed(),
    output('/bin/df', ['-k', path]).then(parseDf),
    mac ? output('/usr/sbin/sysctl', ['vm.swapusage']).then(parseSwap) : null,
    mac ? output('/usr/bin/pmset', ['-g', 'batt']).then(parseBattery) : null,
    mac ? macProductVersion() : '',
    mac ? coreGroups() : [],
  ])
  const [first, second, third] = loadavg()
  return {
    cpuPercent: cpuInfo.percent,
    cpu: { model: cpuInfo.model, cores: cpuInfo.cores, active: cpuInfo.active, groups, arch: arch() },
    os: version ? `macOS ${version} (${type()} ${release()})` : `${type()} ${release()}`,
    uptimeSeconds: Math.round(uptime()),
    loadAverage: [first ?? 0, second ?? 0, third ?? 0],
    memory: { usedBytes: used, totalBytes: totalmem() },
    swap,
    battery,
    disk,
    host: { node: process.version, pid: process.pid, rssBytes: process.memoryUsage.rss(), uptimeSeconds: Math.round(process.uptime()) },
  }
}
