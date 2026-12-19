import { useLayoutEffect, useRef, useState } from 'react'
import { AUDIO_NOTE_MAX_SECONDS, audioNoteWav } from '#shared/protocol/audio-note.ts'
import { VOICE_INPUT_RATE } from '#shared/protocol/voice.ts'
import { cancelAudioNote, removeAudioNote, stopAudioNote, useAudioNoteDraft } from './audio-note.ts'

const control = 'rounded-full px-2 py-1 hover:bg-surface-2 hover:text-foreground'

function AudioNoteReplay({ pcm }: { pcm: string }) {
  const [url, setUrl] = useState<string>()
  useLayoutEffect(() => {
    const bytes = Uint8Array.from(atob(pcm), char => char.charCodeAt(0))
    const next = URL.createObjectURL(new Blob([audioNoteWav(bytes, VOICE_INPUT_RATE)], { type: 'audio/wav' }))
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [pcm])
  return <audio className="h-8 min-w-0 max-w-full" controls preload="metadata" src={url} aria-label="Play audio note" />
}

export function AudioNoteDraft({ target }: { target: string }) {
  const draft = useAudioNoteDraft(target)
  const recording = draft.phase === 'starting' || draft.phase === 'recording'
  const row = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!recording || !row.current) return
    const node = row.current
    const cancelIfHidden = () => {
      if (node.closest('[inert], [hidden], [aria-hidden="true"], [data-under-page], [data-covered]') || !node.getClientRects().length) {
        cancelAudioNote(target)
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
  }, [recording, target])
  useLayoutEffect(() => () => cancelAudioNote(target), [target])

  if (draft.phase === 'idle') return null
  return (
    <div ref={row} data-part="audio-note-draft" className="flex flex-wrap items-center gap-x-2 gap-y-1 px-2 py-1 text-[13px] text-muted-foreground">
      <span role="status" className="font-heading font-medium text-foreground">
        {draft.phase === 'starting' ? 'Starting microphone…' :
          draft.phase === 'recording' ? `Recording audio note (up to ${AUDIO_NOTE_MAX_SECONDS}s)` :
          draft.phase === 'sending' ? 'Sending…' :
          draft.phase === 'error' ? draft.message : 'Audio note'}
      </span>
      {recording ? <>
        {draft.phase === 'recording' && <button type="button" className={control} aria-label="Stop audio note recording" onClick={() => stopAudioNote(target)}>Stop</button>}
        <button type="button" className={control} aria-label="Cancel audio note recording" onClick={() => cancelAudioNote(target)}>Cancel</button>
      </> : null}
      {draft.phase === 'ready' ? <>
        <AudioNoteReplay pcm={draft.pcm} />
        <button type="button" className={control} aria-label="Remove audio note" onClick={() => removeAudioNote(target)}>Remove</button>
      </> : null}
      {recording || draft.phase === 'ready' ? <span className="basis-full">Audio stays on this Mac. Chat receives a local file reference and signal measurements.</span> : null}
    </div>
  )
}
