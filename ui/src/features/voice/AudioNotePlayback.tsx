import { useEffect, useRef, useState } from 'react'
import { Play } from 'lucide-react'
import { runCommand } from '@/lib/host/client.ts'

/** No playback or clip reads on mount, including when reopening a long conversation. */
function Clip({ id, side }: { id: string; side: 'input' | 'reply' }) {
  const player = useRef<HTMLAudioElement>(null)
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'failed'>('idle')
  useEffect(() => {
    const audio = player.current
    return () => audio?.pause()
  }, [])
  const label = side === 'input' ? 'Your recording' : 'Live Voice reply'
  const play = async () => {
    const audio = player.current
    if (!audio || state === 'loading') return
    setState('loading')
    try {
      const data = await runCommand('voice.audioClip', { id, side })
      if (audio !== player.current) return
      audio.src = `data:audio/wav;base64,${data}`
      setState('ready')
      // If WebKit requires a fresh gesture after the async load, native controls remain available.
      await audio.play().catch(() => {})
    } catch {
      if (audio === player.current) setState('failed')
    }
  }
  return (
    <div className={side === 'input' ? 'self-end' : 'self-start'}>
      {state === 'ready' ? <span className="text-xs text-muted-foreground">{label}</span> : (
        <button type="button" onClick={play} disabled={state === 'loading'}
          className="flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-[13px] hover:bg-secondary">
          <Play aria-hidden className="size-3.5" />
          {state === 'failed' ? 'Retry · ' : state === 'loading' ? 'Loading · ' : ''}{label}
        </button>
      )}
      <audio ref={player} controls hidden={state !== 'ready'} aria-label={label} className="max-w-full"
        onError={() => setState('failed')} />
    </div>
  )
}

export function AudioNotePlayback({ id, hasReply }: { id: string; hasReply?: boolean }) {
  return (
    <div key={id} className="mt-1 flex w-full min-w-0 flex-col gap-2">
      <Clip id={id} side="input" />
      {hasReply && <Clip id={id} side="reply" />}
    </div>
  )
}
