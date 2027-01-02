import { appVersion, coreVersion } from '@/lib/build-version.ts'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { BackupState } from '#shared/backup/types.ts'
import type { RunTelemetry } from '#shared/protocol/snapshot.ts'
import type { SystemMetrics, UsageFacts } from '#shared/protocol/system.ts'
import type { HostTiers } from '#shared/tiers/tiers.ts'
import { useTheme } from '@/app/theme.ts'
import { observedModel } from 'hobkin/src/cli/readings-settings-contract.mjs'
import { readClock, subscribeClock } from '@/lib/clock.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { useCommittedReading, sameReadingHost, readingHost as sourceOf, type ReadingHost } from './readings-owner.ts'
import { useHost } from '@/lib/host/hooks.ts'
import { useHasHost } from '@/lib/host/index.ts'
import { formatBytes } from './backup.ts'
import {
  backupSummary, countOf, daysSince, routineCount, engineOf, formatCount, formatDate, formatDuration, formatPercent, formatUsd, refreshRate, tokenTotals, tokenTotalsByModel,
} from './nerd-stats-data.ts'
import { useSettings } from './store.ts'
import { graphicsCard, useStyleSheetsAdded } from './window-readings.ts'

/** Frames drawn in the last second, the slowest one, and the refresh rate the gaps between frames suggest. Measured only while this is on screen and visible. */
function useFrames(): { fps: number | null; slowest: number | null; hz: number | null } {
  const [frames, setFrames] = useState<{ fps: number | null; slowest: number | null; hz: number | null }>({ fps: null, slowest: null, hz: null })

  useEffect(() => {
    let count = 0
    let slowest = 0
    let last = performance.now()
    let since = last
    let request = 0
    const gaps: number[] = []
    const loop = (now: number) => {
      request = 0
      if (typeof document !== 'undefined' && document.hidden) return
      const gap = now - last
      slowest = Math.max(slowest, gap)
      gaps.push(gap)
      if (gaps.length > 120) gaps.shift()
      last = now
      count += 1
      if (now - since >= 1000) {
        setFrames({ fps: Math.round((count * 1000) / (now - since)), slowest: Math.round(slowest * 10) / 10, hz: refreshRate(gaps) })
        count = 0
        slowest = 0
        since = now
      }
      request = requestAnimationFrame(loop)
    }
    const start = () => {
      if (request || (typeof document !== 'undefined' && document.hidden)) return
      count = 0
      slowest = 0
      last = performance.now()
      since = last
      request = requestAnimationFrame(loop)
    }
    const stop = () => {
      if (!request) return
      cancelAnimationFrame(request)
      request = 0
    }
    const onVisibility = () => {
      if (document.hidden) stop()
      else start()
    }
    start()
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility)
    return () => {
      stop()
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [])

  return frames
}

function useEverySecond(): number {
  const [now, setNow] = useState(() => readClock(1000))
  useEffect(() => subscribeClock(1000, () => setNow(readClock(1000))), [])
  return now
}

const inMacWindow = '__TAURI_INTERNALS__' in window

const media = (query: string): boolean => matchMedia(query).matches

/** The host answers; a missing answer shows as a dash rather than a guess. */
function useHostReading<T>(read: () => Promise<T>, everyMs: number | null): T | null {
  const hasHost = useHasHost()
  const connected = useHost((state) => state.link === 'open')
  const host = useHost((state) => state.epoch)
  const [value, setValue] = useState<{reading: T; host: ReadingHost} | null>(null)
  useEffect(() => {
    if (!hasHost || !connected) return
    let live = true
    let pending = false
    const source = sourceOf(hostStore.getState())
    const refresh = () => {
      if (!live || pending || hostStore.getState().link !== 'open') return
      pending = true
      void read()
        .then(
          (next) => {
            if (live && sameReadingHost(source, hostStore.getState())) setValue({ reading: next, host: source })
          },
          () => {},
        )
        .finally(() => { pending = false })
    }
    refresh()
    const stop = everyMs ? subscribeClock(everyMs, refresh) : null
    return () => {
      live = false
      stop?.()
    }
    // `read` is a stable module-level call per use.
  }, [hasHost, connected, everyMs, host]) // eslint-disable-line react-hooks/exhaustive-deps
  return value && sameReadingHost(value.host, hostStore.getState()) ? value.reading : null
}

const readMetrics = (): Promise<SystemMetrics> => runCommand('system.metrics')
const readFacts = (): Promise<UsageFacts> => runCommand('usage.facts')
const readBackups = (): Promise<BackupState> => runCommand('backup.list')
const readTiers = (): Promise<HostTiers> => runCommand('tiers.read')

type Row = [label: string, value: string, note?: string]
const DASH = '—'
const when = (at: number | null) => (at === null ? DASH : new Date(at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))
const maybe = <T,>(value: T | null | undefined, show: (value: T) => string): string => (value === null || value === undefined ? DASH : show(value))
const count = (value: number | null) => maybe(value, String)
const hasTokenReading = (runs: RunTelemetry['runs']) => runs.some(({performance:p}) => p && [p.input,p.output,p.cacheRead,p.cacheWrite].some(value => value.value !== null))
function usageEvidence(telemetry: RunTelemetry | undefined) {
  const sources = new Set(telemetry?.runs.map(run => run.source))
  const live = sources.has('receipt') || sources.has('event'), saved = sources.has('saved')
  return live && saved ? 'mixed' as const : live ? 'receipt-or-event' as const : saved ? 'saved' as const : 'unknown' as const
}

export default function NerdStatsBody({ openedAt }: { openedAt: number }) {
  const frames = useFrames()
  const now = useEverySecond()
  const theme = useTheme()
  const typeFace = useSettings((state) => state.typeFace)
  const movement = useSettings((state) => state.movement)
  const snapshot = useHost((state) => state.snapshot)
  const work = useHost((state) => state.work)
  const integrations = useHost((state) => state.integrations)
  const metrics = useHostReading(readMetrics, 2000)
  const facts = useHostReading(readFacts, null)
  const backups = useHostReading(readBackups, 15_000)
  const tiers = useHostReading(readTiers, null)
  const card = useMemo(() => graphicsCard(), [])
  const sheetsAdded = useStyleSheetsAdded()
  const tokens = tokenTotals(snapshot.telemetry)
  const saved = backups ? backupSummary(backups.backups) : null
  const runs = snapshot.runs ?? []
  const modelUsage = tokenTotalsByModel(snapshot.telemetry, runs)
  const connection = (navigator as Navigator & { connection?: { effectiveType?: string; downlink?: number } }).connection
  const heap = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory

  const readingOwner = useRef<HTMLDivElement>(null)
  const readingHost = useHost(state => state)
  useCommittedReading(readingOwner, readingHost, {kind:'stats',value:{
    fps:frames.fps, slowestMs:frames.slowest, refreshHz:frames.hz,
    viewportWidth:innerWidth, viewportHeight:innerHeight, heapBytes:heap?.usedJSHeapSize ?? null,
    hostMemoryBytes:metrics?.host.rssBytes ?? null, homeBytes:facts?.homeBytes ?? null, backupBytes:facts?.backupsBytes ?? null,
    cpuPercent:metrics?.cpuPercent ?? null, systemMemoryBytes:metrics?.memory.usedBytes ?? null, systemMemoryTotalBytes:metrics?.memory.totalBytes ?? null,
    conversations:facts?.conversations ?? null, running:snapshot.runs ? runs.filter(run => run.state === 'running').length : null,
    recentRuns:tokens?.runs ?? null, tokens:hasTokenReading(snapshot.telemetry?.runs ?? []) ? tokens?.total ?? null : null,
    estimatedUsd:tokens?.costUsd ?? null, usageEvidence:usageEvidence(snapshot.telemetry), telemetryStale:snapshot.telemetry?.stale ?? null,
    model:observedModel(snapshot.main?.model), modelUsage:modelUsage.slice(0,100).map(({model,harness,totals})=>({
      model:observedModel(model), harness:harness==='pi'||harness==='claude'||harness==='antigravity'?harness:null,
      tokens:hasTokenReading((snapshot.telemetry?.runs ?? []).filter(run => {
        const metadata = runs.find(item => item.id===run.runId)
        const recordedModel = metadata?.model?.trim() || null
        const recordedHarness = metadata?.onAntigravity ? 'antigravity' : metadata?.onClaudeCode ? 'claude' : metadata?.harness?.trim() || null
        return model===recordedModel && harness===recordedHarness
      })) ? totals.total:null, runs:totals.runs, estimatedUsd:totals.costUsd,
    })),
  }})

  const groups: { title: string; rows: Row[] }[] = [
    {
      title: 'Hobkin',
      rows: [
        ['Memory (Hobkin)', maybe(metrics, (m) => formatBytes(m.host.rssBytes)), 'host process resident memory'],
        ['Disk (Hobkin data)', maybe(facts?.homeBytes, formatBytes), 'size of the Hobkin home'],
        ['Disk (backups)', maybe(facts?.backupsBytes, formatBytes), 'size of the backups folder'],
        ['Host process', maybe(metrics, (m) => `pid ${m.host.pid} · up ${formatDuration(m.host.uptimeSeconds)}`)],
        ['Node', maybe(metrics, (m) => m.host.node)],
        ['First login', formatDate(facts?.firstLoginAt ?? null)],
        ['Days since first login', count(daysSince(facts?.firstLoginAt ?? null, now))],
        ['Conversations started', count(facts?.conversations ?? null), 'all-time, including reset ones'],
        ['Reports', count(countOf(snapshot.reports))],
        ['Routines', count(routineCount(snapshot.schedules))],
        ['Work projects', count(work ? work.projects.length : null)],
        ['Work queue', count(work ? work.queued : null)],
        ['Integrations', count(integrations ? integrations.servers.length : null), 'MCP servers'],
        ['Agents running now', String(runs.filter((run) => run.state === 'running').length)],
        ['Open decisions', count(countOf(snapshot.decisions))],
        ['Model', snapshot.main ? `${snapshot.main.model} · ${snapshot.main.effort}` : DASH],
        ['Tiers', tiers ? Object.entries(tiers.tiers).map(([id, tier]) => `${id} ${tier.model ?? 'default'}`).join(' · ') : DASH],
      ],
    },
    {
      title: 'Tokens and cost (recent runs, up to the last 100)',
      rows: [
        ['Total tokens', maybe(tokens, (t) => formatCount(t.total))],
        ['Input', maybe(tokens, (t) => formatCount(t.input))],
        ['Output', maybe(tokens, (t) => formatCount(t.output))],
        ['Cache read', maybe(tokens, (t) => formatCount(t.cacheRead))],
        ['Cache write', maybe(tokens, (t) => formatCount(t.cacheWrite))],
        ['Estimated cost', maybe(tokens, (t) => formatUsd(t.costUsd)), 'estimate, not an invoice'],
        ['Runs', maybe(tokens, (t) => String(t.runs))],
        ['Responses', maybe(tokens, (t) => formatCount(t.responses))],
      ],
    },
    {
      title: 'Recent usage by recorded model and harness',
      rows: modelUsage.length ? modelUsage.map(({ model, harness, totals }) => [
        `${model ?? 'Unknown model'} · ${harness ?? 'unknown harness'}`,
        `${formatCount(totals.total)} tokens · ${formatUsd(totals.costUsd)} estimated`,
        `${totals.runs} runs · observed parent usage only, not an invoice`,
      ]) : [['Usage', DASH, 'no recent run telemetry']],
    },
    {
      title: 'Backups',
      rows: [
        ['Backups', maybe(saved, (s) => String(s.count))],
        ['Total size', maybe(saved, (s) => formatBytes(s.bytes))],
        ['Last backup', maybe(saved, (s) => when(s.newest))],
        ['Oldest backup', maybe(saved, (s) => when(s.oldest))],
        ['Schedule', maybe(backups, (b) => (b.config.enabled ? `${b.config.cadence}, keeps ${b.config.limit}` : `off, keeps ${b.config.limit}`))],
      ],
    },
    {
      title: 'System',
      rows: [
        ['CPU temperature', DASH, 'unavailable on macOS without extra tooling'],
        ['CPU usage', formatPercent(metrics?.cpuPercent ?? null)],
        ['CPU', maybe(metrics, (m) => `${m.cpu.model} · ${m.cpu.cores} cores · ${m.cpu.arch}`)],
        ['Load average', maybe(metrics, (m) => m.loadAverage.map((n) => n.toFixed(2)).join('  ')), '1, 5 and 15 minutes'],
        ['Memory (system)', maybe(metrics, (m) => `${formatBytes(m.memory.usedBytes)} of ${formatBytes(m.memory.totalBytes)}`)],
        ['Swap', maybe(metrics?.swap, (s) => `${formatBytes(s.usedBytes)} of ${formatBytes(s.totalBytes)}`)],
        ['Disk (volume)', maybe(metrics?.disk, (d) => `${formatBytes(d.totalBytes - d.usedBytes)} free of ${formatBytes(d.totalBytes)}`)],
        ['Battery', metrics ? maybe(metrics.battery, (b) => `${b.percent}%${b.charging ? ' · plugged in' : ''}`) : DASH],
        ['System', maybe(metrics, (m) => m.os)],
        ['System uptime', maybe(metrics, (m) => formatDuration(m.uptimeSeconds))],
      ],
    },
    {
      title: 'This window',
      rows: [
        ['Hobkin', `${appVersion} · core ${coreVersion}`, `${import.meta.env.DEV ? 'development' : 'release'}, ${inMacWindow ? 'Mac window' : 'browser tab'}`],
        ['Frames per second', frames.fps !== null ? String(frames.fps) : DASH, frames.fps !== null ? `slowest frame ${frames.slowest} ms` : undefined],
        ['Refresh rate', maybe(frames.hz, (hz) => `${hz} Hz`), 'estimated'],
        ['Viewport', `${innerWidth} × ${innerHeight}`],
        ['Screen', `${screen.width} × ${screen.height}`, `${devicePixelRatio}x · ${screen.colorDepth}-bit`],
        ['Graphics', card],
        ['Style sheets added', String(sheetsAdded), 'since this opened'],
        ['Engine', engineOf(navigator.userAgent)],
        ['Script heap', maybe(heap, (h) => `${Math.round(h.usedJSHeapSize / 1_048_576)} MB`)],
        ['Open for', formatDuration((now - openedAt) / 1000)],
        ['Look', `${theme} · ${typeFace} · movement ${movement}`],
        ['System appearance', `${media('(prefers-color-scheme: dark)') ? 'dark' : 'light'}${media('(prefers-reduced-motion: reduce)') ? ' · reduced motion' : ''}`],
        ['Network', `${navigator.onLine ? 'online' : 'offline'}`, connection?.effectiveType ? `${connection.effectiveType}${connection.downlink ? ` · ${connection.downlink} Mbit/s` : ''}` : undefined],
        ['Locale', `${navigator.language} · ${Intl.DateTimeFormat().resolvedOptions().timeZone}`],
      ],
    },
  ]

  return (
    <div ref={readingOwner} data-readings-stats="" className="grid min-h-0 flex-1 auto-cols-[minmax(240px,1fr)] grid-flow-col gap-x-6 overflow-auto px-6 pb-6">
      {groups.map((group) => (
        <section key={group.title} className="min-w-0">
          <h3 className="mb-2 text-xs font-medium text-muted-foreground">{group.title}</h3>
          <dl className="text-[13px] leading-5">
            {group.rows.map(([label, value, note]) => (
              <div key={label} className="py-1">
                <dt className="text-xs text-muted-foreground">{label}</dt>
                <dd className="font-mono tabular-nums [overflow-wrap:anywhere]">
                  {value}
                  {note ? <span className="ml-2 font-sans text-xs text-muted-foreground">{note}</span> : null}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  )
}
