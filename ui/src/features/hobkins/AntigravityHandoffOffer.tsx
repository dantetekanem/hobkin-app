import { useState } from 'react'
import type { AntigravityModelOption } from '#shared/protocol/antigravity.ts'
import type { HobkinAntigravityEffort, HobkinAntigravityHandoff } from '#shared/protocol/hobkins.ts'
import { antigravityModelLabel, normalizeAntigravityModel } from '#shared/tiers/antigravity.ts'
import { Button } from '@/components/ui/button.tsx'
import { useReadAntigravity } from '@/features/settings/antigravity-store.ts'
import { hostStore, runCommand } from '@/lib/host/index.ts'

export interface ResolvedHandoffChoice {
  model: string
  effort: HobkinAntigravityEffort
  label: string
}

/**
 * Resolves a Pi turn's suggested Antigravity model and thinking level against the live Antigravity model list.
 * Falls back to Account default when the requested model is absent from Antigravity's live models.
 */
export function resolveHandoffChoice(
  handoff: HobkinAntigravityHandoff,
  models: readonly AntigravityModelOption[],
): ResolvedHandoffChoice {
  let model = handoff.model
  let effort: HobkinAntigravityEffort = handoff.effort

  if (model !== 'default' && models.length > 0) {
    const normalized = normalizeAntigravityModel(model, models)
    const match = models.find((item) => item.id === normalized)
    if (match) {
      model = match.id
      if (effort !== 'default' && (match.efforts.length === 0 || !match.efforts.includes(effort))) {
        effort = 'default'
      }
    } else {
      model = 'default'
      effort = 'default'
    }
  }

  const name = antigravityModelLabel(model, models)
  const label = effort === 'default' ? name : `${name} · ${effort}`
  return { model, effort, label }
}

export function AntigravityHandoffOffer({
  id,
  fromRun,
  handoff,
}: {
  id: string
  fromRun: string
  handoff: HobkinAntigravityHandoff
}) {
  const antigravity = useReadAntigravity()
  const [busy, setBusy] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  if (dismissed) return null

  const status = antigravity?.status ?? null
  const installed = status?.installed === true
  const signedOut = status?.signedIn === false
  const choice = resolveHandoffChoice(handoff, status?.models ?? [])

  async function handOff() {
    if (busy || !installed || signedOut) return
    const current = hostStore.getState()
    const waiting =
      current.link === 'open' &&
      current.snapshot.hobkins?.some((entry) => entry.id === id && entry.state === 'waiting' && entry.run === null)
    if (!waiting) {
      setProblem('This conversation is no longer waiting for handoff.')
      return
    }
    setBusy(true)
    setProblem(null)
    try {
      await runCommand('hobkin.handoffAntigravity', {
        id,
        fromRun,
        model: choice.model,
        effort: choice.effort,
      })
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
      setBusy(false)
    }
  }

  return (
    <section
      aria-label="Hand off to Antigravity"
      data-antigravity-handoff={id}
      data-handoff-run={fromRun}
      className="mt-2.5 flex flex-col gap-2 rounded-2xl border border-border bg-surface px-3.5 py-2.5 text-[13px] leading-snug"
    >
      <p className="text-foreground">
        Pi reached Google AI Ultra’s monthly third-party app allowance. Antigravity uses a separate quota.
      </p>
      {status === null ? (
        <p className="text-[12px] text-muted-foreground">Checking Antigravity CLI…</p>
      ) : !installed ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[12px] text-muted-foreground">
            Antigravity CLI is not installed on this Mac. Install it in Settings → Subscriptions to hand off this conversation.
          </p>
          <Button type="button" variant="ghost" size="sm" onClick={() => setDismissed(true)}>
            Dismiss
          </Button>
        </div>
      ) : signedOut ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[12px] text-muted-foreground">
            Sign in to Antigravity CLI to hand off this conversation.
          </p>
          <Button type="button" variant="ghost" size="sm" onClick={() => setDismissed(true)}>
            Dismiss
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" disabled={busy} onClick={() => void handOff()}>
            {busy ? 'Handing off…' : 'Hand off to Antigravity'}
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setDismissed(true)}>
            Not now
          </Button>
          <span className="text-[12px] text-muted-foreground">{choice.label}</span>
        </div>
      )}
      {problem ? (
        <p role="alert" className="text-[12px] text-bad-fg">
          {problem}
        </p>
      ) : null}
    </section>
  )
}
