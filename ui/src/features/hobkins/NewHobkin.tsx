import { Dialog } from '@base-ui/react/dialog'
import { Settings2 } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { PERSISTENT_WARNING, hobkinAgentId, type ChatEffort } from '#shared/protocol/hobkins.ts'
import { antigravityTiersOf, normalizeAntigravityModel } from '#shared/tiers/antigravity.ts'
import { claudeTiersOf } from '#shared/tiers/claude-code.ts'
import { TIER_IDS, type ModelChoice } from '#shared/tiers/tiers.ts'
import { focusInput, requestCanvasFocus } from '@/app/focus.ts'
import { holdStill, useStill } from '@/app/still.ts'
import { useView } from '@/app/view-store.ts'
import { Hob } from '@/avatar/Hob.tsx'
import { AgentHood } from '@/components/Mark.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select.tsx'
import { readAntigravity, useAntigravity } from '@/features/settings/antigravity-store.ts'
import { readClaudeCode, useClaudeCode } from '@/features/settings/claude-code-store.ts'
import { useModelChoices } from '@/features/tiers/models.ts'
import { useTiers } from '@/features/tiers/store.ts'
import { tierSource } from '@/features/tiers/host-tiers.ts'
import { hostStore, readTiers } from '@/lib/host/client.ts'
import { hasHost } from '@/lib/host/frame.ts'
import { usePoolVisibility } from '@/lib/host/pool.ts'
import { runCommand, useHost } from '@/lib/host/index.ts'
import { spring, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { chatComputeArgs, destinationName, soleAvailableWorker, useComputeChoices, WorkerChoice, workerWorkspace } from './delegation-machines.tsx'
import { rememberCompute } from './last-compute.ts'
import type { MountedLaunchHint } from 'hobkin/src/cli/launch-defaults-projection.mjs'
import { introSeen, markIntroSeen } from './intro.ts'
import {
  ANTIGRAVITY_EFFORT_CHOICES,
  CLAUDE_EFFORT_CHOICES,
  CLAUDE_MODEL_CHOICES,
  HOME_FOLDER,
  antigravityModelChoices,
  antigravityStart,
  chosenFolder,
  claudeStart,
  engineOf,
  engineOffers,
  folderOffers,
  offerKey,
  shownChoice,
  startArgs,
  type AntigravityOffer,
  type AutoresearchOffer,
  type EngineChoice,
  type EngineOffer,
} from './rules.ts'
import { choiceOnTab, moveIn, openingFocus, startTakesKeyboard } from './sheet-keyboard.ts'
import { SpecialistPicker } from './SpecialistPicker.tsx'
import { choiceForSheetOffer, isLead, manualDetail, sheetKey, sheetOffers, wantedChoice, type SheetChoice, type SpecialistOffer } from '#shared/hobkins/specialists.ts'
import { useNewHobkin, type SheetPrompt } from './store.ts'

/** A hue for the durable Hobkin the explanation shows. Any other than Hobkin's own yellow. */
const WORKER_HUE = 200

/**
 * The New Hobkin sheet, opened by Command+N from any screen (`034-durable-hobkins`). The first time it explains how a
 * durable Hobkin differs from the main one, and one button goes on to the form. Afterwards it opens on the form with the
 * last folder and model selected and the keyboard on Start, so Command+N and Enter start one. Start
 * runs `hobkin.start` and opens the new Hobkin's page with the keyboard in its talk box, where its first message goes. From
 * the full prompt editor (Shift+Control+Enter) the sheet carries the prompt, and Start sends it as that first message. It
 * takes Tab and Shift+Tab on Start to cycle models and modes without launching one. While Settings assigns agents by
 * specialty, the lead and the specialists stand where the four tiers do (`SpecialistPicker.tsx`).
 */
export function NewHobkin() {
  const open = useNewHobkin((state) => state.open)
  const closeSheet = useNewHobkin((state) => state.closeSheet)
  const first = useRef<HTMLButtonElement | null>(null)
  const popup = useRef<HTMLDivElement | null>(null)
  /**
   * The Hobkin this sheet started, kept until the sheet opens again. Once the sheet has gone the keyboard goes to its talk
   * box instead of back where it was. Base UI asks where focus returns only after the close has completed, so this is never
   * cleared on the way out: the main input would take the keyboard back, and that closes any agent's page.
   */
  const started = useRef<string | null>(null)
  /** The sheet was left for the Models window, which opens once the sheet has gone, so only one of them holds the keyboard. */
  const toModels = useRef(false)
  useLayoutEffect(() => {
    if (!open) return
    started.current = null
    toModels.current = false
  }, [open])

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) closeSheet()
      }}
      onOpenChangeComplete={(isOpen) => {
        if (isOpen) return
        if (toModels.current) {
          toModels.current = false
          useTiers.getState().openTiers()
          return
        }
        const id = started.current
        if (!id) {
          if (document.activeElement === document.body) focusInput()
          return
        }
        // The sheet leaves the page after this, with the keyboard inside it. On the next frame it has gone: the Hobkin's
        // page is there again, if anything closed it, and its talk box takes the keyboard.
        requestAnimationFrame(() => {
          if (started.current !== id) return
          useView.getState().openAgentCanvas(hobkinAgentId(id))
          requestCanvasFocus('[data-agent-input]')
        })
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-scrim backdrop-blur-md transition-opacity duration-[320ms] ease-[ease] data-[ending-style]:opacity-0 data-[ending-style]:duration-[200ms] data-[starting-style]:opacity-0" />
        <Dialog.Popup
          data-ui-drive-overlay="dialog"
          ref={popup}
          initialFocus={() => openingFocus(first.current, popup.current?.querySelector('form') ?? popup.current)}
          finalFocus={() => started.current === null}
          className={cn(
            'fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-48px)] w-[min(640px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-[28px] bg-background shadow-float outline-none',
            // It rises into place with weight, and leaves quicker than it came, as the tiers lightbox does.
            'transition-[translate,scale,opacity] duration-[440ms] ease-[var(--ease-drawer)]',
            'data-[starting-style]:-translate-y-[42%] data-[starting-style]:scale-[0.9] data-[starting-style]:opacity-0',
            'data-[ending-style]:scale-[0.96] data-[ending-style]:opacity-0 data-[ending-style]:duration-[200ms]',
          )}
        >
          <Sheet
            first={first}
            onModels={() => {
              toModels.current = true
              closeSheet()
            }}
            onStarted={(id) => {
              started.current = id
              closeSheet()
              useView.getState().openAgentCanvas(hobkinAgentId(id))
            }}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** The explanation the first time, and the form after it. The sheet starts over each time it opens. */
function Sheet({ first, onModels, onStarted }: { first: RefObject<HTMLButtonElement | null>; onModels: () => void; onStarted: (id: string) => void }) {
  const still = useStill()
  const prepared = useNewHobkin((state) => state.prepared)
  const [explaining, setExplaining] = useState(() => !introSeen() && !prepared)
  const view = explaining ? 'intro' : 'form'
  return (
    <AnimatePresence initial={false} mode="wait">
      <motion.div
        key={view}
        className="flex min-h-0 flex-col"
        initial={holdStill({ opacity: 0, transform: 'translateY(18px) scale(0.98)' }, still)}
        animate={holdStill({ opacity: 1, transform: 'translateY(0px) scale(1)', transition: { transform: spring.rise, opacity: tween.enter } }, still)}
        exit={holdStill({ opacity: 0, transform: 'translateY(-10px) scale(0.99)', transition: tween.exit }, still)}
      >
        {explaining ? (
          <Intro
            first={first}
            onOn={() => {
              markIntroSeen()
              setExplaining(false)
            }}
          />
        ) : (
          <Form first={first} onExplain={() => setExplaining(true)} onModels={onModels} onStarted={onStarted} />
        )}
      </motion.div>
    </AnimatePresence>
  )
}

/** How a durable Hobkin differs from the main one, in plain words. */
function Intro({ first, onOn }: { first: RefObject<HTMLButtonElement | null>; onOn: () => void }) {
  return (
    <div className="flex flex-col gap-6 p-8">
      <div>
        <Dialog.Title className="font-heading text-[24px] leading-tight font-semibold tracking-[-0.022em]">A Hobkin of your own</Dialog.Title>
        <Dialog.Description className="mt-1.5 text-[14px] text-muted-foreground">Command+N starts one. Here is how it differs from the main Hobkin.</Dialog.Description>
      </div>
      <ul className="flex flex-col gap-4">
        <Point face={<Hob mood="idle" size={40} stage="var(--background)" />} title="The main Hobkin">
          Your companion. It remembers, plans and hands work to agents.
        </Point>
        <Point face={<AgentHood hue={WORKER_HUE} size={34} mood="working" />} title="A durable Hobkin">
          A worker you talk to directly, in one folder. It keeps its conversation until you end it, and it is still there after a
          restart.
        </Point>
        <Point face={<AgentHood hue={WORKER_HUE} size={34} mood="idle" working={false} />} title="When it waits">
          The agents list marks one that has stopped and is waiting for you. Its conversation stays with it: the main Hobkin
          does not see it.
        </Point>
      </ul>
      <div className="flex justify-end">
        <Button
          ref={(element: HTMLButtonElement | null) => {
            first.current = element
          }}
          size="lg"
          className="px-4"
          onClick={onOn}
        >
          Start one
        </Button>
      </div>
    </div>
  )
}

function Point({ face, title, children }: { face: ReactNode; title: string; children: ReactNode }) {
  return (
    <li className="flex items-start gap-4">
      <span className="grid size-11 shrink-0 place-items-center">{face}</span>
      <span className="min-w-0 flex-1">
        <span className="block font-heading text-[15px] font-semibold tracking-[-0.01em]">{title}</span>
        <span className="block text-[14px] leading-relaxed text-muted-foreground">{children}</span>
      </span>
    </li>
  )
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

interface FormProps {
  first: RefObject<HTMLButtonElement | null>
  onExplain: () => void
  onModels: () => void
  onStarted: (id: string) => void
}

function Form({ first, onExplain, onModels, onStarted }: FormProps) {
  const config = useTiers((state) => state.config)
  const follows = useTiers((state) => state.follows)
  const checks = useTiers((state) => state.checks)
  const hostIdentity = useHost(tierSource)
  const source = useTiers((state) => state.source)
  const routingPending = source === null || (source && source.identity !== hostIdentity)
  const settings = useTiers((state) => state.specialists)
  const bySpecialty = settings?.mode === 'specialists'
  const needsUpdate = useTiers((state) => state.specialistsSupported) === false && bySpecialty
  const modelChoices = useModelChoices()
  const hasModelList = useHost((state) => state.models != null)
  const home = useHost((state) => state.home)
  const prepared = useNewHobkin((state) => state.prepared)
  const last = useNewHobkin((state) => state.last)
  const routes = useNewHobkin((state) => state.routes?.home === home ? state.routes : null)
  const cacheRoutes = useNewHobkin((state) => state.cacheRoutes)
  const selectEngine = useNewHobkin((state) => state.selectEngine)
  const lastSpecialist = useNewHobkin((state) => state.specialist)
  const selectSpecialist = useNewHobkin((state) => state.selectSpecialist)
  const [picked, setPicked] = useState<SheetChoice>()
  const wanted: SheetChoice | null = prepared ? { kind: 'autoresearch', tier: prepared.tier } : wantedChoice(bySpecialty, picked, last.engine, lastSpecialist)
  const [more, setMore] = useState(() => !!wanted && wanted.kind !== 'specialist')
  const savedPi = useMemo<Extract<EngineChoice, { kind: 'pi' }> | null>(
    () =>
      last.pi?.model
        ? { kind: 'pi', model: last.pi.model, effort: last.pi.effort }
        : last.engine?.kind === 'pi' && last.engine.model
          ? last.engine
          : null,
    [last.pi, last.engine],
  )
  const models = useMemo(() => {
    if (hasModelList || modelChoices.length) return modelChoices
    const fallback = wanted?.kind === 'pi' && wanted.model ? wanted : savedPi
    if (!fallback?.model) return modelChoices
    // The model list hasn't arrived after reload. Offer only the remembered model and effort; the host verifies both.
    return [{ id: fallback.model, name: fallback.model, provider: fallback.model.split('/')[0]!, efforts: [fallback.effort === 'persistent' ? 'medium' : fallback.effort ?? 'medium'] }]
  }, [hasModelList, modelChoices, wanted, savedPi])
  const claude = useClaudeCode((state) => state.state)
  const antigravity = useAntigravity((state) => state.state)
  const projects = useHost((state) => (state.snapshot.work as { projects?: unknown[] } | undefined)?.projects)
  const connected = useHost((state) => hasHost(state) && state.link === 'open')
  const epoch = useHost((state) => state.epoch)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    if (!connected || !home) return
    let current = true
    const before = useTiers.getState().config
    void readTiers().then((tiers) => {
      const store = useTiers.getState()
      if (current && before === store.config) store.receiveHostTiers(tiers, hostIdentity)
    }, () => { /* Keep the displayed tiers if the background refresh fails. */ })
    // A quick Enter can close the form before either probe finishes. Keep its result for the next opening,
    // but never save a response for a host that has since disconnected or changed.
    const sameHost = () => {
      const host = hostStore.getState()
      return host.link === 'open' && host.home === home && host.epoch === epoch
    }
    void readClaudeCode().then(() => {
      const { state, readProblem } = useClaudeCode.getState()
      if (state && !readProblem && sameHost()) cacheRoutes(home, { claude: { installed: state.status.installed, tiers: claudeTiersOf(state.settings) ?? {} } })
    })
    void readAntigravity().then(() => {
      const { state, readProblem } = useAntigravity.getState()
      if (state && !readProblem && sameHost()) cacheRoutes(home, { antigravity: { installed: state.status.installed, tiers: antigravityTiersOf(state.settings) ?? {} } })
    })
    return () => { current = false }
  }, [connected, home, epoch, hostIdentity, cacheRoutes])
  const remember = useNewHobkin((state) => state.remember)
  const prompt = useNewHobkin((state) => state.prompt)

  const claudeInstalled = claude?.status.installed ?? routes?.claude?.installed ?? (wanted?.kind === 'claude')
  const antigravityInstalled = antigravity?.status.installed ?? routes?.antigravity?.installed ?? (wanted?.kind === 'antigravity')
  const offers = useMemo(
    () =>
      engineOffers({
        tiers: { config, follows, checks },
        models,
        claudeInstalled,
        claudeTiers: claude ? claudeTiersOf(claude.settings) ?? {} : routes?.claude?.tiers,
        antigravityInstalled,
        antigravityTiers: antigravity ? antigravityTiersOf(antigravity.settings) ?? {} : routes?.antigravity?.tiers,
        antigravityModels: antigravity?.status.models ?? [],
      }),
    [config, follows, checks, models, claude, antigravity, routes, claudeInstalled, antigravityInstalled],
  )
  const sheet = useMemo(
    () =>
      sheetOffers(offers, settings, {
        // The real list, or null until the host sends it: a model is lost only once a list says so.
        pi: hasModelList ? modelChoices : null,
        claudeInstalled: claude?.status.installed ?? routes?.claude?.installed,
        antigravityInstalled: antigravity?.status.installed ?? routes?.antigravity?.installed,
        antigravity: antigravity?.status.models ?? [],
      }),
    [offers, settings, hasModelList, modelChoices, claude, antigravity, routes],
  )
  const folders = useMemo(() => folderOffers(projects), [projects])
  const [pickedFolder, setCwd] = useState<string>()
  const wantedFolder = prepared?.cwd ?? pickedFolder ?? last.cwd
  const cwd = chosenFolder(folders, wantedFolder)
  const awaitingFolder = useHost((state) => !state.snapshotReady) && !projects && !!wantedFolder && wantedFolder !== HOME_FOLDER
  const [busy, setBusy] = useState(false)
  const resolveChoice = (next: EngineChoice | null) =>
    shownChoice(
      next,
      offers,
      claudeStart(last.claude, claude?.settings),
      antigravityStart(last.antigravity, antigravity?.settings, antigravity?.status.models ?? []),
      savedPi,
    )
  const choice: SheetChoice = wanted?.kind === 'specialist' ? wanted : resolveChoice(wanted)
  const row = sheet.find((offer) => sheetKey(offer) === sheetKey(choice))
  const specialist = row?.kind === 'specialist' ? row : null
  const rememberedPi = choice.kind === 'pi' && choice.model ? choice : savedPi
  const setChosen = (next: SheetChoice) => {
    if (prepared) return
    setMore((shown) => shown || next.kind !== 'specialist')
    if (next.kind === 'specialist') {
      setPicked(next)
      selectSpecialist(next.id)
      return
    }
    const resolved = resolveChoice(next)
    const engine = engineOf(resolved, models, offers)
    const pick = engine?.kind === 'pi' ? engine : resolved
    setPicked(pick)
    selectEngine(pick)
    // Autoresearch is chosen for one launch, so it never takes the place of the last specialty.
    if (bySpecialty && pick.kind !== 'autoresearch') selectSpecialist(null)
  }
  const engine = choice.kind === 'specialist' ? specialist?.engine ?? null : engineOf(choice, models, offers)
  const autoresearch = choice.kind === 'autoresearch'
  // A specialist says itself why it cannot start, and a program not looked for yet is not missing.
  const claudeMissing = !specialist && engine?.kind === 'claude' && !claudeInstalled
  const antigravityMissing = !specialist && engine?.kind === 'antigravity' && !antigravityInstalled
  const chooseAgain = !row || (wanted !== null && wanted.kind !== choice.kind)
  const open = useNewHobkin((state) => state.open)
  const scope = { home, project: cwd === HOME_FOLDER ? null : cwd, form: 'chat' as const }
  const [external, setExternal] = useState(false)
  const [draft, setCompute] = useComputeChoices(scope)
  const compute = external ? draft : { machine: null, subagents: null }
  // A worker gets the chosen Folder: a project's committed files, or an empty workspace from Home.
  const workspace = workerWorkspace(scope.project, draft.workspace?.testing === true)
  const folderLabel = folders.find(folder => folder.cwd === cwd)?.label ?? cwd
  const reading = usePoolVisibility(scope.project ?? undefined, open && external)
  const allowed = !!engine && engine.kind !== 'claude' && engine.kind !== 'antigravity' && !autoresearch
  useEffect(() => {
    if (!external || draft.machine || draft.subagents) return
    const machine = soleAvailableWorker(reading, allowed)
    if (machine) setCompute({ ...draft, machine })
  }, [external, draft, reading, allowed, setCompute])
  const args = startArgs({ cwd, choice: choice.kind === 'specialist' ? engine ?? undefined : choice, engine, text: prompt?.text })
  const computeArgs = chatComputeArgs(reading, compute, allowed && (!!compute.machine || !!scope.project), compute.machine ? workspace : undefined)
  const destination = destinationName(compute.machine)
  const childDestination = compute.subagents ? ` · authorize subagents on ${compute.subagents.name}` : ''
  const startWords = `${engine?.kind === 'claude' ? 'Start Claude Code' : engine?.kind === 'antigravity' ? 'Start Antigravity' : autoresearch ? 'Start Autoresearch' : 'Start'} on ${destination}${childDestination}`
  const needsWorker = external && !compute.machine && !compute.subagents
  const exact = !prepared || (prepared.cwd === cwd && prepared.home === home && prepared.epoch === epoch && choice.kind === 'autoresearch' && choice.tier === prepared.tier && !external)
  const waitingForModels = !prepared && routingPending && !!home
  const blockedSpecialist = needsUpdate && choice.kind === 'specialist'
  const canStart = exact && connected && !waitingForModels && !blockedSpecialist && !awaitingFolder && !busy && !claudeMissing && !antigravityMissing && !chooseAgain && !needsWorker && args !== null && computeArgs !== null
  const customModels = offers.find((offer) => offer.kind === 'pi')?.models ?? []
  const antigravityOffer = offers.find((offer): offer is AntigravityOffer => offer.kind === 'antigravity')
  const autoresearchOffer = offers.find((offer): offer is AutoresearchOffer => offer.kind === 'autoresearch')
  const form = useRef<HTMLFormElement | null>(null)
  const folder = useRef<HTMLButtonElement | null>(null)
  const picker = useRef<HTMLFieldSetElement | null>(null)
  // A missing destination can still disable Start. Keep the keyboard on Start when ready, or on the form while disabled, unless the user moved to a field.
  useEffect(() => {
    const active = document.activeElement
    if (canStart) {
      if (startTakesKeyboard(active, form.current)) first.current?.focus()
    } else if (active !== form.current && (active === first.current || startTakesKeyboard(active, form.current))) {
      form.current?.focus()
    }
  }, [canStart, first])

  const start = async () => {
    if (!canStart || !args || !computeArgs) return
    setBusy(true)
    setProblem(null)
    try {
      const started = await runCommand('hobkin.start', { ...args, ...computeArgs, ...(prepared?.project && prepared.pin ? { autoresearchProject: { project: prepared.project, pin: prepared.pin } } : {}) })
      if (external) rememberCompute(scope, { ...compute, ...(compute.machine ? { workspace } : {}) })
      if (choice.kind !== 'specialist') remember(started, cwd, engine?.kind === 'pi' ? engine : choice)
      else if (engine) remember(started, cwd, engine, choice.id)
      onStarted(started.id)
    } catch (error) {
      // The host's own sentence, in place: a folder that is not there, an engine that cannot run, the most it keeps.
      setProblem(message(error))
      setBusy(false)
    }
  }

  const status = problem ?? (
    !exact ? 'The prepared Autoresearch target is no longer available. Close and prepare again.' :
    !connected ? 'Hobkin is not connected, so nothing can start.' :
    waitingForModels ? 'Reading saved models…' :
    blockedSpecialist ? 'Update pi-extended-teams or switch to Tiers in Models.' :
    awaitingFolder ? 'Reading the saved folder…' :
    claudeMissing ? 'Claude Code is not installed.' :
    antigravityMissing ? 'Antigravity CLI is not installed.' :
    specialist?.problem ? `${specialist.problem} Choose another specialist or mode.` :
    chooseAgain && choice.kind === 'specialist' ? 'The last specialist was removed. Choose another one or a mode.' :
    chooseAgain || !engine ? 'The last engine is unavailable. Choose another model or mode.' :
    external && !allowed ? specialist ? `${specialist.label} runs on This Mac only. Uncheck Use external compute to start it here.` : 'This mode runs on This Mac only. Uncheck Use external compute to start it here.' :
    needsWorker ? 'Choose a worker or uncheck Use external compute to stay on This Mac.' :
    computeArgs === null ? 'Choose an available worker that supports this setup.' :
    // What leaves this Mac, said before Start.
    compute.machine ? `Runs on ${compute.machine.name} with ${scope.project ? `the committed files of ${folderLabel}` : 'an empty workspace'}${workspace.testing ? ', builds and tests allowed' : ''}.` :
    compute.subagents ? `Subagents on ${compute.subagents.name} get the committed files of ${folderLabel}.` : null
  )

  const launchHint: MountedLaunchHint = {
    form: 'chat', engine: choice.kind === 'specialist' ? engine?.kind ?? 'unknown' : choice.kind, tier: 'tier' in choice ? choice.tier : 'unknown',
    folder: awaitingFolder ? 'unknown' : scope.project ? 'project' : 'home',
    machine: compute.machine ? 'named' : needsWorker ? 'unknown' : 'local',
    subagents: compute.subagents ? 'named' : needsWorker ? 'unknown' : 'local',
    workspace: compute.machine ? 'present' : needsWorker ? 'unknown' : 'absent',
    source: compute.machine ? workspace.source : compute.subagents ? 'project' : needsWorker ? 'unknown' : 'none',
    admission: 'not observed',
  }
  return (
    <form
      ref={form}
      data-launch-hints={open && connected && home ? JSON.stringify(launchHint) : undefined}
      data-launch-hints-epoch={open && connected && home ? epoch : undefined}
      data-autoresearch-launch={prepared ? prepared.project ?? 'discuss' : undefined}
      data-autoresearch-tier={prepared && choice.kind === 'autoresearch' ? choice.tier : undefined}
      data-autoresearch-cwd={prepared ? cwd : undefined}
      tabIndex={-1}
      className="flex min-h-0 flex-col"
      onSubmit={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing) return
        if (event.target === first.current || event.target === form.current) {
          const next = prepared ? null : choiceOnTab(event, choice, sheet, rememberedPi)
          if (next) {
            event.preventDefault()
            setChosen(next)
            // The keyboard stays on Start, so a specialist or mode out of sight is brought into it.
            if (bySpecialty) requestAnimationFrame(() => picker.current?.querySelector('[role="radio"][aria-checked="true"]')?.scrollIntoView({ block: 'nearest' }))
            return
          }
          if (event.key === 'ArrowUp' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
            event.preventDefault()
            folder.current?.focus()
            return
          }
        }
        // Only the destination-labeled button can grant external compute or bypassed CLI sessions. Keep ordinary local shortcuts.
        if (prepared || external || engine?.kind === 'claude' || engine?.kind === 'antigravity') return
        if (event.key !== 'Enter' || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return
        if (event.target instanceof Element && event.target.closest('button:not([role="radio"]), input[type="checkbox"], select, [role="combobox"], [role="listbox"], [role="option"]')) return
        event.preventDefault()
        void start()
      }}
    >
      <header className="flex items-start gap-4 px-7 pt-7">
        <div className="min-w-0 flex-1">
          <Dialog.Title className="font-heading text-[24px] leading-tight font-semibold tracking-[-0.022em]">New Hobkin{!needsWorker && ` on ${destination}`}</Dialog.Title>
          <Dialog.Description className="mt-1 text-[14px] text-muted-foreground">A worker you talk to directly. It keeps its conversation until you end it.</Dialog.Description>
        </div>
        <button
          type="button"
          onClick={onExplain}
          className="mt-1 shrink-0 rounded-full px-2.5 py-1 text-[12px] font-medium text-muted-foreground transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 hover:text-foreground"
        >
          How it differs
        </button>
      </header>

      <div className="scroll-quiet flex min-h-0 flex-col gap-5 overflow-y-auto px-7 py-5">
        {prepared ? <Field label={prepared.project ? 'Experiment goal' : 'Home discussion (not an experiment)'}><p className="whitespace-pre-wrap break-words text-sm">{prepared.goal ?? 'No first message. Discuss the goal here before choosing a project.'}</p><p className="break-all text-xs text-muted-foreground">{prepared.cwd}</p></Field> : prompt ? <FirstMessage text={prompt.text} images={prompt.images} /> : null}
        <div className="grid grid-cols-2 items-start gap-3">
          <Field label="Folder">
            <Select items={folders.map(({ cwd: value, label }) => ({ value, label }))} value={cwd} disabled={!!prepared} onValueChange={(value) => value && setCwd(String(value))}>
              <SelectTrigger ref={folder} aria-label="Folder" className={cn('w-full', FIELD_SELECT)}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {folders.map((option) => (
                  <SelectItem key={option.cwd} value={option.cwd} label={option.label}>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{option.label}</span>
                      <span className="truncate text-[11px] text-muted-foreground">{option.detail}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {/* External compute is one row: the box, and beside it, once on, the one choice of where the launch goes. */}
          <div className="flex h-9 min-w-0 items-center gap-3 self-end">
            <label className="flex shrink-0 cursor-pointer items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 appearance-auto accent-primary" checked={external} disabled={!!prepared} onChange={event => {
                setExternal(event.target.checked)
                if (event.target.checked && choice.kind === 'pi' && choice.effort === 'persistent') setChosen({ ...choice, effort: null })
                if (!event.target.checked) setCompute({ ...draft, workspace: { ...workspace, testing: false } })
              }} />
              Use external compute
            </label>
            {external ? (
              <WorkerChoice reading={reading} allowed={allowed} project={!!scope.project}
                pick={{ machine: compute.machine, subagents: compute.subagents, testing: workspace.testing }}
                onChoose={pick => setCompute({ ...draft, machine: pick.machine, subagents: pick.subagents, workspace: { ...workspace, testing: pick.testing } })} />
            ) : null}
          </div>
        </div>

        <Field
          label={bySpecialty ? 'Specialists' : 'Model or mode'}
          action={bySpecialty && !prepared ? (
            <button type="button" onClick={onModels} className="flex items-center gap-1.5 rounded-full text-[12px] font-medium text-ok-fg hover:underline">
              <Settings2 aria-hidden className="size-3.5" />
              Edit in Settings
            </button>
          ) : null}
        >
          <fieldset ref={picker} className="min-w-0" disabled={!!prepared}>
          {bySpecialty ? (
            <SpecialistPicker
              offers={sheet}
              choice={chooseAgain ? null : choice}
              more={more}
              onMore={setMore}
              detail={(offer) => {
                const starts = choiceForSheetOffer(offer, choice, rememberedPi)
                return starts.kind === 'specialist' ? '' : manualDetail(resolveChoice(starts), offers)
              }}
              onPick={(offer) => setChosen(choiceForSheetOffer(offer, choice, rememberedPi))}
              onClicked={() => requestAnimationFrame(() => openingFocus(first.current, form.current)?.focus({ preventScroll: true }))}
            />
          ) : (
            <EngineGroup offers={offers} choice={choice} onPick={(offer) => setChosen(choiceForSheetOffer(offer, choice, rememberedPi))} />
          )}
          <AnimatePresence initial={false}>
            {choice.kind === 'pi' ? <Custom key="custom" models={customModels} choice={choice} local={!external} onChoose={setChosen} /> : null}
            {choice.kind === 'claude' ? <ClaudeOptions key="claude" choice={choice} onChoose={setChosen} /> : null}
            {choice.kind === 'antigravity' ? (
              <AntigravityOptions key="antigravity" models={antigravityOffer?.models ?? []} choice={choice} onChoose={setChosen} />
            ) : null}
            {choice.kind === 'autoresearch' && autoresearchOffer ? (
              <AutoresearchOptions key="autoresearch" offer={autoresearchOffer} choice={choice} onChoose={setChosen} />
            ) : null}
          </AnimatePresence>
          </fieldset>
          {/* Two lines whoever is chosen, so nothing moves while Tab goes through the specialists. */}
          {specialist ? <p className="mt-1 min-h-9 text-[12px] leading-[18px] text-muted-foreground">{specialistNote(specialist)}</p> : null}
          {!specialist && engine?.kind === 'claude' && <p className="mt-1 text-[13px] text-muted-foreground">{CLAUDE_ACCESS}</p>}
          {!specialist && engine?.kind === 'antigravity' && <p className="mt-1 text-[13px] text-muted-foreground">{ANTIGRAVITY_ACCESS}</p>}
          {autoresearch && (
            <p className="mt-1 text-[13px] text-muted-foreground">{cwd === HOME_FOLDER ? 'Discuss what to optimize. Home is not an experiment; choose and approve a project separately.' : 'Starting here runs Autoresearch in the selected folder.'}</p>
          )}
        </Field>
      </div>

      <footer className="flex items-center gap-3 border-t border-border px-7 py-4">
        <p role={problem ? 'alert' : undefined} className={cn('min-w-0 flex-1 text-[12px] leading-snug', problem || !connected ? 'text-bad-fg' : 'text-muted-foreground')}>
          {status ?? (
            <span className="flex items-center gap-1.5">
              <Kbd>Tab</Kbd> {bySpecialty ? <>next <Kbd>⇧ Tab</Kbd> previous</> : 'mode'} <Kbd>↵</Kbd> start
            </span>
          )}
        </p>
        <Dialog.Close render={<Button type="button" variant="ghost" />}>Cancel</Dialog.Close>
        <Button
          ref={(element: HTMLButtonElement | null) => {
            first.current = element
          }}
          type="button"
          disabled={!canStart}
          aria-label={specialist && !busy && !needsWorker ? `${startWords}: ${[specialist.label, specialist.fullModel, specialist.effort && `${specialist.effort} effort`].filter(Boolean).join(', ')}` : undefined}
          data-autoresearch-start={prepared ? "true" : undefined}
          onClick={() => void start()}
        >
          {needsWorker ? 'Choose a worker' : busy ? `Starting on ${destination}…` : startWords}
        </Button>
      </footer>
    </form>
  )
}

/** The prompt the sheet carries, on one line whatever its length, so the sheet keeps its size. */
function FirstMessage({ text, images }: Pick<SheetPrompt, 'text' | 'images'>) {
  const left = images === 1 ? 'Its image stays in the draft' : 'Its images stay in the draft'
  return (
    <Field label="First message">
      <p className="flex min-w-0 items-baseline gap-3 text-[14px]">
        <span className="min-w-0 flex-1 truncate">{text.trim()}</span>
        {images ? <span className="shrink-0 text-[12px] text-muted-foreground">{left}</span> : null}
      </p>
    </Field>
  )
}

function Field({ label, action, children }: { label: string; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="eyebrow">{label}</span>
        {action}
      </div>
      {children}
    </div>
  )
}

const CLAUDE_ACCESS = 'Claude Code uses your subscription and can read files, edit them, and run commands without asking.'
const ANTIGRAVITY_ACCESS = 'Antigravity uses your Google AI account and can read files, edit them, and run commands without asking.'

/** Who the user will talk to, and what an engine that never asks may do. */
function specialistNote(offer: SpecialistOffer): string {
  const { engine, model } = offer
  if (!engine) return ''
  if (isLead(offer)) return `You’ll talk to ${model}. Specialists start only when it needs them.`
  if (engine.kind === 'antigravity') return `You’ll talk to ${model} directly. For command-line checks, choose the team lead. ${ANTIGRAVITY_ACCESS}`
  return `You’ll talk to ${model} directly. The team lead won’t be started.${engine.kind === 'claude' ? ` ${CLAUDE_ACCESS}` : ''}`
}

const CLAUDE_LINE = 'Spends the Claude subscription, and never asks before it acts.'
const ANTIGRAVITY_LINE = 'Uses your Google AI account, keeps session continuity, and never asks before it acts.'

/** The line under an offer's name: a tier's model and thinking, what Claude Code / Antigravity cost, what Custom reaches, or what Autoresearch does. */
function offerDetail(offer: EngineOffer): string {
  if (offer.kind === 'tier') return offer.effort ? `${offer.model} · ${offer.effort}` : offer.model
  if (offer.kind === 'claude') return CLAUDE_LINE
  if (offer.kind === 'antigravity') return ANTIGRAVITY_LINE
  if (offer.kind === 'autoresearch') return 'pi-autoresearch on a tier: try an idea, measure it, keep what helps, revert what does not'
  return 'Any model Pi can reach, with its own thinking'
}

/** A select that sits beside a text field reads as one: the same height, edge and ground. */
const FIELD_SELECT = 'rounded-full border-[1.5px] bg-background px-3.5 text-[14px] data-[size=default]:h-9 dark:bg-background dark:hover:bg-background'

/** One group for what it runs on: the four tiers with their models, installed apps, Custom, and Autoresearch. */
function EngineGroup({ offers, choice, onPick }: { offers: readonly EngineOffer[]; choice: SheetChoice; onPick: (offer: EngineOffer) => void }) {
  const still = useStill()
  const at = Math.max(0, offers.findIndex((offer) => sheetKey(offer) === sheetKey(choice)))

  return (
    <div role="radiogroup" aria-label="Model or mode" className="grid gap-1 sm:grid-cols-2" onKeyDown={(event) => moveIn(event, offers.length, at, (index) => onPick(offers[index]!))}>
      {offers.map((offer, index) => {
        const selected = index === at
        return (
          <button
            key={offerKey(offer)}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => onPick(offer)}
            className={cn(
              'relative flex min-w-0 flex-col rounded-2xl px-3.5 py-2.5 text-left transition-colors duration-[160ms] ease-[ease]',
              selected ? 'text-foreground' : 'text-muted-foreground hover:bg-tone-1 hover:text-foreground',
              offer.kind !== 'tier' && 'sm:col-span-2',
            )}
          >
            {selected ? <motion.span layoutId="new-hobkin-engine" className="absolute inset-0 rounded-2xl bg-surface-2" transition={still ? { duration: 0 } : spring.follow} /> : null}
            <span className="relative font-heading text-[14px] font-semibold tracking-[-0.01em]">{offer.label}</span>
            <span className="relative truncate text-[12px] text-muted-foreground">{offerDetail(offer)}</span>
          </button>
        )
      })}
    </div>
  )
}

/** Claude Code: any of its models, and any of its efforts. Each select says what it sets, as both may read as a default. */
function ClaudeOptions({ choice, onChoose }: { choice: Extract<EngineChoice, { kind: 'claude' }>; onChoose: (choice: EngineChoice) => void }) {
  const still = useStill()
  const options = [
    { name: 'Model', key: 'model', choices: CLAUDE_MODEL_CHOICES, value: choice.model },
    { name: 'Effort', key: 'effort', choices: CLAUDE_EFFORT_CHOICES, value: choice.effort },
  ] as const

  return (
    <motion.div
      className="mt-2 flex flex-wrap items-center gap-3"
      initial={holdStill({ opacity: 0, transform: 'translateY(-6px)' }, still)}
      animate={holdStill({ opacity: 1, transform: 'translateY(0px)', transition: tween.enter }, still)}
      exit={holdStill({ opacity: 0, transform: 'translateY(-4px)', transition: tween.exit }, still)}
    >
      {options.map(({ name, key, choices, value }) => (
        <Select key={key} items={choices} value={value ?? 'default'} onValueChange={(next) => next && onChoose({ ...choice, [key]: next })}>
          <SelectTrigger aria-label={name} className={cn('min-w-48 flex-1', FIELD_SELECT)}>
            <span className="shrink-0 text-muted-foreground">{name}</span>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {choices.map((option) => (
              <SelectItem key={option.value} value={option.value} label={option.label}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ))}
    </motion.div>
  )
}

/** Antigravity: any live model from `agy acp`, and its supported thinking levels. */
function AntigravityOptions({
  models,
  choice,
  onChoose,
}: {
  models: AntigravityOffer['models']
  choice: Extract<EngineChoice, { kind: 'antigravity' }>
  onChoose: (choice: EngineChoice) => void
}) {
  const still = useStill()
  const modelValue = normalizeAntigravityModel(choice.model ?? 'default', models)
  const modelChoices = useMemo(() => antigravityModelChoices(models, modelValue), [models, modelValue])
  const selectedModel = models.find((m) => m.id === modelValue)
  const managedEffort = selectedModel !== undefined && selectedModel.efforts.length === 0
  const effortChoices = useMemo(() => {
    if (!selectedModel || selectedModel.efforts.length === 0) return ANTIGRAVITY_EFFORT_CHOICES
    const allowed = new Set<string>(selectedModel.efforts)
    return ANTIGRAVITY_EFFORT_CHOICES.filter((item) => item.value === 'default' || allowed.has(item.value))
  }, [selectedModel])
  const effortValue = effortChoices.some((item) => item.value === choice.effort) ? (choice.effort ?? 'default') : 'default'

  return (
    <motion.div
      className="mt-2 flex flex-wrap items-center gap-3"
      initial={holdStill({ opacity: 0, transform: 'translateY(-6px)' }, still)}
      animate={holdStill({ opacity: 1, transform: 'translateY(0px)', transition: tween.enter }, still)}
      exit={holdStill({ opacity: 0, transform: 'translateY(-4px)', transition: tween.exit }, still)}
    >
      <Select
        items={modelChoices}
        value={modelValue}
        onValueChange={(next) => {
          if (!next) return
          const nextModel = String(next)
          const found = models.find((m) => m.id === nextModel)
          const keepEffort =
            !choice.effort ||
            choice.effort === 'default' ||
            !found ||
            (found.efforts.length > 0 && found.efforts.includes(choice.effort))
          onChoose({ ...choice, model: nextModel, effort: keepEffort ? (choice.effort ?? 'default') : 'default' })
        }}
      >
        <SelectTrigger aria-label="Model" className={cn('min-w-48 flex-1', FIELD_SELECT)}>
          <span className="shrink-0 text-muted-foreground">Model</span>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {modelChoices.map((option) => (
            <SelectItem key={option.value} value={option.value} label={option.label}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {managedEffort ? (
        <span className="text-[12px] text-muted-foreground">Thinking effort is managed by this model.</span>
      ) : (
        <Select
          items={effortChoices}
          value={effortValue}
          onValueChange={(next) => next && onChoose({ ...choice, effort: next as typeof choice.effort })}
        >
          <SelectTrigger aria-label="Effort" className={cn('min-w-44 flex-1', FIELD_SELECT)}>
            <span className="shrink-0 text-muted-foreground">Effort</span>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {effortChoices.map((option) => (
              <SelectItem key={option.value} value={option.value} label={option.label}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </motion.div>
  )
}

/** Autoresearch selects its Pi tier here. The goal belongs in the conversation. */
function AutoresearchOptions({ offer, choice, onChoose }: {
  offer: AutoresearchOffer
  choice: Extract<EngineChoice, { kind: 'autoresearch' }>
  onChoose: (choice: EngineChoice) => void
}) {
  const still = useStill()
  const at = Math.max(0, TIER_IDS.indexOf(choice.tier))

  return (
    <motion.div
      className="mt-2 flex flex-col gap-3"
      initial={holdStill({ opacity: 0, transform: 'translateY(-6px)' }, still)}
      animate={holdStill({ opacity: 1, transform: 'translateY(0px)', transition: tween.enter }, still)}
      exit={holdStill({ opacity: 0, transform: 'translateY(-4px)', transition: tween.exit }, still)}
    >
      <div
        role="radiogroup"
        aria-label="Autoresearch tier"
        className="grid grid-cols-2 gap-1 sm:grid-cols-4"
        onKeyDown={(event) => moveIn(event, offer.tiers.length, at, (index) => onChoose({ kind: 'autoresearch', tier: offer.tiers[index]!.tier }))}
      >
        {offer.tiers.map(({ tier, label, model, effort }) => {
          const selected = tier === choice.tier
          return (
            <button
              key={tier}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={selected ? 0 : -1}
              onClick={() => onChoose({ kind: 'autoresearch', tier })}
              className={cn(
                'flex min-w-0 flex-col rounded-2xl px-3 py-1.5 text-left transition-colors duration-[160ms] ease-[ease]',
                selected ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-surface-2 hover:text-foreground',
              )}
            >
              <span className="text-[12.5px] font-semibold">{label}</span>
              <span className={cn('truncate text-[11px]', selected ? 'text-primary-foreground/80' : 'text-muted-foreground')}>{effort ? `${model} · ${effort}` : model}</span>
            </button>
          )
        })}
      </div>
    </motion.div>
  )
}

/** How the model list names a model: its name, then who serves it. */
const modelLabel = ({ name, provider }: ModelChoice) => `${name} · ${provider}`

/** Custom: any model Pi can reach now, and one of that model's own thinking levels. */
function Custom({ models, choice, local, onChoose }: { models: readonly ModelChoice[]; choice: Extract<EngineChoice, { kind: 'pi' }>; local: boolean; onChoose: (choice: EngineChoice) => void }) {
  const still = useStill()
  const model = models.find(({ id }) => id === choice.model)
  const warningId = useId()
  const offerPersistent = local && model?.persistent === true
  const fixed = model?.efforts ?? []
  const efforts: readonly ChatEffort[] = offerPersistent ? [...fixed, 'persistent'] : fixed
  // The level it will run at: the one chosen, or that model's nearest.
  const engine = engineOf(choice, models)
  const level = engine?.kind === 'pi' ? engine.effort : efforts[0]
  const levelAt = level ? Math.max(0, efforts.indexOf(level)) : 0

  return (
    <motion.div
      className="mt-2 flex flex-wrap items-center gap-3"
      initial={holdStill({ opacity: 0, transform: 'translateY(-6px)' }, still)}
      animate={holdStill({ opacity: 1, transform: 'translateY(0px)', transition: tween.enter }, still)}
      exit={holdStill({ opacity: 0, transform: 'translateY(-4px)', transition: tween.exit }, still)}
    >
      <Select
        items={models.map((option) => ({ value: option.id, label: modelLabel(option) }))}
        value={choice.model}
        onValueChange={(value) => value && onChoose({ kind: 'pi', model: String(value), effort: choice.effort === 'persistent' ? null : choice.effort })}
      >
        <SelectTrigger aria-label="Model" className={cn('min-w-56 flex-1', FIELD_SELECT)}>
          <SelectValue placeholder="Choose a model" />
        </SelectTrigger>
        <SelectContent>
          {models.map((option) => (
            <SelectItem key={option.id} value={option.id} label={modelLabel(option)}>
              {option.name} <span className="text-muted-foreground">{option.provider}</span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {efforts.length ? (
        <div
          role="radiogroup"
          aria-label="Thinking"
          aria-describedby={offerPersistent ? warningId : undefined}
          className="flex flex-wrap gap-1"
          onKeyDown={(event) => moveIn(event, efforts.length, levelAt, (index) => onChoose({ ...choice, effort: efforts[index]! }))}
        >
          {efforts.map((option) => {
            const selected = option === level
            return (
              <button
                key={option}
                type="button"
                role="radio"
                aria-checked={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => onChoose({ ...choice, effort: option })}
                className={cn(
                  'h-8 rounded-full px-3 text-[12.5px] font-medium transition-colors duration-[160ms] ease-[ease]',
                  selected ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-surface-2 hover:text-foreground',
                )}
              >
                {option === 'persistent' ? 'Persistent' : option}
              </button>
            )
          })}
        </div>
      ) : model ? (
        <span className="text-[12px] text-muted-foreground">This model does not think.</span>
      ) : null}
      {offerPersistent ? <p id={warningId} className="basis-full text-xs text-muted-foreground">Persistent: {PERSISTENT_WARNING}</p> : null}
    </motion.div>
  )
}
