import { useId, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { AudioNoteAttachment } from '#shared/protocol/audio-note.ts'
import type { Played } from '#shared/protocol/replies.ts'
import { inMacWindow } from '@/lib/native.ts'
import { cn } from '@/lib/utils.ts'
import { Play, Square } from 'lucide-react'
import { runCommand } from '@/lib/host/client.ts'
import { playRecording, soundPhase, stopPlaying, subscribePlayback } from '@/features/chat/gloss-playback.ts'

/** A remounted row can stop the same clip without loading it again. */
export function RecordingButton({ label, message, clipKey, load, native }: {
  label: string
  /** In a message bubble, the caption stays steady as the play control changes. */
  message?: { caption: string; durationMs?: number }
  clipKey: string
  load: () => Promise<ArrayBuffer>
  native: (current: () => boolean) => Promise<Played>
}) {
  const key = 'recording:' + clipKey
  const phase = useSyncExternalStore(subscribePlayback, () => soundPhase(key), () => 'still' as const)
  const [failed, setFailed] = useState(false)
  const captionId = useId()
  const duration = message?.durationMs === undefined ? undefined : durationLabel(message.durationMs)

  const toggle = () => {
    if (soundPhase(key) !== 'still') return stopPlaying()
    setFailed(false)
    void playRecording(key, load, inMacWindow() ? native : undefined).catch(() => setFailed(true))
  }
  const active = phase !== 'still'
  const Icon = active ? Square : Play
  const action = phase === 'loading' ? 'Cancel' : active ? 'Stop' : failed ? 'Retry' : 'Play'
  return (
    <div className={message ? 'grid min-w-0 gap-1' : 'flex flex-wrap items-center gap-2'}>
      <button type="button" onClick={toggle} aria-label={`${action} ${label}`} aria-describedby={duration ? captionId : undefined}
        className={cn('flex items-center text-[13px]', !message
          ? 'gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-foreground hover:bg-secondary'
          : 'group/clip w-fit gap-2 rounded-full pr-1.5 text-left text-foreground outline-offset-2')}>
        {!message ? <><Icon aria-hidden className="size-3.5" />{action} {label}</> : (
          <>
            <span className="grid size-8 shrink-0 place-items-center rounded-full bg-card text-foreground group-hover/clip:bg-foreground group-hover/clip:text-background">
              <Icon aria-hidden className="size-3.5 fill-current" />
            </span>
            <span className="leading-tight tabular-nums" id={duration ? captionId : undefined} aria-hidden={duration ? undefined : true}>{duration ?? message.caption}</span>
          </>
        )}
      </button>
      {failed && <span role="alert" className="text-xs text-bad-fg">Couldn’t play this recording.</span>}
    </div>
  )
}

function durationLabel(ms: number) {
  const seconds = Math.max(1, Math.round(ms / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export function AudioNotePlayback({ id, hasReply, durationMs, receipt }: AudioNoteAttachment & { receipt?: ReactNode }) {
  const button = (side: 'input' | 'reply', label: string, caption: string) => (
    <RecordingButton label={label} message={{ caption, durationMs: side === 'input' ? durationMs : undefined }} clipKey={`${id}:${side}`}
      native={() => runCommand('voice.playRecording', { clip: { id, side } })}
      load={async () => {
        const data = await runCommand('voice.audioClip', { id, side })
        return Uint8Array.from(atob(data), char => char.charCodeAt(0)).buffer
      }} />
  )
  return (
    <div key={id} className="grid min-w-0 gap-1">
      <div className="flex items-start justify-between gap-2">
        {button('input', 'your recording', 'Recording')}
        {receipt && <div className="mt-2 shrink-0">{receipt}</div>}
      </div>
      {hasReply && button('reply', 'Live Voice reply', 'Live Voice reply')}
    </div>
  )
}

/** All clips belong to the same message, in their original order. */
export function MessageRecordings({ notes, receipt }: { notes: readonly AudioNoteAttachment[]; receipt?: ReactNode }) {
  return (
    <div className="grid min-w-0 gap-1">
      {notes.map((note, index) => <AudioNotePlayback key={`${note.id}:${index}`} {...note} receipt={index === notes.length - 1 ? receipt : undefined} />)}
    </div>
  )
}
