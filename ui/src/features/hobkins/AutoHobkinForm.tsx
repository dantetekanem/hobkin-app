import { Dialog } from '@base-ui/react/dialog'
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { AutoResult } from '#shared/protocol/auto.ts'
import type { CommandArgs } from '#shared/commands/registry.ts'
import { Button } from '@/components/ui/button.tsx'

export type AutoRequest = CommandArgs<'hobkin.auto'>

export function AutoHobkinForm({ initialText, pending, connected, active, home, route, onManual, onStarted }: {
  initialText: string
  pending: RefObject<AutoRequest | null>
  connected: boolean
  active: boolean
  home: string | null
  route: (request: AutoRequest) => Promise<AutoResult>
  onManual: (text: string) => void
  onStarted: (id: string) => void
}) {
  const [text, setText] = useState(pending.current?.text ?? initialText)
  const [allowExternal, setExternal] = useState(pending.current?.allowExternal ?? false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(pending.current ? 'Continue your previous request or edit the message to start a new one.' : null)
  const [refreshChoices, setRefreshChoices] = useState(false)
  const [choice, setChoice] = useState<Extract<AutoResult, { kind: 'choose' }> | null>(null)
  const running = useRef(false)
  const scope = useRef<{ home: string | null } | null>(null)
  useLayoutEffect(() => {
    scope.current = active ? { home } : null
    return () => { scope.current = null }
  }, [active, home])
  const input = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => { input.current?.focus?.() }, [])

  function resetIntent() {
    pending.current = null
    setChoice(null)
    setProblem(null)
    setRefreshChoices(false)
  }

  async function send(selection?: string) {
    const sentFrom = scope.current
    if (running.current || !sentFrom || !connected || !text.trim()) return
    running.current = true
    setBusy(true)
    setProblem(null)
    setRefreshChoices(false)
    const previous = pending.current
    const current: AutoRequest = previous ?? { requestId: crypto.randomUUID(), text, allowExternal }
    const attempt = selection === undefined ? current : { ...current, selection }
    pending.current = attempt
    const stillHere = () => scope.current === sentFrom && pending.current === attempt
    try {
      const result = await route(attempt)
      if (!stillHere()) return
      if (result.kind === 'started') {
        pending.current = null
        onStarted(result.id)
      } else setChoice(result)
    } catch (error) {
      if (!stillHere()) return
      const detail = error instanceof Error ? error.message : String(error)
      if (detail.includes('That choice expired or belongs to another prompt')) {
        pending.current = { requestId: current.requestId, text: current.text, allowExternal: current.allowExternal }
        setChoice(null)
        setProblem('That choice expired. Refresh choices to see current options.')
        setRefreshChoices(true)
      } else setProblem(detail)
    } finally {
      running.current = false
      setBusy(false)
    }
  }

  return (
    <form className="flex min-h-0 flex-col" onSubmit={event => event.preventDefault()}>
      <header className="flex items-start gap-4 px-7 pt-7">
        <div className="min-w-0 flex-1">
          <Dialog.Title className="font-heading text-[24px] font-semibold">New hobkin</Dialog.Title>
          <Dialog.Description className="mt-1 text-sm text-muted-foreground">Auto chooses a model and workspace from your first message.</Dialog.Description>
        </div>
        <Button type="button" variant="ghost" disabled={busy} onClick={() => { pending.current = null; onManual(text) }}>Manual</Button>
      </header>
      <div className="scroll-quiet flex min-h-0 flex-col gap-4 overflow-y-auto px-7 py-5">
        <textarea ref={input} data-auto-input aria-label="First message" placeholder="What would you like to do?" rows={4}
          className="min-h-24 resize-y rounded-lg border border-border bg-background p-3 text-sm" value={text} disabled={busy}
          onChange={event => { resetIntent(); setText(event.target.value) }}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.key !== 'Enter' || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey) return
            if (choice && !problem) return
            event.preventDefault()
            void send()
          }} />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-4 appearance-auto accent-primary" checked={allowExternal} disabled={busy}
            onChange={event => { resetIntent(); setExternal(event.target.checked) }} />
          Use external compute
        </label>
        <p className="text-xs text-muted-foreground">Copying project files or allowing builds and tests requires separate approval.</p>
        {choice && <section aria-label="Routing choice" className="flex flex-col items-start gap-2">
          <p className="text-sm">{choice.question}</p>
          {choice.options.map(option => <Button key={option.id} type="button" variant="outline" disabled={busy || !connected}
            onClick={() => void send(option.id)}>{option.label}</Button>)}
        </section>}
      </div>
      <footer className="flex items-center gap-3 border-t border-border px-7 py-4">
        <p role={problem ? 'alert' : undefined} className="min-w-0 flex-1 text-xs text-muted-foreground">{problem ?? (!connected ? 'hobkin is not connected, so nothing can start.' : busy ? 'Choosing a route…' : '')}</p>
        <Dialog.Close render={<Button type="button" variant="ghost" disabled={busy} />}>Cancel</Dialog.Close>
        {(!choice || problem) && <Button type="button" disabled={busy || !connected || !text.trim()} onClick={() => void send()}>{problem ? refreshChoices ? 'Refresh choices' : 'Retry' : 'Send'}</Button>}
      </footer>
    </form>
  )
}
