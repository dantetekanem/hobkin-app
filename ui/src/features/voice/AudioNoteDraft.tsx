import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { LoaderCircle, Mic, MicOff } from 'lucide-react'
import { audioNoteWav } from '#shared/protocol/audio-note.ts'
import { VOICE_INPUT_RATE } from '#shared/protocol/voice.ts'
import { cancelAudioNote, disableMicReady, enableMicReady, recordAnother, registerMicHeader, removeAudioNote, stopAudioNote, turnMicOff, useAudioNoteDraft, useAudioNoteMeter, useMicReady } from './audio-note.ts'
import { playDraft } from './audio-upload.ts'
import type { AudioDraftClip } from './audio-note-state.ts'
import { RecordingButton } from './AudioNotePlayback.tsx'

const control = 'rounded-full px-2 py-1 hover:bg-surface-2 hover:text-foreground'

function useVisibleMicControl(row: RefObject<HTMLElement | null>, target: string, watching: boolean, release: (target: string) => void) {
  useLayoutEffect(() => {
    if (!watching || !row.current) return
    const node = row.current
    const cancelIfHidden = () => {
      if (node.closest('[inert], [hidden], [aria-hidden="true"], [data-under-page], [data-covered]') || !node.getClientRects().length) {
        release(target)
      }
    }
    const attrs = typeof MutationObserver === 'undefined' ? undefined : new MutationObserver(cancelIfHidden)
    for (let ancestor: HTMLElement | null = node; attrs && ancestor; ancestor = ancestor.parentElement) {
      attrs.observe(ancestor, { attributes: true, attributeFilter: ['inert', 'hidden', 'aria-hidden', 'data-under-page', 'data-covered', 'class', 'style'] })
    }
    const size = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(cancelIfHidden)
    size?.observe(node)
    cancelIfHidden()
    return () => { attrs?.disconnect(); size?.disconnect() }
  }, [watching, target, release, row])
}

export function MicReadyButton({ target, compact = false }: { target: string; compact?: boolean }) {
  const phase = useMicReady(state => state.get(target))
  const on = phase === 'warming' || phase === 'ready'
  const button = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => registerMicHeader(target), [target])
  useVisibleMicControl(button, target, on, disableMicReady)
  if (!phase) return null
  const Icon = phase === 'warming' ? LoaderCircle : on ? Mic : MicOff
  return (
    <button ref={button} type="button" aria-label="Mic Ready" aria-pressed={on} aria-busy={phase === 'warming'}
      title={on ? 'Turn off Mic Ready. Audio between recordings is discarded.' : 'Keep the microphone ready between recordings'}
      className={`no-drag inline-flex shrink-0 items-center justify-center gap-1.5 text-xs font-medium hover:bg-surface-2 ${compact ? 'size-8 rounded-full' : 'h-7 rounded-lg px-1.5'} ${on ? 'text-primary' : 'text-muted-foreground'}`}
      onMouseDown={event => event.preventDefault()}
      onClick={event => {
        if (on) turnMicOff(target)
        else if (event.nativeEvent.isTrusted) enableMicReady(target)
      }}>
      <Icon aria-hidden="true" className={phase === 'warming' ? 'size-3.5 motion-safe:animate-spin' : 'size-3.5'} />
      <span className={compact ? 'sr-only' : '@max-[520px]:sr-only'}>{phase === 'warming' ? 'Starting mic…' : on ? 'Mic ready' : 'Mic off'}</span>
    </button>
  )
}

function RecordingMeter({ target }: { target: string }) {
  const reading = useAudioNoteMeter(state => state?.target === target ? state : null)
  const [expired, setExpired] = useState<typeof reading>(null)
  useEffect(() => {
    // A stalled stream must not leave the last loud frame on screen.
    if (!reading?.level) return
    const timer = setTimeout(() => setExpired(reading), 250)
    return () => clearTimeout(timer)
  }, [reading])
  const level = reading && reading !== expired ? reading.level : 0
  const tenths = reading?.tenths ?? 0
  return (
    <div className="flex min-w-40 flex-1 items-center gap-2">
      <div role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={level}
        className="h-2 min-w-16 flex-1 overflow-hidden rounded-full bg-foreground/10">
        <div className="h-full origin-left rounded-full bg-primary motion-safe:transition-transform motion-safe:duration-75"
          style={{ transform: `scaleX(${level / 100})` }} />
      </div>
      <span className="tabular-nums">{Math.floor(tenths / 600)}:{String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.{tenths % 10}</span>
    </div>
  )
}

function AudioNoteReplay({ clip, target, label }: { clip: AudioDraftClip; target: string; label: string }) {
  return (
    <div className="flex items-center gap-1">
      <RecordingButton label={label} clipKey={clip.id}
        native={current => playDraft(clip.pcm, current)}
        load={async () => audioNoteWav(new Uint8Array(await clip.pcm.arrayBuffer()), VOICE_INPUT_RATE).buffer} />
      <button type="button" className={control} aria-label={`Remove ${label}`} onClick={() => removeAudioNote(target, clip.id)}>Remove</button>
    </div>
  )
}

export function AudioNoteDraft({ target }: { target: string }) {
  const draft = useAudioNoteDraft(target)
  const recording = draft.phase === 'starting' || draft.phase === 'recording'
  const row = useRef<HTMLDivElement>(null)
  useVisibleMicControl(row, target, recording, cancelAudioNote)
  useLayoutEffect(() => () => cancelAudioNote(target), [target])

  if (draft.phase === 'idle') return null
  return (
    <div ref={row} data-part="audio-note-draft" className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1 text-[13px] text-muted-foreground">
      <span role="status" aria-atomic="true" className="font-heading font-medium text-foreground">
        {draft.phase === 'starting' ? (draft.countdown ? (
          <span className="inline-flex items-center gap-2">Get ready
            <span className="grid size-6 place-items-center rounded-full bg-primary/15 text-base font-semibold text-primary tabular-nums">{draft.countdown}</span>
          </span>
        ) : 'Waiting for mic…') :
          draft.phase === 'recording' ? <span className="inline-flex items-center gap-1.5"><span aria-hidden="true" className="size-2 rounded-full bg-bad-fg" />{draft.speak ? <strong className="text-base text-ok-fg">Speak</strong> : 'Recording audio note'}</span> :
          draft.phase === 'sending' ? 'Sending…' :
          draft.phase === 'error' ? draft.message : draft.message ?? (draft.clips.length === 1 ? 'Audio note' : `${draft.clips.length} audio notes`)}
      </span>
      {draft.phase === 'recording' && <RecordingMeter target={target} />}
      {recording ? <>
        {draft.phase === 'recording' && <button type="button" className={control} aria-label="Stop audio note recording" onClick={() => stopAudioNote(target)}>Stop</button>}
        <button type="button" className={control} aria-label="Cancel audio note recording" onClick={() => cancelAudioNote(target)}>Cancel</button>
      </> : null}
      {draft.phase === 'ready' ? <>
        {draft.clips.map((clip, i) => <AudioNoteReplay key={clip.id} target={target} clip={clip}
          label={draft.clips.length === 1 ? 'audio note' : `audio note ${i + 1}`} />)}
        <button type="button" className={control} onClick={() => recordAnother(target)}>Record another</button>
      </> : null}
      {recording || draft.phase === 'ready' ? <span className="basis-full">Audio stays on this Mac. Chat receives a local file reference and signal measurements.</span> : null}
    </div>
  )
}
