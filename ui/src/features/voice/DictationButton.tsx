import { AudioLines, LoaderCircle, Mic, Monitor, MonitorOff, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { hobkinOfAgent } from '#shared/protocol/hobkins.ts'
import { useShownGrid } from '@/app/grid-store.ts'
import { inGrid } from '@/app/grids.ts'
import { canvasGrowth, useView } from '@/app/view-store.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { useHost } from '@/lib/host/hooks.ts'
import { cn } from '@/lib/utils.ts'
import {
  canStopDictation,
  isScreenCaptureArmed,
  resolveDictation,
  sampleDictationScale,
  stopDictation,
  toggleDictation,
  toggleDictationScreenCapture,
  useDictation,
} from './dictation-window.ts'
import { localVoiceAgent } from './store.ts'

export function useDictating(target: string) {
  return useDictation(state => state.target === target && state.phase !== 'idle')
}

function RecordingTime({ start }: { start: number }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const seconds = Math.max(0, Math.floor((now - start) / 1000))
  return <span className="tabular-nums" aria-hidden="true">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
}

function RecordingIcon({ target, recording, className }: { target: string; recording: boolean; className: string }) {
  const icon = useRef<SVGSVGElement>(null)
  useEffect(() => {
    const node = icon.current
    if (!node || !recording) return
    const view = node.ownerDocument.defaultView
    const reduced = view?.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!view || !reduced) return
    let frame: number | undefined
    let scale = 1
    const tick = () => {
      const next = sampleDictationScale(target)
      scale = Math.abs(next - scale) < 0.005 ? next : scale + (next - scale) * 0.36
      node.style.transform = scale === 1 ? '' : `scaleY(${scale.toFixed(3)})`
      frame = view.requestAnimationFrame(tick)
    }
    const reset = () => {
      if (frame !== undefined) view.cancelAnimationFrame(frame)
      frame = undefined
      scale = 1
      node.style.transform = ''
    }
    const preference = () => {
      reset()
      if (!reduced.matches) frame = view.requestAnimationFrame(tick)
    }
    preference()
    reduced.addEventListener('change', preference)
    return () => { reduced.removeEventListener('change', preference); reset() }
  }, [target, recording])
  return <AudioLines ref={icon} className={className} aria-hidden="true" />
}

