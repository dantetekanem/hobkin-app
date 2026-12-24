import { ArrowLeft, MessagesSquare } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useView } from '@/app/view-store.ts'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { CodeText } from '@/features/agent-activity/CodeText.tsx'
import { CodemodeCall } from '@/features/agent-activity/CodemodeCall.tsx'
import type { SavedCodemode } from '@/features/agent-activity/codemode.ts'
import { MessageText } from '@/features/chat/markdown.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { useHost } from '@/lib/host/hooks.ts'
import { stampOf } from '@/features/agent-activity/stamp.ts'
import { cn } from '@/lib/utils.ts'
import { formatRunCost, formatRunDuration, parseHowItRan, type HowItRanStep } from './how-it-ran.ts'
import { commitSavedRun } from './report-drive-binding.ts'
import { savedDrive } from './saved-drive.ts'
import type { RunFacts } from './run-facts.ts'
import { toneOf, type Report } from './report.ts'
import { publishedReport } from './store.ts'
import { entryTime, loadSavedRun, savedRunAccepted, savedRunScope, type SavedRunState } from './saved-run.ts'
import { clockSeconds, clockTime, dayLabel, timeOf } from './time.ts'
import { kindIconOf } from './Tone.tsx'

const object = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
const json = (value: unknown) => JSON.stringify(value, null, 2) ?? ''

