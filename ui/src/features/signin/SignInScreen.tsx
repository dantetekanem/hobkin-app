import { motion, type Variants } from 'motion/react'
import { ChevronDown } from 'lucide-react'
import { useMemo, useRef, useState } from 'react'
import type { ModelsState } from '#shared/protocol/models.ts'
import { qualifiedId } from '#shared/tiers/from-pi.ts'
import { useStops } from '@/app/stops.ts'
import { Hob } from '@/avatar/Hob.tsx'
import { Button } from '@/components/ui/button.tsx'
import { runCommand, useHost, useModels } from '@/lib/host/index.ts'
import { spring, tween } from '@/lib/motion.ts'
import { useSetup } from '../onboarding/store.ts'
import { piRecovery } from './connect.ts'
import { ConnectModels } from './ConnectModels.tsx'
import { readFirstModelsNote, useFirstModelsNote, type FirstModelsNote } from './first-models.ts'

const rise: Variants = {
  hidden: { opacity: 0, transform: 'translateY(22px) scale(0.98)' },
  shown: { opacity: 1, transform: 'translateY(0px) scale(1)', transition: { transform: spring.rise, opacity: tween.enter } },
}

/** Only for a later, explicit connection outside the first-run story. */
function AvailableModels({ catalog }: { catalog: ModelsState }) {
  const providers = useMemo(() => new Map(catalog.providers.map(provider => [provider.id, provider.name])), [catalog.providers])
  const { models } = catalog
  if (!models.length) return null
  return (
    <details className="group text-[13px]">
      <summary className="flex cursor-default list-none items-center gap-1 py-1.5 font-medium hover:text-muted-foreground">
        {models.length === 1 ? '1 available model' : `All ${models.length} models`}
        <ChevronDown size={14} className="group-open:rotate-180" />
      </summary>
      <ul>
        {models.map(model => (
          <li key={`${model.accountId ?? model.provider}:${qualifiedId(model)}`} className="flex justify-between gap-2 border-t border-border py-1.5">
            <span>{model.name}</span>
            <span className="text-right text-xs text-muted-foreground">{providers.get(model.accountId ?? model.provider) ?? model.provider}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}

function setSaid({ provider, lead, tiers, applied }: Extract<FirstModelsNote, { state: 'said' }>['set']): string {
  if (applied === false) return `I saved ${lead.name}, but couldn't verify the active model. Check Settings → Models.`
  if (tiers.max.model !== lead.model) {
    return `Chat, checks, Fast and Mid use ${lead.name}. High and Max use ${tiers.max.name}. You can change these in Settings.`
  }
  return `Hobkin, its checks and its agents now run on ${lead.name}, Pi's default for ${provider.name}. You can change that in Settings.`
}

/** A returning user can repair Pi without replaying setup. Only the host can declare Pi absent.
 * The host rechecks on the install press and publishes the account separately; never infer sign-in from installer success. */
function PiRecovery({ missing }: { missing: boolean }) {
  const openSetup = useSetup(state => state.openSetup)
  const [busy, setBusy] = useState<'setup.pi' | 'setup.install-pi' | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const run = async (command: 'setup.pi' | 'setup.install-pi') => {
    setBusy(command)
    setProblem(null)
    try {
      const pi = await runCommand(command)
      if (!pi.matches) setProblem(pi.problem ?? 'Pi is still unavailable. Open setup to check your options.')
    } catch (error) {
      setProblem(error instanceof Error ? error.message : 'Could not check Pi. Try again.')
    } finally {
      setBusy(null)
    }
  }
  return (
    <div className="flex flex-col gap-3">
      {problem && <p role="alert" className="text-[13px] text-destructive">{problem}</p>}
      <div className="flex flex-wrap gap-2">
        {missing && <Button data-stop size="lg" disabled={!!busy} onClick={() => void run('setup.install-pi')}>
          {busy === 'setup.install-pi' ? 'Installing Pi…' : 'Install Pi for Hobkin'}
        </Button>}
        <Button data-stop size="lg" variant={missing ? 'outline' : 'default'} disabled={!!busy} onClick={() => void run('setup.pi')}>
          {busy === 'setup.pi' ? 'Checking Pi…' : 'Look again'}
        </Button>
        <Button data-stop size="lg" variant="ghost" disabled={!!busy} onClick={openSetup}>Open setup</Button>
      </div>
    </div>
  )
}

/**
 * "Connect a model", in place of the canvas while Pi can use no model, and while a sign-in is under way.
 * Every way in is Pi's, listed by `ConnectModels`, which other pages can hold too.
 *
 * Keys: Up and Down move between its controls, Enter presses the one that has the keyboard, and Escape leads back
 * to the message input, as on every canvas screen.
 *
 * `face={false}` leaves out Hobkin's face, for a page that shows its own, such as the first-run setup.
 */
export function SignInScreen({ face = true }: { face?: boolean } = {}) {
  const root = useRef<HTMLDivElement | null>(null)
  useStops(root)
  const signIn = useHost((state) => state.signIn)
  const models = useModels()
  const needsPi = useHost(piRecovery)
  const epoch = useHost(state => state.epoch)
  const missing = needsPi === 'missing'
  const recovery = missing
    ? 'Install a private copy of Pi to reconnect to your existing accounts. Your chats and settings stay in place.'
    : 'Check your Pi command or open setup to change it.'
  const signingIn = signIn.status === 'signing-in' ? (models.providers.find(({ id }) => id === signIn.provider)?.name ?? signIn.provider) : null
  // A provider connected here set Hobkin's first models: said in place of the list, until the person goes on.
  const note = useFirstModelsNote((state) => state)
  const said = note.state === 'said' ? note : null
  const preparing = note.state === 'asking'

  return (
    <div ref={root} data-setup-signin-surface={said || preparing ? 'first-model-note' : 'connect'} className="h-full overflow-y-auto overscroll-contain">
      <div className="mx-auto flex w-full max-w-xl flex-col gap-5 px-6 pt-14 pb-12">
        <motion.header variants={rise} initial="hidden" animate="shown" className="flex items-center gap-4">
          {face ? <Hob mood={said ? 'celebrating' : signingIn ? 'listening' : 'hello'} size={72} stage="var(--card)" /> : null}
          <div className="min-w-0">
            <h1 className="font-heading text-[22px] leading-tight font-semibold">{said || preparing ? "You're connected" : signingIn ? `Signing in to ${signingIn}` : needsPi ? (missing ? 'Pi is missing' : 'Check Pi') : 'Connect a model'}</h1>
            <p className="mt-1 text-[14px] leading-relaxed text-muted-foreground">
              {said ? setSaid(said.set) : preparing ? 'Preparing your chat…' : needsPi ? recovery : 'Hobkin answers with a model Pi can reach. Pi keeps every account and key. This app never sees them.'}
            </p>
          </div>
        </motion.header>
        {said ? (
          <div className="flex flex-col items-start gap-3">
            <div className="scroll-quiet max-h-[35dvh] w-full overflow-y-auto [overflow-wrap:anywhere]">
              <AvailableModels catalog={models} />
            </div>
            <Button data-stop data-setup-signin-control="first-model-go-on" size="lg" autoFocus onClick={readFirstModelsNote}>
              Go on
            </Button>
          </div>
        ) : preparing ? null : needsPi ? (
          <PiRecovery key={epoch} missing={missing} />
        ) : <ConnectModels />}
      </div>
    </div>
  )
}
