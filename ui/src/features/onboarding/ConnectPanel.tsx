import { motion } from 'motion/react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button.tsx'
import { ConnectModels, SigningIn } from '@/features/signin/ConnectModels.tsx'
import { runCommand, useHost, useModels } from '@/lib/host/index.ts'
import { spring, tween } from '@/lib/motion.ts'
import { hasUsableModel } from '#shared/protocol/models.ts'
import { codexProvider } from './accounts.ts'

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))
const LANDED = 'translateX(-50%) translateY(0px) scale(1)'
const API_KEYS = ['apiKey'] as const

interface ConnectPanelProps {
  /** A provider connected, by the sign-in or a key. */
  onDone: () => void
  launcherButton?: ReactNode
  still: boolean
}

/**
 * The live host also offers a company command, without tying it to a computer type. The sign-in button starts
 * Pi's own sign-in, which opens the browser, and while it runs this shows what Pi says and asks, as "Connect a model"
 * does (`004-signin`). Use an API key shows Connect a model's own keys, whose steps keep the key out of the app. A
 * provider that turns connected ends it. There is no putting it off: without an account hobkin cannot think. Pi keeps
 * the account, and the app never sees it.
 */
export function ConnectPanel({ onDone, launcherButton, still }: ConnectPanelProps) {
  const signIn = useHost((state) => state.signIn)
  const catalog = useModels()
  const { providers } = catalog
  const provider = codexProvider(providers)
  // A command the host refused, such as a second sign-in while one is under way.
  const [refused, setRefused] = useState<string | null>(null)
  const [checking, setChecking] = useState(false)
  const [checkedNote, setCheckedNote] = useState<string | null>(null)
  const primary = useRef<HTMLButtonElement | null>(null)
  const signingIn = signIn.status === 'signing-in'
  // An empty catalog during startup isn't a decision to use an API key.
  const loading = signIn.status === 'unknown' && providers.length === 0
  const [keys, setKeys] = useState(false)
  const showKeys = keys || (!provider && providers.some(entry => entry.apiKey))
  const problem = signIn.status === 'signed-in' || signIn.status === 'signed-out' ? signIn.problem : undefined

  const run = (command: Promise<unknown>) => {
    setRefused(null)
    setCheckedNote(null)
    command.catch((error: unknown) => setRefused(reasonOf(error)))
  }

  // The provider list may arrive between choosing this step and mounting its controls.
  const connected = hasUsableModel(catalog)
  const completed = useRef(false)
  const complete = () => {
    if (completed.current) return
    completed.current = true
    onDone()
  }
  useEffect(() => {
    if (connected) complete()
  }, [connected, onDone])

  const checkAgain = async () => {
    if (checking) return
    setRefused(null)
    setCheckedNote(null)
    setChecking(true)
    try {
      const listed = await runCommand('models.list')
      if (hasUsableModel(listed)) complete()
      else if (listed?.providers.some(entry => entry.connected)) setCheckedNote('This account has no usable model. Check its access or connect another account.')
      else if (!completed.current) setCheckedNote('Still no signed-in account found. Finish signing in, then check again.')
    } catch (error: unknown) {
      setRefused(reasonOf(error))
    } finally {
      setChecking(false)
    }
  }

  useEffect(() => {
    if (!signingIn) primary.current?.focus({ preventScroll: true })
  }, [signingIn])

  return (
    <motion.section
      aria-label="Connect an AI account"
      data-setup-signin-surface="account"
      initial={{ opacity: 0, transform: still ? LANDED : 'translateX(-50%) translateY(28px) scale(0.96)' }}
      animate={{ opacity: 1, transform: LANDED, transition: { transform: spring.rise, opacity: tween.enter } }}
      exit={{ opacity: 0, transform: still ? LANDED : 'translateX(-50%) translateY(14px) scale(0.98)', transition: tween.exit }}
      className="absolute bottom-[5vh] left-1/2 z-[80] flex w-[min(520px,calc(100vw-48px))] flex-col items-center gap-3"
    >
      {problem ? (
        <p role="alert" className="w-full rounded-2xl border border-border bg-card px-4 py-3 text-[13.5px] leading-relaxed shadow-panel">
          {problem.message}
        </p>
      ) : null}
      {refused ? (
        <p role="alert" className="rounded-xl bg-card px-3 py-1.5 text-[13px] text-destructive shadow-panel">
          {refused}
        </p>
      ) : null}
      {checkedNote ? (
        <p role="status" className="rounded-xl bg-card px-3 py-1.5 text-center text-[13px] text-muted-foreground shadow-panel">
          {checkedNote}
        </p>
      ) : null}

      {signingIn ? (
        <div className="tale-glassy tale-glass w-full rounded-3xl p-1">
          <SigningIn signIn={signIn} onAnswer={(prompt, value) => run(runCommand('signin.answer', { prompt, value }))} onCancel={() => run(runCommand('signin.cancel'))} />
        </div>
      ) : (
        <>
          {showKeys ? (
            <div className="tale-glassy tale-glass scroll-quiet max-h-[32vh] w-full overflow-y-auto rounded-3xl p-3">
              <ConnectModels routes={API_KEYS} />
            </div>
          ) : null}
          {provider ? (
            <Button data-setup-provider={provider.id} data-setup-provider-route="sign-in" ref={primary} size="lg" className="h-12 px-7 text-[15px]" onClick={() => run(runCommand('signin.start', { provider: provider.id }))}>
              {problem ? 'Try again' : 'Connect OpenAI (ChatGPT subscription)'}
            </Button>
          ) : (
            <p role="status" className="max-w-[46ch] rounded-2xl bg-card px-4 py-2.5 text-center text-[13px] leading-relaxed shadow-panel">
              {loading ? 'Checking sign-in options…' : "ChatGPT sign-in isn't available here."}
            </p>
          )}
          <div data-setup-options="connect" className="flex flex-wrap items-center justify-center gap-2">
            {provider ? (
              <Button data-setup-api-key-list-toggle variant="ghost" size="lg" className="px-3.5" aria-expanded={keys} onClick={() => setKeys((open) => !open)}>
                {keys ? 'Hide the API keys' : 'Use an API key'}
              </Button>
            ) : null}
            {!checking && launcherButton}
            <Button data-setup-check-again="" variant="ghost" size="lg" className="px-3.5" disabled={checking} onClick={() => void checkAgain()}>
              {checking ? 'Checking…' : 'Check again'}
            </Button>
          </div>
        </>
      )}
    </motion.section>
  )
}
