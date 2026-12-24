import { useEffect, useState, type CSSProperties } from 'react'
import { Cpu, Fan, HardDrive, MemoryStick, Thermometer, ThermometerSun, TriangleAlert, type LucideIcon } from 'lucide-react'
import type { Pool, SystemMetrics } from '#shared/protocol/system.ts'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { useSettings } from '@/features/settings/store.ts'
import { formatBytes } from '@/features/settings/backup.ts'
import { formatPercent } from '@/features/settings/nerd-stats-data.ts'
import { subscribeClock } from '@/lib/clock.ts'
import { runCommand, useHost } from '@/lib/host/index.ts'

type Sample = Pick<SystemMetrics, 'cpuPercent' | 'memory' | 'disk' | 'cpuTemperatureC' | 'fanSpeeds'> & Partial<Pick<SystemMetrics, 'cpu'>>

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

const integer = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const bytes = (value: number) => value >= 1024 ** 3
  ? `${integer.format(value / 1024 ** 3)}GB`
  : formatBytes(value).replace('.0 ', '').replace(' ', '')

function capacity(pool: Pool | null | undefined, kind: 'Memory' | 'Disk') {
  if (!pool || pool.totalBytes <= 0) return null
  const used = Math.min(pool.totalBytes, Math.max(0, pool.usedBytes))
  const percent = 100 * used / pool.totalBytes
  return { total: pool.totalBytes, used, free: pool.totalBytes - used, percent: Math.round(percent), color: usageColor(percent, kind) }
}

// Only the range above the threshold changes color. Its midpoint is orange, never pink.
export function usageColor(percent: number | null, kind: 'CPU' | 'Memory' | 'Disk' = 'CPU') {
  if (percent === null) return undefined
  const start = kind === 'Disk' ? 80 : 50
  if (percent <= start) return 'var(--meter-start)'
  const progress = Math.round((Math.min(100, percent) - start) * 20000 / (100 - start)) / 100
  return progress <= 100
    ? `color-mix(in srgb, var(--meter-start), var(--meter-orange) ${progress}%)`
    : `color-mix(in srgb, var(--meter-orange), var(--meter-end) ${progress - 100}%)`
}

const meterColors = '[--meter-start:var(--foreground)] [--meter-orange:#a34a00] [--meter-end:#c40b19] dark:[--meter-start:white] dark:[--meter-orange:#ff970f] dark:[--meter-end:#ff3020]'

function averageFanRpm(fanSpeeds?: readonly number[] | null): number | null {
  if (!fanSpeeds?.length) return null
  return fanSpeeds.reduce((sum, speed) => sum + speed, 0) / fanSpeeds.length
}

/** Spin duration scales inversely with RPM so higher fan speeds spin visibly faster while hovered. */
export function fanSpinDuration(rpm: number): string {
  const seconds = Math.max(0.45, Math.min(1.6, 2400 / Math.max(rpm, 1)))
  return `${seconds.toFixed(2)}s`
}

function CapacityRow({ label, pool }: { label: 'Memory' | 'Disk'; pool?: Pool | null }) {
  const size = capacity(pool, label)
  if (!size) return null
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <span><b className="text-[13px] font-medium">{label}</b> <span className="text-muted-foreground">· {bytes(size.total)}</span></span>
        <span>{bytes(size.used)} <span className="text-muted-foreground">used</span> · {label === 'Disk'
          ? <>{100 - size.percent}% <span className="text-muted-foreground">free</span></>
          : <>{bytes(size.free)} <span className="text-muted-foreground">available</span></>}</span>
      </div>
      <div role="meter" aria-label={`${label} used`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={size.percent}
        className="relative mt-2 h-2 w-full rounded-full bg-border">
        <div className="absolute inset-0 overflow-hidden rounded-full">
          <div className="h-full rounded-full motion-safe:transition-[width,background-color] motion-safe:duration-200 motion-safe:ease-out"
            style={{ width: `${size.percent}%`, backgroundColor: size.color }} />
        </div>
        <span aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[repeating-linear-gradient(90deg,transparent_0_calc(10%_-_1px),var(--popover)_calc(10%_-_1px)_10%)]" />
        {size.percent > 0 && (
          <span
            aria-hidden="true"
            data-meter-energy=""
            className="pointer-events-none absolute inset-y-px w-0.5 -translate-x-full rounded-full bg-white shadow-[0_0_3px_white,0_0_7px_var(--spark-glow)] [--spark-color:var(--meter-start)] dark:[--spark-color:white]"
            style={{ left: `${size.percent}%`, '--spark-glow': size.color } as CSSProperties}
          >
            <i className="context-spark -rotate-[32deg]" />
            <i className="context-spark rotate-[28deg] [--flight:720ms]" />
            <i className="context-spark -rotate-[124deg] [--flight:890ms]" />
          </span>
        )}
      </div>
    </div>
  )
}

function heat(temp?: number | null) {
  if (temp == null || temp < 80) return null
  if (temp >= 95) return { label: 'Very hot', color: 'var(--meter-end)', icon: TriangleAlert }
  if (temp >= 90) return {
    label: 'Running hot', icon: TriangleAlert,
    color: `color-mix(in srgb, var(--meter-orange), var(--meter-end) ${Math.round((temp - 89) * 100 / 6)}%)`,
  }
  return {
    label: 'Running warm', icon: ThermometerSun,
    color: `color-mix(in srgb, var(--meter-start), var(--meter-orange) ${(temp - 79) * 10}%)`,
  }
}

