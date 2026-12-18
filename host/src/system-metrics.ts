import { execFile } from 'node:child_process'
import { arch, cpus, freemem, loadavg, release, totalmem, type, uptime } from 'node:os'
import { promisify } from 'node:util'
import type { Battery, Pool, SystemMetrics } from '#shared/protocol/system.ts'

const run = promisify(execFile)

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

function summarizeCpu(list = cpus()): CpuTimes {
  let idle = 0
  let total = 0
  for (let i = 0; i < list.length; i++) {
    const times = list[i]!.times
    idle += times.idle
    total += times.user + times.nice + times.sys + times.idle + times.irq
  }
  return { idle, total }
}

export function sampleCpu(): CpuTimes {
  return summarizeCpu()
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
    const used = parseVmStat((await run('vm_stat').catch(() => ({ stdout: '' }))).stdout)
    if (used !== null) return used
  }
  return totalmem() - freemem()
}

/** The previous reading, so the next call compares over the time between them rather than waiting. */
let previous: { at: number; times: CpuTimes } | null = null
const FRESH_MS = 10_000
const WAIT_MS = 250
let cachedMacVersion: Promise<string> | null = null
const inFlightMetrics = new Map<string, Promise<SystemMetrics>>()

function macProductVersion(): Promise<string> {
  return (cachedMacVersion ??= run('sw_vers', ['-productVersion']).then(({ stdout }) => stdout.trim(), () => ''))
}

async function cpuNow(): Promise<{ percent: number | null; model: string; cores: number }> {
  const now = Date.now()
  let before = previous && now - previous.at < FRESH_MS && now - previous.at >= WAIT_MS ? previous : null
  if (!before) {
    before = { at: now, times: summarizeCpu() }
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS))
  }
  const list = cpus()
  const after = { at: Date.now(), times: summarizeCpu(list) }
  previous = after
  return {
    percent: cpuPercent(before.times, after.times),
    model: list[0]?.model ?? 'unknown',
    cores: list.length,
  }
}

/** Current CPU, memory and disk use of the machine the host runs on. `path` picks the volume to measure. */
export function systemMetrics(path: string): Promise<SystemMetrics> {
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
  const out = (command: string, args: string[]) => run(command, args).then(({ stdout }) => stdout, () => '')
  const [cpuInfo, used, disk, swap, battery, version] = await Promise.all([
    cpuNow(),
    memoryUsed(),
    run('df', ['-k', path]).then(({ stdout }) => parseDf(stdout), () => null),
    mac ? out('sysctl', ['vm.swapusage']).then(parseSwap) : null,
    mac ? out('pmset', ['-g', 'batt']).then(parseBattery) : null,
    mac ? macProductVersion() : '',
  ])
  const [first, second, third] = loadavg()
  return {
    cpuPercent: cpuInfo.percent,
    cpu: { model: cpuInfo.model, cores: cpuInfo.cores, arch: arch() },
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
