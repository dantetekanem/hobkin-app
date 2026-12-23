import { useEffect, useState } from 'react'
import { Cpu, HardDrive, MemoryStick, Thermometer, type LucideIcon } from 'lucide-react'
import type { Pool, SystemMetrics } from '#shared/protocol/system.ts'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { useSettings } from '@/features/settings/store.ts'
import { formatBytes } from '@/features/settings/backup.ts'
import { formatPercent } from '@/features/settings/nerd-stats-data.ts'
import { subscribeClock } from '@/lib/clock.ts'
import { runCommand, useHost } from '@/lib/host/index.ts'

type Sample = Pick<SystemMetrics, 'cpuPercent' | 'memory' | 'disk' | 'cpuTemperatureC'> & Partial<Pick<SystemMetrics, 'cpu'>>

/** Match Herdr's cadence. The window clock suspends out of sight and ticks immediately on return. */
export function watchMonitor(
  read: (temperature: boolean) => Promise<Sample>,
  show: (sample: Sample | null) => void,
  subscribe: (tick: () => Promise<void>) => () => void = tick => subscribeClock(30_000, tick),
) {
  let stopped = false
  let pending = false
  let temperature = true
  const refresh = async () => {
    if (stopped || pending) return
    pending = true
    let sample: Sample | null = null
    try {
      sample = await read(temperature)
    } catch (error) {
      // The window may have updated before the host. Probe once per connection, not on every tick.
      if (!stopped && temperature && error instanceof Error && 'code' in error && error.code === 'invalid-arguments') {
        temperature = false
        sample = await read(false).catch(() => null)
      }
    }
    pending = false
    if (!stopped) show(sample)
  }
  const unsubscribe = subscribe(refresh)
  void refresh()
  return () => {
    stopped = true
    unsubscribe()
  }
}

export function SystemMonitor() {
  const enabled = useSettings(state => state.systemMonitor)
  const epoch = useHost(state => state.link === 'open' && state.snapshotReady && state.model === 'live' ? state.epoch : null)
  return enabled && epoch !== null ? <LiveMonitor key={epoch} /> : null
}

function LiveMonitor() {
  const [metrics, setMetrics] = useState<Sample | null>(null)
  useEffect(() => watchMonitor(
    temperature => runCommand('system.metrics', temperature ? { temperature } : {}),
    setMetrics,
  ), [])
  return <MonitorValues metrics={metrics} />
}

type Row = [label: string, value: string]
const available = (pool: Pool) => Math.max(0, pool.totalBytes - pool.usedBytes)
// Keep large drives in GB on hover, even when the compact strip has switched to TB.
const detailBytes = (bytes: number) => bytes >= 1024 ** 4 ? `${Math.round(bytes / 1024 ** 3)} GB` : formatBytes(bytes)
function capacity(pool: Pool | null, label: string): Row[] {
  if (!pool || pool.totalBytes <= 0) return []
  const free = available(pool)
  const used = Math.round(100 * (pool.totalBytes - free) / pool.totalBytes)
  return [
    ['Used', `${detailBytes(pool.usedBytes)} · ${used}%`],
    [label, `${detailBytes(free)} · ${100 - used}%`],
    ['Total', detailBytes(pool.totalBytes)],
  ]
}

/** Hovering never sends a command: the strip and all four cards describe the same sample. */
export function monitorDetails(sample: Sample | null) {
  const chip = sample?.cpu
  const cpu: Row[] = []
  if (chip) {
    cpu.push(['Processor', chip.model])
    if (chip.active != null) cpu.push(['Active cores', `${chip.active} of ${chip.cores}`])
    else cpu.push(['Logical cores', String(chip.cores)])
    if (sample.cpuPercent !== null) {
      const load = (chip.cores * sample.cpuPercent / 100).toFixed(1)
      cpu.push(['Equivalent load', `${load} full ${load === '1.0' ? 'core' : 'cores'}`])
    }
    for (const group of chip.groups ?? []) cpu.push([`${group.name} cores`, String(group.count)])
  }
  const temp = sample?.cpuTemperatureC
  const temperature: Row[] = []
  if (chip) temperature.push(['Processor', chip.model])
  if (temp != null) temperature.push(['Temperature', `${temp}°C · ${Math.round(temp * 1.8 + 32)}°F`])
  return { cpu, memory: capacity(sample?.memory ?? null, 'Available'), disk: capacity(sample?.disk ?? null, 'Free'), temperature }
}

type Tone = 'normal' | 'warn' | 'bad'
function pressure(value: number | null, warn: number, bad: number): Tone {
  if (value === null) return 'normal'
  return value > bad ? 'bad' : value > warn ? 'warn' : 'normal'
}

function Reading({ icon: Icon, label, value, tone, rows }: {
  icon: LucideIcon; label: string; value: string; tone: Tone; rows: Row[]
}) {
  const color = tone === 'bad' ? 'text-bad-fg' : tone === 'warn' ? 'text-warn-fg' : 'text-muted-foreground'
  return (
    <Tooltip>
      <TooltipTrigger aria-label={`${label}: ${value}`} render={<span tabIndex={0} />}
        className={`no-drag inline-flex h-5 items-center gap-1 rounded-sm px-1 hover:bg-surface-2 focus-visible:bg-surface-2 ${color}`}>
        <Icon aria-hidden className="size-3.5" />
        {value}
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end" className="w-64 flex-col items-stretch gap-0 p-0">
        <div className="flex items-center justify-between px-3 py-2 font-heading text-[13px] font-medium">
          <span>{label}</span><span className="tabular-nums">{value}</span>
        </div>
        {rows.length > 0 && (
          <dl className="space-y-1.5 border-t border-border px-3 py-2">
            {rows.map(([name, detail]) => (
              <div key={name} className="flex items-baseline justify-between gap-3">
                <dt className="text-muted-foreground">{name}</dt>
                <dd className="text-right tabular-nums">{detail}</dd>
              </div>
            ))}
          </dl>
        )}
      </TooltipContent>
    </Tooltip>
  )
}

export function MonitorValues({ metrics }: { metrics: Sample | null }) {
  const cpu = metrics?.cpuPercent == null ? null : Math.round(metrics.cpuPercent)
  const memory = metrics?.memory
  const used = memory && memory.totalBytes > 0 ? Math.round(memory.usedBytes * 100 / memory.totalBytes) : null
  const free = metrics?.disk ? available(metrics.disk) : null
  const lowDisk = free !== null && free < 50 * 1024 ** 3
  const temp = metrics?.cpuTemperatureC
  const details = monitorDetails(metrics)
  return (
    <div data-tauri-drag-region role="group" aria-label="System monitor"
      className="select-none-chrome flex h-6 shrink-0 items-center justify-end gap-1 pr-4 pt-1 text-[12px] leading-none font-medium whitespace-nowrap tabular-nums">
      <Reading icon={Cpu} label="CPU usage" value={formatPercent(cpu)} tone={pressure(cpu, 50, 80)} rows={details.cpu} />
      <Reading icon={MemoryStick} label="Memory used" value={formatPercent(used)} tone={pressure(used, 70, 85)} rows={details.memory} />
      <Reading icon={HardDrive} label="Disk free" value={free === null ? '—' : formatBytes(free)}
        tone={!lowDisk ? 'normal' : free < 20 * 1024 ** 3 ? 'bad' : 'warn'} rows={details.disk} />
      {temp != null && <Reading icon={Thermometer} label="CPU temperature" value={`${temp}°C`} tone={pressure(temp, 70, 85)} rows={details.temperature} />}
    </div>
  )
}