/** Keep a stop control in the window when navigation covers or unmounts the original mic button. */
export function BackgroundDictation({ mainCovered }: { mainCovered: boolean }) {
  const state = useDictation()
  const { target, phase, startedAt, screenCapture } = state
  const grid = useShownGrid()
  const visible = useView(view => !view.spotlight && (target === 'main'
    ? !mainCovered && !view.veil && canvasGrowth(view) === 0
    : view.screen === 'agent' && !!target && (grid ? inGrid(grid, target) : view.openAgent === target)))
  const id = hobkinOfAgent(target)
  const name = useHost(host => id ? localVoiceAgent(host, id)?.title : 'main chat')
  if (!target || !canStopDictation(state) || visible) return null
  return (
    <div className="no-drag fixed top-14 left-4 z-50 flex max-w-[min(90vw,28rem)] items-center gap-2 rounded-full border bg-card px-3 py-1.5 text-xs">
      <RecordingIcon target={target} recording={phase === 'recording'} className="size-4 shrink-0 text-primary" />
      <span role="status" className="truncate">
        {phase === 'starting' ? 'Starting dictation' : screenCapture ? 'Dictating + screen' : 'Dictating'} in {name || 'another chat'}
      </span>
      {startedAt !== undefined && <RecordingTime start={startedAt} />}
      {phase === 'recording' && (
        <button
          type="button"
          className={cn('inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-medium transition-colors',
            screenCapture ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:text-foreground')}
          aria-pressed={screenCapture}
          aria-keyshortcuts="Shift+Control+Meta+V"
          aria-label={screenCapture ? 'Turn screen capture off' : 'Turn screen capture on'}
          onClick={event => toggleDictationScreenCapture(target, event.nativeEvent)}
        >
          {screenCapture ? <Monitor className="size-3.5" aria-hidden="true" /> : <MonitorOff className="size-3.5" aria-hidden="true" />}
          <span>{screenCapture ? 'Screen on' : 'Screen off'}</span>
        </button>
      )}
      <button type="button" className="font-medium underline" aria-keyshortcuts="Control+Meta+V"
        aria-label={phase === 'starting' ? 'Cancel dictation' : 'Stop dictation'} onClick={() => stopDictation(target)}>
        {phase === 'starting' ? 'Cancel' : 'Stop'}
      </button>
    </div>
  )
}

export function DictationStatus({ target }: { target: string }) {
  const state = useDictation()
  if (state.target !== target || (state.phase === 'idle' && !state.note)) return null
  const { phase, note, screenCapture, screenCaptureNotice } = state
  const statusText = note ?? (phase === 'starting'
    ? 'Starting dictation…'
    : phase === 'recording'
      ? (screenCapture ? 'Dictating with screen capture' : 'Dictating')
      : 'Transcribing…')
  return (
    <div className="flex flex-wrap items-center gap-2 px-2 pb-1.5 text-[12px] text-muted-foreground">
      <span role="status">{statusText}</span>
      {state.startedAt !== undefined && <RecordingTime start={state.startedAt} />}
      {phase === 'recording' && (
        <button
          type="button"
          onMouseDown={event => event.preventDefault()}
          onClick={event => toggleDictationScreenCapture(target, event.nativeEvent)}
          aria-pressed={screenCapture}
          aria-keyshortcuts="Shift+Control+Meta+V"
          className={cn(
            'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors',
            screenCapture
              ? 'border-primary/40 bg-primary/15 text-primary'
              : 'border-border bg-background text-muted-foreground hover:text-foreground',
          )}
        >
          {screenCapture ? <Monitor className="size-3" aria-hidden="true" /> : <MonitorOff className="size-3" aria-hidden="true" />}
          <span>Screen {screenCapture ? 'On' : 'Off'}</span>
        </button>
      )}
      {screenCaptureNotice && phase !== 'idle' && <span className="text-muted-foreground">· {screenCaptureNotice}</span>}
      {phase === 'retry' && <>
        <button type="button" className="font-medium text-foreground underline" onClick={() => resolveDictation(target, 'retry')}>Retry</button>
        <button type="button" className="underline" onClick={() => resolveDictation(target, 'discard')}>Discard</button>
      </>}
      {phase === 'idle' && <button type="button" aria-label="Dismiss dictation notice" onClick={() => resolveDictation(target, 'discard')}><X className="size-3.5" /></button>}
    </div>
  )
}

/** A button, never a submit control. Keep the textarea selection when pressed with the mouse.
 * Hovering shows the dictation shortcut and the screen-capture toggle (default off for Ctrl+Cmd+V; Shift+Ctrl+Cmd+V toggles screen capture). */
export function DictationButton({ target, disabled, className, onAudioNote }: { target: string; disabled: boolean; className?: string; onAudioNote?: () => void }) {
  const state = useDictation()
  const ours = state.target === target
  const recording = ours && state.phase === 'recording'
  const pending = ours && (state.phase === 'starting' || state.phase === 'transcribing')
  const screenActive = isScreenCaptureArmed(state, target)
  const screenBlocked = state.phase === 'idle' ? disabled : !ours || state.phase !== 'recording'
  const label = recording ? 'Stop dictation' : pending ? (state.phase === 'starting' ? 'Cancel dictation' : 'Transcribing…') : 'Dictate with Hex'
  const screenLabel = recording
    ? (screenActive ? 'Turn off screen capture' : 'Turn on screen capture')
    : (screenActive ? 'Screen capture on for next dictation' : 'Screen capture off for dictation')
  return (
    <Tooltip>
      <TooltipTrigger
        closeDelay={120}
        render={
          <button
            type="button"
            aria-label={label}
            aria-pressed={recording}
            aria-keyshortcuts="Control+Meta+V"
            disabled={state.phase === 'idle' ? disabled : !ours || state.phase === 'transcribing' || state.phase === 'retry'}
            onMouseDown={event => event.preventDefault()}
            onClick={event => {
              if (event.altKey && onAudioNote) {
                if (event.nativeEvent.isTrusted && state.phase === 'idle') onAudioNote()
                return
              }
              toggleDictation(target, event.nativeEvent)
            }}
            className={cn(
              'relative grid size-8 shrink-0 place-items-center rounded-full outline-offset-2 transition-colors active:scale-[0.97] disabled:opacity-50',
              recording ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-surface-2 hover:text-foreground',
              className,
            )}
          />
        }
      >
        {pending ? <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" /> : recording
          ? <RecordingIcon target={target} recording className="size-4" /> : <Mic className="size-4" aria-hidden="true" />}
        {screenActive && !recording && !pending ? (
          <span aria-hidden="true" data-dictation-screen-armed className="pointer-events-none absolute top-1.5 right-1.5 size-1.5 rounded-full bg-primary" />
        ) : null}
      </TooltipTrigger>
      <TooltipContent align="end" sideOffset={6} className="flex-col items-stretch gap-1.5 px-2.5 py-2 has-data-[slot=kbd]:pr-2.5">
        <span className="flex items-center justify-between gap-3">
          <span>{label}</span>
          <Kbd>⌃⌘V</Kbd>
        </span>
        <button
          type="button"
          data-dictation-screen-toggle={target}
          aria-label={screenLabel}
          aria-pressed={screenActive}
          aria-keyshortcuts="Shift+Control+Meta+V"
          disabled={screenBlocked}
          onMouseDown={event => event.preventDefault()}
          onClick={event => {
            event.stopPropagation()
            toggleDictationScreenCapture(target, event.nativeEvent)
          }}
          className={cn(
            '-mx-1 flex items-center justify-between gap-3 rounded px-1.5 py-1 text-left transition-colors outline-offset-2 disabled:opacity-50',
            screenActive
              ? 'bg-primary/15 text-primary hover:bg-primary/20'
              : 'text-muted-foreground hover:bg-surface-2 hover:text-foreground',
          )}
        >
          <span className="flex items-center gap-1.5 font-medium">
            {screenActive ? <Monitor className="size-3.5 shrink-0" aria-hidden="true" /> : <MonitorOff className="size-3.5 shrink-0" aria-hidden="true" />}
            <span>{screenActive ? 'Screen on' : 'Screen off'}</span>
          </span>
          <Kbd>⇧⌃⌘V</Kbd>
        </button>
      </TooltipContent>
    </Tooltip>
  )
}