/** One snapshot for both the strip and its hover card. Hover never starts a sensor read. */
export function MonitorCard({ metrics }: { metrics: Sample | null }) {
  if (!metrics) return <span className="px-4 py-3 text-muted-foreground">No current reading</span>
  const chip = metrics.cpu
  const load = chip && metrics.cpuPercent !== null ? Number((chip.cores * metrics.cpuPercent / 100).toFixed(1)) : null
  const thermal = heat(metrics.cpuTemperatureC)
  const fans = metrics.fanSpeeds ?? []
  const fanRpm = averageFanRpm(fans)
  const rpm = fanRpm !== null ? integer.format(fanRpm) : null
  return (
    <>
      {chip && (
        <div className="px-4 py-3">
          <div className="flex items-baseline justify-between gap-2">
            <b className="font-heading text-[15px] font-semibold tracking-tight">{chip.model}</b>
            <span>{chip.active == null ? `${chip.cores} logical cores` : <>{chip.active} of {chip.cores} <span className="text-muted-foreground">cores active</span></>}</span>
          </div>
          <div className="mt-1 flex flex-wrap justify-between gap-x-2 text-muted-foreground">
            <span>{chip.groups?.map(group => `${group.count} ${group.name}`).join(' · ')}</span>
            {load !== null && <span>Load ≈ {load} full {load === 1 ? 'core' : 'cores'}</span>}
          </div>
        </div>
      )}
      <div className="grid gap-3.5 border-t border-border px-4 py-3.5">
        <CapacityRow label="Memory" pool={metrics.memory} />
        <CapacityRow label="Disk" pool={metrics.disk} />
      </div>
      {(thermal || rpm !== null) && (
        <div className="flex flex-wrap items-center justify-between gap-1 border-t border-border px-4 py-2.5">
          {thermal && <span className="inline-flex items-center gap-1 font-medium motion-safe:transition-colors" style={{ color: thermal.color }}><thermal.icon aria-hidden size={15} />{thermal.label}</span>}
          {rpm !== null && fanRpm !== null && (
            <span className="inline-flex items-center gap-1.5">
              <Fan aria-hidden size={14} data-monitor-fan="" className="monitor-fan shrink-0 text-muted-foreground" style={{ '--fan-spin': fanSpinDuration(fanRpm) } as CSSProperties} />
              <span><span className="text-muted-foreground">{fans.length > 1 ? 'Fans' : 'Fan'} at </span>~{rpm} RPM</span>
            </span>
          )}
        </div>
      )}
    </>
  )
}

function Reading({ icon: Icon, label, value, color, className = '' }: {
  icon: LucideIcon; label: string; value: string; color?: string; className?: string
}) {
  return (
    <span role="img" aria-label={`${label}: ${value}`} className={`inline-flex items-center gap-1 ${className}`}
      style={{ color }}>
      <Icon aria-hidden size={15} />{value}
    </span>
  )
}

export function MonitorValues({ metrics }: { metrics: Sample | null }) {
  const cpu = metrics?.cpuPercent ?? null
  const memory = capacity(metrics?.memory, 'Memory')
  const disk = capacity(metrics?.disk, 'Disk')
  const temp = metrics?.cpuTemperatureC
  const fanRpm = averageFanRpm(metrics?.fanSpeeds)
  return (
    <div data-tauri-drag-region className="select-none-chrome flex shrink-0 justify-end pr-4 pt-4">
      <Tooltip>
        <TooltipTrigger render={<span tabIndex={0} role="group" aria-label="System monitor" />}
          className={`${meterColors} no-drag inline-flex h-5 cursor-default items-center gap-3 rounded-sm px-1 text-[12px] leading-none font-medium whitespace-nowrap text-muted-foreground tabular-nums select-none`}>
          <Reading icon={Cpu} label="CPU usage" value={formatPercent(cpu)} color={usageColor(cpu)} />
          <Reading icon={MemoryStick} label="Memory used" value={formatPercent(memory?.percent ?? null)} color={memory?.color} />
          <Reading icon={HardDrive} label="Disk free" value={disk ? bytes(disk.free) : '—'} color={disk?.color} />
          {temp != null && <Reading icon={Thermometer} label="CPU temperature" value={`${temp}°C`} className="-ml-0.5 motion-safe:transition-colors" color={heat(temp)?.color ?? 'var(--meter-start)'} />}
          {fanRpm !== null && <Fan role="img" aria-label="Fans above idle" size={15} className="monitor-fan-on-hover -ml-0.5" style={{ '--fan-spin': fanSpinDuration(fanRpm) } as CSSProperties} />}
        </TooltipTrigger>
        <TooltipContent side="bottom" align="end" sideOffset={10}
          className={`${meterColors} w-[328px] max-w-[calc(100vw-32px)] cursor-default flex-col items-stretch gap-0 rounded-xl p-0 text-[12px] leading-snug tabular-nums select-none [&>[data-slot=tooltip-arrow]]:left-auto! [&>[data-slot=tooltip-arrow]]:right-[26px]!`}>
          <MonitorCard metrics={metrics} />
        </TooltipContent>
      </Tooltip>
    </div>
  )
}
