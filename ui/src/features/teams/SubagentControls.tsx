import { useRef, useState, type RefObject } from 'react'
import { Kbd } from '@/components/ui/kbd.tsx'
import { runCommand } from '@/lib/host/index.ts'
import { CONTROL_KEYS } from './control-keys.ts'
import type { ShownTeamsAgent } from './rules.ts'

export function SubagentControls({ owner, agent, controls, focusBody }: {
  owner: string; agent: ShownTeamsAgent; controls: RefObject<HTMLDivElement | null>; focusBody: () => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const compose = () => { setStatus(''); setDraft('') }
  const cancel = () => { setDraft(null); focusBody() }
  const act = async (action: 'message' | 'interrupt' | 'stop') => {
    const text = draft?.trim()
    if (!agent.lifecycle || pending.current || (action === 'message' && !text)) return
    pending.current = true
    setBusy(true)
    setStatus('Waiting for Pi…')
    try {
      const reply = await runCommand('hobkin.subagent', { id: owner, run: agent.run, name: agent.name, lifecycle: agent.lifecycle, action,
        ...(action === 'message' ? { text } : {}) })
      setStatus(reply.message)
      if (action === 'message') cancel()
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Pi did not confirm the action.')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return <div ref={controls} className="shrink-0 border-t border-border px-4 py-2">
    {draft === null ? <div className="flex gap-4">
      {Object.entries(CONTROL_KEYS).map(([key, action]) =>
        <button type="button" key={key} data-agent-key={key} disabled={busy} className="flex items-center gap-1 disabled:opacity-50"
          aria-label={`${action} ${agent.name}`} onClick={() => action === 'message' ? compose() : void act(action)}>
          <Kbd>{key.toUpperCase()}</Kbd>{action}
        </button>)}
    </div> : <form className="flex gap-2" onSubmit={event => { event.preventDefault(); void act('message') }}>
      <input autoFocus aria-label={`Message ${agent.name}`} placeholder={`Message ${agent.name}`} maxLength={8000} readOnly={busy}
        className="min-w-0 flex-1 rounded bg-surface-2 px-2 py-1" value={draft} onChange={event => setDraft(event.target.value)}
        onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); cancel() } }} />
      <button disabled={busy || !draft.trim()}>Send</button><button type="button" onClick={cancel}>Cancel</button>
    </form>}
    <span role="status" className="text-muted-foreground">{status}</span>
  </div>
}
