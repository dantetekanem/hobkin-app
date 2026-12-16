import { useShallow } from 'zustand/react/shallow'
import { Button } from '@/components/ui/button.tsx'
import { ConnectModels } from '@/features/signin/ConnectModels.tsx'
import { useHost } from '@/lib/host/index.ts'
import { needsSignInCanvas } from './availability.ts'
import { chatLoginStrip } from './chat-login.ts'
import { useChat } from './chat-store.ts'

const SIGN_IN = ['signIn'] as const

/** The main draft stays in place. Normally the sign-in canvas holds the browser handoff and prompts. */
export function ChatLoginStrip({ screen }: { screen: string }) {
  const pending = useChat((state) => state.loginPending)
  const { home, epoch, failure, blocked, status } = useHost(useShallow((state) => chatLoginStrip(state, pending)))
  // Work and agent control screens are not replaced by sign-in. Offer the same controls here instead.
  const inline = useHost((state) => state.link === 'open' && state.signIn.status === 'signing-in' && state.signIn.chat && !needsSignInCanvas(state, screen))

  if (!failure && !status) return null
  return (
    <div className="mx-2 mb-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl border border-border-strong/50 bg-card px-3 py-2">
      <div role="status" className="min-w-0 flex-1 text-[13px] text-muted-foreground">{status}</div>
      {failure ? (
        <Button type="button" variant="secondary" size="sm" disabled={blocked} onClick={() => useChat.getState().recoverLogin({ failure, home, epoch })}>
          Auto-fix and login
        </Button>
      ) : null}
      {inline ? (
        <section aria-label="Model sign-in" className="max-h-44 w-full overflow-y-auto overscroll-contain">
          <ConnectModels routes={SIGN_IN} />
        </section>
      ) : null}
    </div>
  )
}
