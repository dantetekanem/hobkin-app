import { useEffect, useRef, useState } from 'react'
import type { CommandResults } from '#shared/commands/registry.ts'
import { runCommand } from '@/lib/host/client.ts'
import { useHost } from '@/lib/host/hooks.ts'
import { usePoolVisibility } from '@/lib/host/pool.ts'
import { chatComputeArgs, ComputePicker, hasTestRunner, useComputeChoices } from './delegation-machines.tsx'
import { rememberCompute } from './last-compute.ts'

type Offer = CommandResults['hobkin.projectOffer']
type Origin = { id: string; fromRun: string; allowChildren: boolean }
const why = (error: unknown) => error instanceof Error ? error.message : String(error)
const action = 'rounded-lg border border-border px-3 py-1.5 text-sm hover:bg-secondary disabled:opacity-50'

/** Only a finished, current user turn gets this card. Reading a suggestion is never approval. */
export function ProjectHandoff(origin: Origin) {
  const home = useHost(state => state.home)
  const epoch = useHost(state => state.epoch)
  return <ReadOffer key={JSON.stringify([home, epoch, origin.id, origin.fromRun])} {...origin} home={home} />
}

function ReadOffer({ home, id, fromRun, allowChildren }: Origin & { home: string | null }) {
  const [offer, setOffer] = useState<Offer | null>(null)
  const [problem, setProblem] = useState('')
  const [dismissed, setDismissed] = useState(false)
  useEffect(() => {
    let current = true
    void runCommand('hobkin.projectOffer', { id, fromRun }).then(
      result => { if (current) setOffer(result) },
      error => { if (current) setProblem(why(error)) },
    )
    return () => { current = false }
  }, [id, fromRun])
  if (dismissed) return null
  if (problem) return <p role="alert" className="mt-2 text-sm text-bad-fg">{problem}</p>
  if (!offer) return <p role="status" className="mt-2 text-sm text-muted-foreground">Checking project…</p>
  return <ConfirmOffer {...{ home, id, fromRun, allowChildren, offer }} stay={() => setDismissed(true)} />
}

function ConfirmOffer({ home, id, fromRun, allowChildren, offer, stay }: Origin & { home: string | null; offer: Offer; stay: () => void }) {
  const [testing, setTesting] = useState(false)
  const [helpers, setHelpers] = useState(false)
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState('')
  const locked = useRef(false)
  const scope = { home, project: offer.cwd, form: 'chat' as const }
  const [choices, setChoices] = useComputeChoices(scope)
  const machine = offer.machine ?? null
  const reading = usePoolVisibility(offer.cwd, !!machine || helpers)
  const testReady = hasTestRunner(reading, machine)
  const child = !machine && allowChildren && helpers ? choices.subagents : null
  const helpersReady = !helpers || (!!child && !!chatComputeArgs(reading, { machine: null, subagents: child }, true))
  const ready = !sending && helpersReady && (!testing || testReady)

  async function proceed() {
    if (locked.current || !ready) return
    locked.current = true
    setSending(true)
    setProblem('')
    try {
      await runCommand('hobkin.projectContinue', {
        id, fromRun, project: offer.project, task: offer.task, cwd: offer.cwd, revision: offer.revision,
        ...(machine ? { expectedWorker: machine } : {}),
        ...(testing ? { testing: true } : {}),
        ...(child ? { subagentMachine: child } : {}),
      })
      if (child) rememberCompute(scope, { machine: null, subagents: child })
    } catch (error) {
      setProblem(why(error))
      locked.current = false
      setSending(false)
    }
  }

  const commit = offer.revision.slice(0, 8)
  const confirmLabel = machine ? `Copy ${offer.project} to ${machine.name} and continue`
    : offer.autoresearch ? `Start experiment in ${offer.project}` : `Continue in ${offer.project}`
  return (
    <section aria-label="Continue in project" className="mt-3 flex flex-col items-start gap-2 rounded-2xl border border-border bg-card p-3.5 text-sm">
      <div>
        <p className="font-medium">{offer.project} · {machine?.name ?? 'This Mac'}</p>
        <p className="break-all text-xs text-muted-foreground">{offer.cwd}{machine && <> · <span title={offer.revision}>{commit}</span></>}</p>
      </div>
      <p className="whitespace-pre-wrap break-words">{offer.task}</p>
      {machine ? <>
        <p className="text-xs text-muted-foreground">Only the committed project files will be copied. This chat stays here; the agent gets the task above in its new workspace.</p>
        {(testReady || testing) && <label className="flex items-center gap-2">
          <input type="checkbox" disabled={sending} checked={testing} onChange={event => setTesting(event.currentTarget.checked)} /> Allow builds and tests in this workspace
        </label>}
      </> : allowChildren && <>
        <label className="flex items-center gap-2">
          <input type="checkbox" disabled={sending} checked={helpers} onChange={event => setHelpers(event.currentTarget.checked)} /> Allow external subagents for this turn
        </label>
        {helpers && <ComputePicker label="Subagent worker" capability="owned-subagent-v1" reading={reading} target={child} allowed onChoose={subagents => setChoices({ machine: null, subagents })} />}
        {child && <p className="text-xs text-muted-foreground">Helpers on {child.name} may receive a task and the files committed at {commit}.</p>}
      </>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={action} disabled={!ready} onClick={() => void proceed()}>{sending ? 'Continuing…' : confirmLabel}</button>
        <button type="button" className="px-1 text-sm text-muted-foreground hover:text-foreground" disabled={sending} onClick={stay}>Stay here</button>
      </div>
      {problem && <p role="alert" className="text-bad-fg">{problem}</p>}
    </section>
  )
}
