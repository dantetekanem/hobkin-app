import { useLayoutEffect, useRef } from 'react'
import { Kbd } from '@/components/ui/kbd.tsx'
import { useVoice } from './store.ts'

const LINE_LABELS = {
  user: 'You',
  explanation: 'Voice over',
  sent: 'Sent to agent',
  queued: 'Queued for agent',
  reply: 'Agent',
  error: 'Could not complete',
} as const

const PHASE_LABELS = {
  idle: 'Off', connecting: 'Connecting', listening: 'Listening', thinking: 'Thinking',
  speaking: 'Speaking', paused: 'Paused', error: 'Disconnected',
} as const

const CONTROL = 'rounded-full px-2.5 py-1.5 text-[12px] font-medium hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50 disabled:hover:bg-transparent'

/** Replaces the text field only during a call. Spoken drafts and send receipts never enter the typed draft. */
export function AgentVoicePanel({ id, title }: { id: string; title: string }) {
  const agent = useVoice((state) => state.agent?.id === id ? state.agent : null)
  const phase = useVoice((state) => state.phase)
  const detail = useVoice((state) => state.statusDetail)
  const paused = useVoice((state) => state.paused)
  const error = useVoice((state) => state.error)
  const log = useRef<HTMLOListElement>(null)
  const following = useRef(true)

  useLayoutEffect(() => {
    if (log.current && following.current) log.current.scrollTop = log.current.scrollHeight
  }, [agent?.lines])

  if (!agent) return null
  const ready = agent.ready && phase !== 'error'
  const reconnecting = phase === 'connecting'
  return (
    <section aria-label={`Voice over with ${title}`} className="min-w-0">
      {agent.lines.length ? (
        <ol aria-label="Voice transcript" ref={log} tabIndex={0}
          className="mb-2 max-h-[23vh] space-y-1.5 overflow-y-auto overscroll-contain rounded-md px-3 text-[14px] focus-visible:outline-2 focus-visible:outline-ring"
          onScroll={(event) => {
            const node = event.currentTarget
            following.current = node.scrollHeight - node.clientHeight - node.scrollTop < 20
          }}>
          {agent.lines.map(({ id: lineId, kind, text }) => (
            <li key={lineId} className="whitespace-pre-wrap wrap-anywhere leading-snug">
              <span className={kind === 'sent' || kind === 'queued' || kind === 'reply' ? 'font-semibold' : 'font-medium text-muted-foreground'}>
                {LINE_LABELS[kind]}:
              </span>{' '}{text}
            </li>
          ))}
        </ol>
      ) : ready ? (
        <p className="mb-2 px-3 text-[13px] text-muted-foreground">Talk it through, ask for help finding the words, or tell the agent what to do.</p>
      ) : null}
      {error ? <p role="alert" className="mb-2 px-3 wrap-anywhere text-sm text-bad-fg">{error}</p> : null}
      <div className="rounded-[26px] border-[1.5px] border-ring bg-background px-3 py-2 shadow-panel">
        <div className="flex min-w-0 items-center gap-2 px-1">
          <span className="min-w-0 truncate text-[14px] font-medium" title={title}>Voice over · {title}</span>
          <span role="status" className="ml-auto truncate text-[13px] text-muted-foreground" title={detail ?? undefined}>
            {detail || PHASE_LABELS[phase]}
          </span>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-1 gap-y-1">
          {ready && (
            <>
              <div role="group" aria-label="Agent reply readback" className="inline-flex rounded-full border border-border">
                {(['brief', 'full'] as const).map((mode) => (
                  <button type="button" key={mode} className={`${CONTROL} aria-pressed:bg-surface-2`} aria-pressed={agent.readback === mode}
                    onClick={(event) => { if (event.nativeEvent.isTrusted) useVoice.getState().setAgentReadback(mode) }}>
                    {mode === 'brief' ? 'Brief' : 'Full'}
                  </button>
                ))}
              </div>
              <button type="button" className={CONTROL} disabled={paused || reconnecting}
                onClick={(event) => { if (event.nativeEvent.isTrusted) useVoice.getState().readAgentReply() }}>Read latest in full</button>
              <button type="button" className={CONTROL} disabled={!paused && reconnecting}
                onClick={(event) => { if (!paused || event.nativeEvent.isTrusted) useVoice.getState().togglePause() }}>{paused ? 'Resume' : 'Pause'}</button>
              {phase === 'thinking' || phase === 'speaking' ? (
                <button type="button" className={CONTROL} onClick={() => useVoice.getState().interrupt()}>Interrupt voice</button>
              ) : null}
            </>
          )}
          <button type="button" className={`${CONTROL} ml-auto`} aria-keyshortcuts="Control+Meta+V" onClick={() => useVoice.getState().end()}>
            End voice <Kbd>⌃⌘V</Kbd>
          </button>
        </div>
      </div>
    </section>
  )
}