function stepClock(at: number | null): string {
  if (at === null) return ''
  const date = new Date(at)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

/**
 * How it ran: full-width top-to-bottom step log replacing the raw JSON dump. Uses a solid background so the
 * underlying report never bleeds through even when window translucency is enabled.
 */
export function SavedRun({ report, facts, onBack, onReply }: { report: Report; facts?: RunFacts | null; onBack: () => void; onReply?: () => void }) {
  const root = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<SavedRunState>({ phase: 'loading' })
  const [expanded, setExpanded] = useState<string | null>(null)
  const [origin] = useState(() => hostStore.getState())
  const [initialReport] = useState(() => report)
  const home = useHost(state => state.home)
  const epoch = useHost(state => state.epoch)
  const link = useHost(state => state.link)
  const owner = useHost(state => state.owner)
  const screen = useView(state => state.screen)
  const valid = home === origin.home && owner === origin.owner && epoch === origin.epoch && link === 'open' && screen === 'reports'
  const exact = valid && report === initialReport
  const ready = exact && savedRunAccepted(state, report.id)

  useLayoutEffect(() => {
    if (root.current && exact && publishedReport(report.id) === report) {
      return commitSavedRun(
        root.current,
        report,
        ready,
        ready && state.phase === 'ready' ? savedDrive(root.current, state.session, () => runCommand('agent.session', { report: report.id })) : undefined,
      )
    }
  }, [report, exact, ready, state])

  useEffect(() => {
    root.current?.focus({ preventScroll: true })
    return loadSavedRun(report.id, id => runCommand('agent.session', { report: id }), setState, savedRunScope(report.id, origin, initialReport))
  }, [initialReport, origin, report.id])

  const parsed = useMemo(() => (state.phase === 'ready' ? parseHowItRan(state.session) : null), [state])
  const tone = toneOf(report)
  const KindIcon = kindIconOf(report)
  const at = timeOf(report.at)
  const durationSec = facts?.seconds ?? parsed?.durationSec ?? null
  const usd = facts?.usd ?? parsed?.usd ?? null
  const metaParts = [
    at === null ? null : `${dayLabel(at, Date.now())} ${clockTime(at)}`,
    durationSec !== null ? formatRunDuration(durationSec) : null,
    usd !== null ? formatRunCost(usd) : null,
    parsed?.model ?? null,
    parsed ? `${parsed.steps.length} ${parsed.steps.length === 1 ? 'step' : 'steps'}` : null,
  ].filter((part): part is string => Boolean(part))

  return (
    <div
      ref={root}
      data-saved-run
      tabIndex={-1}
      role="region"
      aria-label="How it ran"
      className="absolute inset-0 z-10 flex flex-col overflow-hidden rounded-[28px] bg-[var(--hb-bg)] outline-none"
      onKeyDownCapture={event => {
        if (event.metaKey || event.ctrlKey || event.altKey || event.key === 'Tab') return
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onBack()
          return
        }
        if ((event.key === 'r' || event.key === 'm') && onReply) {
          event.preventDefault()
          event.stopPropagation()
          onReply()
          return
        }
        if (['PageDown', 'PageUp', 'Home', 'End'].includes(event.key)) {
          const page = root.current?.querySelector<HTMLElement>('[data-saved-scroll]')
          if (page) page.scrollTop = event.key === 'Home' ? 0 : event.key === 'End' ? page.scrollHeight : page.scrollTop + page.clientHeight * (event.key === 'PageDown' ? 0.85 : -0.85)
          event.preventDefault()
          event.stopPropagation()
          return
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          const controls = [...(root.current?.querySelectorAll<HTMLElement>('button:not(:disabled), summary, a') ?? [])].filter(control => control.getClientRects().length > 0)
          const index = controls.indexOf(document.activeElement as HTMLElement)
          const next = controls[event.key === 'ArrowDown' ? Math.min(controls.length - 1, index + 1) : Math.max(0, index - 1)]
          next?.focus({ preventScroll: true })
          next?.scrollIntoView({ block: 'nearest' })
          event.preventDefault()
          event.stopPropagation()
        }
      }}
    >
      <div className="flex items-center justify-between gap-4 px-[47px] pt-[35px] pb-3 @max-[800px]:px-6">
        <Button variant="ghost" size="sm" data-report-drive-saved-back onClick={onBack} className="-ml-3 rounded-full text-[13px] font-medium">
          <ArrowLeft className="size-[15px]" aria-hidden="true" />
          Back to the report
          <Kbd>esc</Kbd>
        </Button>
        {onReply ? (
          <Button size="sm" onClick={onReply} data-chat-context-kind="report" data-chat-context-id={report.id} title="Discuss with hobkin (r)" className="rounded-full">
            <MessagesSquare className="size-[15px]" aria-hidden="true" />
            Discuss
            <Kbd className="bg-primary-foreground/12 text-primary-foreground">r</Kbd>
          </Button>
        ) : null}
      </div>

      <div data-saved-scroll className="scroll-quiet min-h-0 flex-1 overflow-y-auto overscroll-contain px-[47px] pb-[30px] @max-[800px]:px-6">
        <h1 className="mt-4 font-heading text-[29px] leading-[1.2] font-semibold tracking-[-0.022em]">How it ran</h1>
        <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13.5px] text-muted-foreground">
          {tone === 'critical' || tone === 'blocked' ? (
            <span aria-hidden="true" className={cn('mr-0.5 size-[9px] shrink-0 rounded-full', tone === 'critical' ? 'bg-bad' : 'bg-warn')} />
          ) : (
            <KindIcon className="size-3.5 shrink-0" aria-hidden="true" />
          )}
          <span className="font-semibold text-foreground">{report.title}</span>
          {metaParts.map((part, idx) => (
            <span key={idx} className="inline-flex items-center gap-2">
              <span aria-hidden="true" className="size-[3px] shrink-0 rounded-full bg-border-strong" />
              <span className="tabular-nums">{part}</span>
            </span>
          ))}
          {state.phase === 'ready' ? <span className="sr-only"> · Run {state.session.run}</span> : null}
        </p>

        <div className="mt-[22px]">
          {!valid ? (
            <p role="alert" className="text-[15px] text-muted-foreground">The connection or home changed. Return to the report and open How it ran again.</p>
          ) : state.phase === 'loading' ? (
            <p role="status" className="text-[15px] text-muted-foreground">Loading run steps…</p>
          ) : state.phase === 'error' ? (
            <p role="alert" className="text-[15px] text-muted-foreground">{state.message}</p>
          ) : (
            <>
              {state.session.skipped > 0 ? (
                <p role="status" className="mb-3 text-[13.5px] text-muted-foreground">The final incomplete record could not be read.</p>
              ) : null}
              {parsed && parsed.steps.length > 0 ? (
                <ol className="flex flex-col">
                  {parsed.steps.map((step) => (
                    <StepLine
                      key={step.key}
                      step={step}
                      open={expanded === step.key}
                      onToggle={() => setExpanded((current) => (current === step.key ? null : step.key))}
                    />
                  ))}
                </ol>
              ) : (
                <p className="text-[15px] text-muted-foreground">No tool steps were recorded for this run.</p>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function StepLine({ step, open, onToggle }: { step: HowItRanStep; open: boolean; onToggle: () => void }) {
  const hasDetail = Boolean(step.detail || step.output)
  const failedTint = step.failed ? { color: 'color-mix(in oklab, var(--hb-bad) 20%, var(--hb-text))' } : undefined
  return (
    <li data-saved-step={step.entryIndex} tabIndex={-1} className="min-w-0 outline-none">
      <button
        type="button"
        disabled={!hasDetail}
        aria-expanded={hasDetail ? open : undefined}
        onClick={hasDetail ? onToggle : undefined}
        className="grid w-full grid-cols-[72px_68px_minmax(0,1fr)_auto] items-baseline gap-3.5 py-[7px] text-left text-[15px] transition-opacity hover:opacity-85 disabled:cursor-default disabled:hover:opacity-100"
      >
        <time className="text-[13px] text-muted-foreground tabular-nums" title={step.timestamp ? clockSeconds(step.timestamp) : undefined}>
          {stepClock(step.timestamp)}
        </time>
        <span className="truncate font-semibold text-foreground" style={failedTint}>
          {step.verb}
        </span>
        {step.mono ? (
          <code className="min-w-0 truncate font-mono text-[13.5px] text-foreground/85" style={failedTint}>
            {step.text}
          </code>
        ) : (
          <span className="min-w-0 truncate text-foreground">
            {step.text}
          </span>
        )}
        {step.failed ? <span className="text-[13px] font-semibold text-bad">Failed</span> : <span />}
      </button>
      {open && hasDetail ? (
        <div className="mb-3 ml-[86px] flex flex-col gap-2 pl-[68px] text-[13.5px]">
          {step.detail ? (
            <pre data-saved-field="tool-parameters" tabIndex={-1} className="overflow-x-auto whitespace-pre-wrap break-words font-mono text-[13px] leading-[1.6] text-foreground/85">
              {step.detail}
            </pre>
          ) : null}
          {step.output ? (
            <pre data-saved-field="tool-output" tabIndex={-1} className="max-h-72 overflow-auto whitespace-pre-wrap break-words font-mono text-[12.5px] leading-[1.55] text-muted-foreground">
              {step.output}
            </pre>
          ) : null}
        </div>
      ) : null}
    </li>
  )
}

export function SavedEntryStep({ entry, codemode, index }: { entry: Record<string, unknown>; codemode: Map<object, SavedCodemode>; index: number }) {
  return <li data-saved-step={index + 1} tabIndex={-1} className="min-w-0 [content-visibility:auto] [contain-intrinsic-size:auto_120px]"><StoredEntry entry={entry} codemode={codemode} /></li>
}

function StoredEntry({ entry, codemode }: { entry: Record<string, unknown>; codemode: Map<object, SavedCodemode> }) {
  const message = object(entry.message)
  const role = String(message?.role ?? entry.type)
  const content = message?.content ?? entry.content
  const parts = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
  const stamp = stampOf(entryTime(entry), Date.now())
  return <article className="flex min-w-0 flex-col gap-2">
    <h3 className="eyebrow break-all">{role}{message?.toolCallId ? ` · ${String(message.toolName ?? 'tool')} · ${String(message.toolCallId)}` : ''}{stamp ? <time dateTime={stamp.iso} title={stamp.full}> · {stamp.date ? `${stamp.date} ` : ''}{stamp.time}</time> : null}</h3>
    {message && codemode.has(message) ? <CodemodeCall {...codemode.get(message)!} ended saved /> : null}
    {parts.map((value, index) => {
      const part = object(value)
      if (part?.type === 'text' && typeof part.text === 'string') return role === 'toolResult'
        ? <div key={index} data-saved-field="tool-output" tabIndex={-1}><CodeText text={part.text} language={null} label="Tool output" saved="tool-output" /></div>
        : <MessageText key={index} text={part.text} role={role === 'user' ? 'user' : 'assistant'} />
      if (part?.type === 'thinking' && typeof part.thinking === 'string') return <details key={index}><summary data-saved-fold="thinking" className="cursor-pointer text-sm text-muted-foreground">Stored thinking</summary><CodeText text={part.thinking} language={null} label="Stored thinking" saved="thinking" /></details>
      if (part && codemode.has(part)) return <CodemodeCall key={index} {...codemode.get(part)!} ended saved />
      if (part?.type === 'toolCall') return <div key={index} data-saved-field="tool-parameters" tabIndex={-1}><p className="mb-1 break-all text-sm">{String(part.name)} · {String(part.id)}</p><CodeText text={json(part.arguments)} language="json" label="Tool parameters" saved="tool-parameters" /></div>
      return <div key={index} data-saved-field="stored-content" tabIndex={-1}><CodeText text={json(value)} language="json" label="Stored content block" saved="stored-content" /></div>
    })}
    <details><summary data-saved-fold="fields" className="cursor-pointer text-xs text-muted-foreground">All stored fields</summary><CodeText text={json(entry)} language="json" label="All stored entry fields" saved="fields" /></details>
  </article>
}
