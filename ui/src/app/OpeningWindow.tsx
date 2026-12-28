import { useEffect, useState, type ReactNode } from 'react'
import { Mark } from '@/components/Mark.tsx'
import { useSetup } from '@/features/onboarding/store.ts'
import { useSettings } from '@/features/settings/store.ts'
import { openingPhase } from '@/lib/host/frame.ts'
import { useHost } from '@/lib/host/hooks.ts'
import { useWantedOnce } from './first-use.ts'

const stages = {
  connecting: 'Connecting to the local host',
  retrying: 'No reply from the local host yet. Retrying…',
  accounts: 'Checking model access',
  workspace: 'Opening your workspace',
}

/** Once shown, the workspace stays mounted through disconnects, including its drafts and recovery controls. */
export function OpeningWindow({ children }: { children: ReactNode }) {
  const phase = useHost(openingPhase)
  const setup = useSetup(state => state.open)
  const [show, setShow] = useState(false)
  const opened = useWantedOnce(show || setup || phase === null)
  return opened || !phase ? children : <Opening phase={phase} onShow={() => setShow(true)} />
}

function Opening({ phase, onShow }: { phase: keyof typeof stages; onShow: () => void }) {
  const still = useSettings(state => state.movement === 'still')
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const start = performance.now()
    const tick = setInterval(() => setSeconds(Math.floor((performance.now() - start) / 1000)), 1000)
    return () => clearInterval(tick)
  }, [])

  return (
    <main className="relative grid h-full place-items-center overflow-y-auto py-12 text-center text-foreground">
      <div className="absolute inset-x-0 top-0 h-12" data-tauri-drag-region />
      <div className="relative flex w-full max-w-sm flex-col items-center gap-3 px-6">
        <Mark size={68} />
        <h1 className="wordmark text-3xl">Hobkin</h1>
        <div aria-hidden className="my-1 flex gap-1.5">
          {[0, 1, 2].map(i => (
            <span key={i} className={`size-1.5 rounded-full bg-mark-eye ${still ? '' : 'motion-safe:animate-pulse'}`} style={{ animationDelay: `${i * 180}ms` }} />
          ))}
        </div>
        <p className="text-sm text-muted-foreground">
          <span role="status">{stages[phase]}</span>
          {seconds >= 3 && <span className="ml-2 font-mono text-xs tabular-nums">{seconds}s</span>}
        </p>
        {seconds >= 8 && (
          <div className="absolute top-full mt-5 w-max max-w-full">
            <button type="button" className="rounded-full border border-border-strong px-4 py-2 text-sm hover:bg-surface-2" onClick={onShow}>
              Show workspace
            </button>
            <p className="mt-2 text-xs text-muted-foreground">Startup will continue in the background.</p>
          </div>
        )}
      </div>
    </main>
  )
}
