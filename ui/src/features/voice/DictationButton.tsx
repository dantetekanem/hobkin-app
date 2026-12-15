import { AudioLines, LoaderCircle, Mic, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useState } from 'react'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { cn } from '@/lib/utils.ts'
import { resolveDictation, stopDictation, toggleDictation, useDictation } from './dictation-window.ts'

export function useDictating(target: string) {
  return useDictation(state => state.target === target && state.phase !== 'idle')
}

function RecordingTime() {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const start = Date.now()
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])
  return <span className="tabular-nums" aria-hidden="true">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>
}

export function DictationStatus({ target }: { target: string }) {
  const state = useDictation()
  if (state.target !== target || (state.phase === 'idle' && !state.note)) return null
  const { phase, note } = state
  return (
    <div className="flex flex-wrap items-center gap-2 px-2 pb-1.5 text-[12px] text-muted-foreground">
      <span role="status">{note ?? (phase === 'starting' ? 'Starting dictation…' : phase === 'recording' ? 'Dictating' : 'Transcribing…')}</span>
      {phase === 'recording' && <RecordingTime />}
      {phase === 'retry' && <>
        <button type="button" className="font-medium text-foreground underline" onClick={() => resolveDictation(target, 'retry')}>Retry</button>
        <button type="button" className="underline" onClick={() => resolveDictation(target, 'discard')}>Discard</button>
      </>}
      {phase === 'idle' && <button type="button" aria-label="Dismiss dictation notice" onClick={() => resolveDictation(target, 'discard')}><X className="size-3.5" /></button>}
    </div>
  )
}

/** A button, never a submit control. Keep the textarea selection when pressed with the mouse. */
export function DictationButton({ target, disabled, className }: { target: string; disabled: boolean; className?: string }) {
  const state = useDictation()
  const ours = state.target === target
  const recording = ours && state.phase === 'recording'
  const pending = ours && (state.phase === 'starting' || state.phase === 'transcribing')
  const label = recording ? 'Stop dictation' : pending ? (state.phase === 'starting' ? 'Cancel dictation' : 'Transcribing…') : 'Dictate with Hex'
  useLayoutEffect(() => () => stopDictation(target), [target])
  return (
    <Tooltip>
      <TooltipTrigger render={
        <button
          type="button"
          aria-label={label}
          aria-pressed={recording}
          aria-keyshortcuts="Control+Meta+V"
          disabled={state.phase === 'idle' ? disabled : !ours || state.phase === 'transcribing' || state.phase === 'retry'}
          onMouseDown={event => event.preventDefault()}
          onClick={event => toggleDictation(target, event.nativeEvent)}
          className={cn('grid size-8 shrink-0 place-items-center rounded-full outline-offset-2 transition-colors active:scale-[0.97] disabled:opacity-50',
            recording ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-surface-2 hover:text-foreground', className)}
        />
      }>
        {pending ? <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden="true" /> : recording
          ? <AudioLines className="size-4" aria-hidden="true" /> : <Mic className="size-4" aria-hidden="true" />}
      </TooltipTrigger>
      <TooltipContent>{label} <Kbd>⌃⌘V</Kbd></TooltipContent>
    </Tooltip>
  )
}
