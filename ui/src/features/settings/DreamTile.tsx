import { Bot, FileText, History, Moon, RotateCcw, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { DreamSchedule, DreamStatus, DreamTier } from '#shared/protocol/dream.ts'
import { hobkinAgentId } from '#shared/protocol/hobkins.ts'
import { requestCanvasFocus } from '@/app/focus.ts'
import { useView } from '@/app/view-store.ts'
import { Hob } from '@/avatar/Hob.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { useReports } from '@/features/reports/store.ts'
import { subscribeClock } from '@/lib/clock.ts'
import { hostStore, useHasHost, useHost } from '@/lib/host/index.ts'
import { cn } from '@/lib/utils.ts'
import { SAMPLE_DREAM, dreamHeading, parseDreamTime, useDream } from './dream.ts'
import { Choice, Tile } from './SettingsScreen.tsx'

const SCHEDULE_OPTIONS: readonly { value: DreamSchedule; label: string }[] = [
  { value: 'quiet', label: 'Quiet hours' },
  { value: 'daily', label: 'Daily' },
  { value: 'manual', label: 'Manual' },
]

const TIER_OPTIONS: readonly { value: DreamTier; label: string }[] = [
  { value: 'fast', label: 'Fast' },
  { value: 'mid', label: 'Mid' },
  { value: 'high', label: 'High' },
]

const HISTORY_SPANS: readonly { value: string; label: string; days: number | null }[] = [
  { value: '30', label: '30 days', days: 30 },
  { value: '90', label: '90 days', days: 90 },
  { value: 'all', label: 'All history', days: null },
]

function formatLastDream(status: DreamStatus): string {
  if (status.running) {
    if (status.progress) return `${status.progress.label} (${status.progress.done}/${status.progress.total})`
    return 'Consolidating routine experience and memories…'
  }
  if (status.lastError) return `Last dream stopped: ${status.lastError}`
  if (status.lastSummary) return status.lastSummary
  if (status.compiledRoutines > 0) {
    return `${status.compiledRoutines} routine${status.compiledRoutines === 1 ? '' : 's'} carry dreamt experience compiles.`
  }
  return 'Dreaming compiles routine past experience, consolidates memories, and surfaces high-signal routine improvements.'
}

function SettingToggle({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string
  description: string
  checked: boolean
  disabled: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="min-w-0 flex-1">
        <span className={cn('block text-[13px] font-medium', !checked && 'text-muted-foreground')}>{label}</span>
        <span className="block text-[12px] leading-snug text-muted-foreground">{description}</span>
      </span>
      <Switch aria-label={label} checked={checked} disabled={disabled} onCheckedChange={onChange} data-stop="" className="mt-0.5 shrink-0" />
    </div>
  )
}

/**
 * Dreaming settings tile: master toggle, on-the-go Step-3 micro-dreaming after reports, deep dream cadence,
 * model tier, source switches (including opt-in local-only Private Pass), Morning Recalibration threshold,
 * "Start dreams now", historical backfill, and one-click Undo.
 */
export function DreamTile() {
  const hasHost = useHasHost()
  const connected = useHost((state) => state.link === 'open')
  const status = useDream((state) => state.status)
  const notice = useDream((state) => state.notice)
  const problem = useDream((state) => state.problem)
  const busy = useDream((state) => state.busy)
  const [historySpan, setHistorySpan] = useState<'30' | '90' | 'all'>('30')
  const [dailyDraft, setDailyDraft] = useState<string | null>(null)
  const dreamRunActive = useHost((state) => state.snapshot.runs?.some((run) => run.scheduleId === 'dream' && run.state === 'running') ?? false)
  const recalibrationId = hasHost ? (status?.openRecalibrationHobkinId ?? null) : null
  const recalibrationHobkin = useHost((state) =>
    recalibrationId ? (state.snapshot.hobkins?.find((item) => item.id === recalibrationId) ?? null) : null,
  )
  const latestDreamReportId = useReports((state) =>
    hasHost ? (state.inbox.reports.find((report) => report.scheduleId === 'dream')?.id ?? null) : null,
  )

  useEffect(() => {
    if (hasHost && connected) void useDream.getState().load()
  }, [hasHost, connected, dreamRunActive])

  // Poll status while a dream pass or historical backfill is running so progress updates live.
  useEffect(() => {
    if (!hasHost || !connected || (!status?.running && !dreamRunActive)) return
    let live = true
    let pending = false
    const tick = () => {
      if (!live || pending || hostStore.getState().link !== 'open') return
      pending = true
      void useDream.getState().load().finally(() => { pending = false })
    }
    const stop = subscribeClock(1500, tick)
    return () => {
      live = false
      stop()
    }
  }, [hasHost, connected, status?.running, dreamRunActive])

  const shown = hasHost && status ? status : SAMPLE_DREAM
  const disabled = !hasHost || status === null
  const { settings } = shown
  const { change, run, undo } = useDream.getState()

  const openRecalibration = () => {
    if (!recalibrationHobkin) return
    useView.getState().openAgentCanvas(hobkinAgentId(recalibrationHobkin.id))
    requestCanvasFocus()
  }

  const openDreamReport = () => {
    if (!latestDreamReportId) return
    const reports = useReports.getState()
    reports.setRoutine(null)
    reports.setCategory(null)
    reports.open(latestDreamReportId)
    reports.markRead(latestDreamReportId)
    useView.getState().openScreen('reports')
    requestCanvasFocus()
  }

  const saveDaily = () => {
    if (dailyDraft === null) return
    const parsed = parseDreamTime(dailyDraft)
    setDailyDraft(null)
    if (parsed === null) {
      useDream.setState({ problem: 'Daily dream time must be HH:MM on a 24-hour clock.' })
      return
    }
    if (parsed !== settings.dailyAt) void change({ dailyAt: parsed })
  }

  const chosenSpan = HISTORY_SPANS.find((item) => item.value === historySpan) ?? HISTORY_SPANS[0]!
  const statusText = !hasHost
    ? 'Sample values. Hobkin keeps dreaming state locally on this Mac.'
    : problem ?? (status?.running ? formatLastDream(status) : (notice ?? (status ? formatLastDream(status) : 'Reading dreaming settings…')))

  return (
    <Tile name="Dreaming" value={dreamHeading(shown)} className="col-span-6 @max-[820px]:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-tone-1 px-4 py-3">
        <div className="flex items-center gap-3">
          <Hob mood={shown.running ? 'sleepy' : settings.enabled ? 'thinking' : 'idle'} size={52} stage="var(--hb-tone-1)" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[14px] font-medium">
              <Moon className="size-4 text-muted-foreground" aria-hidden="true" />
              <span>Rebuild routine experience and memories</span>
            </div>
            <p className="text-[12px] text-muted-foreground">
              {shown.foundationCompleted
                ? settings.autoApply
                  ? 'Runs locally on this Mac. Safe routine improvements apply automatically with one-click undo.'
                  : 'Runs locally on this Mac. Reverses cleanly with one-click undo.'
                : 'First dream runs deeper on High tier across your full routine history to build solid ground; nightly dreams then run incrementally.'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Switch
            aria-label="Enable dreaming"
            checked={settings.enabled}
            disabled={disabled}
            onCheckedChange={(enabled) => void change({ enabled })}
            data-stop=""
          />
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={disabled || busy || shown.running}
            onClick={() => void run({ mode: shown.foundationCompleted ? 'incremental' : 'foundation' })}
            data-stop=""
          >
            <Sparkles className="mr-1.5 size-3.5" aria-hidden="true" />
            {shown.running ? (shown.mode === 'foundation' ? 'Building foundation…' : 'Dreaming…') : shown.foundationCompleted ? 'Start dreams now' : 'Run foundation dream'}
          </Button>
          {shown.canUndo && !shown.running && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={disabled || busy}
              onClick={() => void undo(shown.lastDreamId ?? undefined)}
              data-stop=""
            >
              <RotateCcw className="mr-1.5 size-3.5" aria-hidden="true" />
              Undo last dream
            </Button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 @max-[720px]:grid-cols-1">
        <div className="flex flex-col gap-3 rounded-2xl bg-surface p-4">
          <h3 className="text-[13px] font-semibold">Cadence &amp; model</h3>
          <SettingToggle
            label="Micro-dream after reports"
            description="Step-3 pass refreshes each routine's warm memory and experience compile as new reports finish."
            checked={settings.onReports}
            disabled={disabled || !settings.enabled}
            onChange={(onReports) => void change({ onReports })}
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] font-medium">Deep dream</span>
            <Choice
              label="Deep dream schedule"
              value={settings.schedule}
              options={SCHEDULE_OPTIONS}
              onChoose={(schedule) => void change({ schedule })}
            />
          </div>
          {settings.schedule === 'daily' && (
            <div className="flex items-center justify-between gap-2 text-[13px]">
              <label htmlFor="dream-daily-time" className="text-muted-foreground">Daily run time</label>
              <Input
                id="dream-daily-time"
                type="time"
                aria-label="Daily dream time"
                data-stop=""
                disabled={disabled}
                className="h-7 w-[6.5rem] px-2 tabular-nums"
                value={dailyDraft ?? settings.dailyAt}
                onChange={(event) => setDailyDraft(event.target.value)}
                onBlur={saveDaily}
                onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
              />
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] font-medium">Consolidation tier</span>
            <Choice
              label="Dream model tier"
              value={settings.tier}
              options={TIER_OPTIONS}
              onChoose={(tier) => void change({ tier })}
            />
          </div>
          <SettingToggle
            label="Auto-apply safe improvements"
            description="Carry out safe, reversible routine edits, standing rules, and local checks automatically instead of filing Action Items. Outward or destructive actions still ask first."
            checked={settings.autoApply}
            disabled={disabled}
            onChange={(autoApply) => void change({ autoApply })}
          />
          <SettingToggle
            label="Morning recalibration agent"
            description={`When ${settings.recalibrationThreshold}+ approval-needed proposals accumulate, stage one calm conversation for morning wake instead of flooding Action Items.`}
            checked={settings.recalibration}
            disabled={disabled}
            onChange={(recalibration) => void change({ recalibration })}
          />
        </div>

        <div className="flex flex-col gap-3 rounded-2xl bg-surface p-4">
          <h3 className="text-[13px] font-semibold">Sources &amp; history</h3>
          <SettingToggle
            label="Routines &amp; reports"
            description="Compile routine experience briefs, warm memories, and spot unused or noisy routines."
            checked={settings.sources.routines}
            disabled={disabled}
            onChange={(routines) => void change({ sources: { routines } })}
          />
          <SettingToggle
            label="Telemetry &amp; decisions"
            description="Learn from presence hours, repeated questions, interruptions, and memory recall patterns."
            checked={settings.sources.telemetry}
            disabled={disabled}
            onChange={(telemetry) => void change({ sources: { telemetry } })}
          />
          <SettingToggle
            label="Projects &amp; work systems"
            description="Cross-reference active projects, work items, and recurring blockers."
            checked={settings.sources.projects}
            disabled={disabled}
            onChange={(projects) => void change({ sources: { projects } })}
          />
          <SettingToggle
            label="Private memories &amp; personal systems (local only)"
            description="Isolated local pass for private memories, finances, and health. Never writes to shared memories or routine files."
            checked={settings.sources.privateMemories}
            disabled={disabled}
            onChange={(privateMemories) => void change({ sources: { privateMemories } })}
          />
          <div className="mt-1 flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3">
            <div className="flex items-center gap-1.5">
              {HISTORY_SPANS.map((span) => (
                <button
                  key={span.value}
                  type="button"
                  data-stop=""
                  disabled={disabled || busy || shown.running}
                  onClick={() => setHistorySpan(span.value as '30' | '90' | 'all')}
                  className={cn(
                    'rounded-full px-2.5 py-1 text-[12px] font-medium transition-colors',
                    historySpan === span.value ? 'bg-surface-2 text-foreground' : 'bg-tone-1 text-muted-foreground hover:text-foreground',
                  )}
                >
                  {span.label}
                </button>
              ))}
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled || busy || shown.running}
              onClick={() => void run({ mode: 'history', days: chosenSpan.days })}
              data-stop=""
            >
              <History className="mr-1.5 size-3.5" aria-hidden="true" />
              Rebuild from history
            </Button>
          </div>
        </div>
      </div>

      {shown.pendingRecalibration && (
        <div className="rounded-xl bg-tone-1 px-3 py-2 text-[12px] text-muted-foreground">
          Morning recalibration ready ({shown.pendingRecalibration.count} proposal{shown.pendingRecalibration.count === 1 ? '' : 's'}): waits outside quiet hours to open calmly.
        </div>
      )}

      {!shown.running && recalibrationHobkin && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-tone-1 px-3 py-2">
          <span className="text-[12px] text-muted-foreground">
            {recalibrationHobkin.title} is open and waiting for your review.
          </span>
          <Button type="button" size="sm" variant="outline" onClick={openRecalibration} data-stop="">
            <Bot className="mr-1.5 size-3.5" aria-hidden="true" />
            Open recalibration
          </Button>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className={cn('min-h-lh flex-1 text-[12px] leading-snug', hasHost && (problem || shown.lastError) ? 'text-destructive' : 'text-muted-foreground')}>
          {statusText}
        </p>
        {!shown.running && latestDreamReportId && (
          <Button type="button" size="sm" variant="ghost" onClick={openDreamReport} data-stop="">
            <FileText className="mr-1.5 size-3.5" aria-hidden="true" />
            See dream report
          </Button>
        )}
      </div>
    </Tile>
  )
}
