import { Dialog } from '@base-ui/react/dialog'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { hobkinAgentId } from '#shared/protocol/hobkins.ts'
import { poolTargetOf } from '#shared/protocol/pool.ts'
import { claudeTiersOf } from '#shared/tiers/claude-code.ts'
import { TIER_IDS, type ModelChoice } from '#shared/tiers/tiers.ts'
import { focusInput, requestCanvasFocus } from '@/app/focus.ts'
import { holdStill, useStill } from '@/app/still.ts'
import { useView } from '@/app/view-store.ts'
import { Hob } from '@/avatar/Hob.tsx'
import { AgentHood } from '@/components/Mark.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select.tsx'
import { readClaudeCode, useClaudeCode } from '@/features/settings/claude-code-store.ts'
import { useModelChoices } from '@/features/tiers/models.ts'
import { useTiers } from '@/features/tiers/store.ts'
import { readTiers } from '@/lib/host/client.ts'
import { hasHost } from '@/lib/host/frame.ts'
import { usePoolVisibility } from '@/lib/host/pool.ts'
import { runCommand, useHost } from '@/lib/host/index.ts'
import { spring, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { chatComputeArgs, ComputePicker, destinationName, hasTestRunner, useComputeChoices, validWorkerFolder } from './delegation-machines.tsx'
import { rememberCompute } from './last-compute.ts'
import { AutoHobkinForm, type AutoRequest } from './AutoHobkinForm.tsx'
import { introSeen, markIntroSeen } from './intro.ts'
import {
  CLAUDE_EFFORT_CHOICES,
  CLAUDE_MODEL_CHOICES,
  HOME_FOLDER,
  chosenFolder,
  claudeStart,
  engineOf,
  engineOffers,
  folderOffers,
  shownChoice,
  startArgs,
  type AutoresearchOffer,
  type EngineChoice,
  type EngineOffer,
} from './rules.ts'
import { choiceOnTab, openingFocus, startTakesKeyboard } from './sheet-keyboard.ts'
import { useNewHobkin, type SheetPrompt } from './store.ts'

/** A hue for the durable hobkin the explanation shows. Any other than hobkin's own yellow. */
const WORKER_HUE = 200

/**
 * Command+N opens Auto for the first message, with optional external compute. Manual keeps the folder, model and
 * compute picker (and its Tab/Shift+Tab shortcuts). The prompt editor can carry a draft; drafts with images use Manual.
 */
export function NewHobkin() {
  const home = useHost(state => state.home)
  // Pending prompts and approvals belong to one host home, even while the sheet is closed.
  return <NewHobkinDialog key={home} />
}

function NewHobkinDialog() {
  const open = useNewHobkin((state) => state.open)
  const closeSheet = useNewHobkin((state) => state.closeSheet)
  const first = useRef<HTMLButtonElement | null>(null)
  const popup = useRef<HTMLDivElement | null>(null)
  const pendingAuto = useRef<AutoRequest | null>(null)
  const pendingCarry = useRef<{ requestId: string; prompt: SheetPrompt | null } | null>(null)
  /**
   * The hobkin this sheet started, kept until the sheet opens again. Once the sheet has gone the keyboard goes to its talk
   * box instead of back where it was. Base UI asks where focus returns only after the close has completed, so this is never
   * cleared on the way out: the main input would take the keyboard back, and that closes any agent's page.
   */
  const started = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (open) started.current = null
  }, [open])

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) closeSheet()
      }}
      onOpenChangeComplete={(isOpen) => {
        if (isOpen) return
        const id = started.current
        if (!id) {
          if (document.activeElement === document.body) focusInput()
          return
        }
        // The sheet leaves the page after this, with the keyboard inside it. On the next frame it has gone: the hobkin's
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
          ref={popup}
          initialFocus={() => popup.current?.querySelector<HTMLElement>('[data-auto-input]') ?? openingFocus(first.current, popup.current?.querySelector('form') ?? popup.current)}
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
            open={open}
            pendingAuto={pendingAuto}
            pendingCarry={pendingCarry}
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

/** A fresh opening uses Auto unless carrying images; an unanswered request remains available for explicit retry. */
function Sheet({ first, open, pendingAuto, pendingCarry, onStarted }: {
  first: RefObject<HTMLButtonElement | null>
  open: boolean
  pendingAuto: RefObject<AutoRequest | null>
  pendingCarry: RefObject<{ requestId: string; prompt: SheetPrompt | null } | null>
  onStarted: (id: string) => void
}) {
  const still = useStill()
  const carried = useNewHobkin((state) => state.prompt)
  const connected = useHost((state) => hasHost(state) && state.link === 'open')
  const home = useHost((state) => state.home)
  const [explaining, setExplaining] = useState(() => Boolean(carried?.images) && !introSeen())
  const [manual, setManual] = useState(Boolean(carried?.images))
  const [draft, setDraft] = useState(() => {
    // Opening with a different editor draft explicitly starts a new intent; never submit or clear that draft with an old request.
    if (carried && pendingCarry.current?.prompt !== carried) pendingAuto.current = null
    return carried?.text ?? ''
  })
  const view = explaining ? 'intro' : manual ? 'form' : 'auto'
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
        ) : manual ? (
          <Form first={first} onExplain={() => setExplaining(true)} onStarted={onStarted}
            onAuto={carried?.images ? undefined : () => setManual(false)}
            prompt={carried || draft ? { text: draft, images: carried?.images ?? 0 } : null} />
        ) : (
          <AutoHobkinForm initialText={draft} pending={pendingAuto} connected={connected} active={open} home={home}
            route={request => {
              if (pendingCarry.current?.requestId !== request.requestId) pendingCarry.current = { requestId: request.requestId, prompt: carried }
              return runCommand('hobkin.auto', request)
            }}
            onManual={text => { setDraft(text); setManual(true) }}
            onStarted={id => {
              useNewHobkin.getState().rememberAuto(id)
              const prompt = pendingCarry.current?.prompt
              if (useNewHobkin.getState().prompt === prompt) prompt?.onStarted()
              pendingCarry.current = null
              onStarted(id)
            }} />
        )}
      </motion.div>
    </AnimatePresence>
  )
}

/** How a durable hobkin differs from the main one, in plain words. */
function Intro({ first, onOn }: { first: RefObject<HTMLButtonElement | null>; onOn: () => void }) {
  return (
    <div className="flex flex-col gap-6 p-8">
      <div>
        <Dialog.Title className="font-heading text-[24px] leading-tight font-semibold tracking-[-0.022em]">A hobkin of your own</Dialog.Title>
        <Dialog.Description className="mt-1.5 text-[14px] text-muted-foreground">Command+N starts one. Here is how it differs from the main hobkin.</Dialog.Description>
      </div>
      <ul className="flex flex-col gap-4">
        <Point face={<Hob mood="idle" size={40} stage="var(--background)" />} title="The main hobkin">
          Your companion. It remembers, plans and hands work to agents.
        </Point>
        <Point face={<AgentHood hue={WORKER_HUE} size={34} mood="working" />} title="A durable hobkin">
          A worker you talk to directly, in one folder. It keeps its conversation until you end it, and it is still there after a
          restart.
        </Point>
        <Point face={<AgentHood hue={WORKER_HUE} size={34} mood="idle" working={false} />} title="When it waits">
          The agents list marks one that has stopped and is waiting for you. Its conversation stays with it: the main hobkin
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

function Form({ first, onExplain, onStarted, prompt, onAuto }: { first: RefObject<HTMLButtonElement | null>; onExplain: () => void; onStarted: (id: string) => void; prompt: Pick<SheetPrompt, 'text' | 'images'> | null; onAuto?: () => void }) {
  const config = useTiers((state) => state.config)
  const follows = useTiers((state) => state.follows)
  const checks = useTiers((state) => state.checks)
  const models = useModelChoices()
  const claude = useClaudeCode((state) => state.state)
  const projects = useHost((state) => (state.snapshot.work as { projects?: unknown[] } | undefined)?.projects)
  const connected = useHost((state) => hasHost(state) && state.link === 'open')
  const source = useHost((state) => `${state.home}:${state.epoch}`)
  const [loaded, setLoaded] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    setLoaded(null)
    if (!connected) return
    const before = useTiers.getState().config
    Promise.all([readTiers(), readClaudeCode()]).then(([tiers]) => {
      if (!current) return
      const error = useClaudeCode.getState().readProblem
      if (error) return setProblem(error)
      const store = useTiers.getState()
      if (before === store.config) store.receiveHostTiers(tiers)
      setProblem(null)
      setLoaded(source)
    }, (error) => { if (current) setProblem(message(error)) })
    return () => { current = false }
  }, [connected, source])
  const last = useNewHobkin((state) => state.last)
  const remember = useNewHobkin((state) => state.remember)

  const offers = useMemo(
    () =>
      engineOffers({
        tiers: { config, follows, checks },
        models,
        claudeInstalled: claude?.status.installed === true,
        claudeTiers: claudeTiersOf(claude?.settings) ?? {},
      }),
    [config, follows, checks, models, claude],
  )
  const folders = useMemo(() => folderOffers(projects), [projects])
  // What the user wants, the last choices at first. The folders, Claude Code and Pi's models are learned after the
  // sheet opens, so what is wanted is kept as it is, and what shows is worked out from it each time.
  const [wantedFolder, setCwd] = useState(last.cwd)
  const [wanted, setChosen] = useState<EngineChoice | null>(last.engine)
  const cwd = chosenFolder(folders, wantedFolder)
  const [busy, setBusy] = useState(false)

  // What Autoresearch is to optimize, when the sheet carries no prompt to be its goal (080-autoresearch).
  const [goal, setGoal] = useState('')
  const choice = shownChoice(wanted, offers, claudeStart(last.claude, claude?.settings))
  const engine = engineOf(choice, models, offers)
  const autoresearch = choice.kind === 'autoresearch'
  // A prompt the sheet carries is the goal itself, so the field's words count only without one.
  const args = startArgs({ cwd, choice, engine, text: prompt?.text, goal: prompt ? undefined : goal })
  const claudeMissing = engine?.kind === 'claude' && !claude?.status.installed
  const chooseAgain = wanted !== null && wanted.kind !== choice.kind
  const home = useHost((state) => state.home)
  const open = useNewHobkin((state) => state.open)
  const scope = { home, project: cwd === HOME_FOLDER ? null : cwd, form: 'chat' as const }
  const [external, setExternal] = useState(false)
  const [draft, setCompute] = useComputeChoices(scope)
  const workspace = draft.workspace ?? { name: 'workspace', source: 'empty' as const, testing: false }
  const compute = external ? draft : { machine: null, subagents: null }
  const projectSource = workspace.source === 'project' ? draft.projectSource ?? scope.project : null
  const sourceFolder = folders.find(folder => folder.cwd !== HOME_FOLDER && folder.cwd === projectSource)?.cwd
  const inventoryProject = compute.machine ? sourceFolder : scope.project ?? undefined
  const reading = usePoolVisibility(inventoryProject, open && external)
  // Pick once from the first inventory. A later refresh must never replace an existing or remembered pairing.
  const initialPick = useRef<string | null>(null)
  const scopeKey = JSON.stringify([home, scope.project])
  useEffect(() => {
    if (!external) { initialPick.current = null; return }
    if (reading.status !== 'live' || initialPick.current === scopeKey) return
    initialPick.current = scopeKey
    if (draft.machine || draft.subagents) return
    const paired = reading.snapshot.machines.filter(machine => !machine.revoked && poolTargetOf(machine))
    if (paired.length === 1) setCompute({ ...draft, machine: poolTargetOf(paired[0]) })
  }, [external, scopeKey, reading, draft, setCompute])
  const target = compute.machine ?? compute.subagents
  const allowed = !!engine && engine.kind !== 'claude' && !autoresearch
  const testRunnerReady = hasTestRunner(reading, compute.machine)
  const workerCwd = workspace.source === 'empty' ? HOME_FOLDER : sourceFolder
  const launchCwd = compute.machine ? workerCwd : cwd
  const computeArgs = chatComputeArgs(reading, compute, allowed && (!!compute.machine || !!scope.project), compute.machine ? workspace : undefined)
  const destination = destinationName(compute.machine)
  const childDestination = compute.subagents ? ` · authorize subagents on ${compute.subagents.name}` : ''
  const needsWorker = external && !compute.machine && !compute.subagents
  const canStart = connected && loaded === source && !busy && !claudeMissing && !chooseAgain && !needsWorker && launchCwd !== undefined && args !== null && computeArgs !== null
  const customModels = offers.find((offer) => offer.kind === 'pi')?.models ?? []
  const autoresearchOffer = offers.find((offer): offer is AutoresearchOffer => offer.kind === 'autoresearch')
  const form = useRef<HTMLFormElement | null>(null)
  const folder = useRef<HTMLButtonElement | null>(null)
  // Start is disabled until the model settings and selected destination are ready, so the sheet opened with the keyboard on itself
  // (`sheet-keyboard.ts`): once Start can be pressed it takes it, unless the user moved it to a field.
  useEffect(() => {
    if (canStart && startTakesKeyboard(document.activeElement, form.current)) first.current?.focus()
  }, [canStart, first])

  const start = async () => {
    if (!canStart || !launchCwd || !args || !computeArgs) return
    setBusy(true)
    setProblem(null)
    try {
      const started = await runCommand('hobkin.start', { ...args, cwd: launchCwd, ...computeArgs })
      if (external) rememberCompute(scope, { ...compute, ...(compute.machine ? { workspace } : {}) })
      remember(started, cwd, choice, Boolean(prompt?.text.trim()))
      onStarted(started.id)
    } catch (error) {
      // The host's own sentence, in place: a folder that is not there, an engine that cannot run, the most it keeps.
      setProblem(message(error))
      setBusy(false)
    }
  }

  const status = problem ?? (
    !connected ? 'hobkin is not connected, so nothing can start.' :
    loaded !== source ? 'Reading model settings…' :
    claudeMissing ? 'Claude Code is not installed.' :
    chooseAgain ? 'The last engine is unavailable. Choose another model or mode.' :
    needsWorker ? 'Choose a worker or uncheck Use external compute to stay on This Mac.' :
    compute.machine && !validWorkerFolder(workspace.name) ? 'Use a folder name of up to 48 letters, numbers, dashes or underscores, starting with a letter or number.' :
    compute.machine && workspace.testing && !testRunnerReady ? 'Testing is unavailable. Turn it off to work with files only, or choose another worker.' :
    !launchCwd ? 'Choose the project to copy, or start with an empty workspace.' :
    computeArgs === null ? 'This worker isn’t ready for the selected task.' :
    autoresearch && !args ? 'Write what Autoresearch should optimize.' : null
  )

  return (
    <form
      ref={form}
      tabIndex={-1}
      className="flex min-h-0 flex-col"
      onSubmit={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.defaultPrevented || event.nativeEvent.isComposing) return
        if (event.target === first.current || event.target === form.current) {
          const next = choiceOnTab(event, choice)
          if (next) {
            event.preventDefault()
            setChosen(next)
            return
          }
          if (event.key === 'ArrowUp' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey) {
            event.preventDefault()
            folder.current?.focus()
            return
          }
        }
        // Only the destination-labeled button can grant external compute. Keep ordinary local shortcuts.
        if (external || engine?.kind === 'claude') return
        if (event.key !== 'Enter' || event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) return
        if (event.target instanceof Element && event.target.closest('button:not([role="radio"]), input[type="checkbox"], select, [role="combobox"], [role="listbox"], [role="option"]')) return
        event.preventDefault()
        void start()
      }}
    >
      <header className="flex items-start gap-4 px-7 pt-7">
        <div className="min-w-0 flex-1">
          <Dialog.Title className="font-heading text-[24px] leading-tight font-semibold tracking-[-0.022em]">New hobkin{!needsWorker && ` on ${destination}`}</Dialog.Title>
          <Dialog.Description className="mt-1 text-[14px] text-muted-foreground">A worker you talk to directly. It keeps its conversation until you end it.</Dialog.Description>
        </div>
        {onAuto && <Button type="button" variant="ghost" disabled={busy} onClick={onAuto}>Auto</Button>}
        <button
          type="button"
          onClick={onExplain}
          className="mt-1 shrink-0 rounded-full px-2.5 py-1 text-[12px] font-medium text-muted-foreground transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 hover:text-foreground"
        >
          How it differs
        </button>
      </header>

      <div className="scroll-quiet flex min-h-0 flex-col gap-5 overflow-y-auto px-7 py-5">
        {prompt ? <FirstMessage text={prompt.text} images={prompt.images} /> : null}
        <div className="grid grid-cols-2 items-start gap-3">
          <Field label="Folder">
            <Select disabled={!!compute.machine} items={folders.map(({ cwd: value, label }) => ({ value, label }))} value={cwd} onValueChange={(value) => value && setCwd(String(value))}>
              <SelectTrigger disabled={!!compute.machine} ref={folder} aria-label="Folder" className={cn('w-full', FIELD_SELECT)}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {folders.map((folder) => (
                  <SelectItem key={folder.cwd} value={folder.cwd} label={folder.label}>
                    <span className="flex min-w-0 flex-col">
                      <span className="truncate">{folder.label}</span>
                      <span className="truncate text-[11px] text-muted-foreground">{folder.detail}</span>
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <label className="flex h-9 cursor-pointer items-center gap-2 self-end text-sm">
            <input type="checkbox" className="size-4 appearance-auto accent-primary" checked={external} onChange={event => {
              setExternal(event.target.checked)
              if (!event.target.checked) setCompute({ ...draft, workspace: { ...workspace, testing: false } })
            }} />
            Use external compute
          </label>
          {external && <>
            <ComputePicker workersOnly label="External worker" reading={reading} target={target} allowed={allowed}
              capability={compute.subagents ? 'owned-subagent-v1' : 'workspace-chat-v1'} projectGrant={!!compute.subagents || workspace.source === 'project'}
              onChoose={worker => setCompute({ ...draft, machine: compute.subagents ? null : worker, subagents: compute.subagents ? worker : null,
                workspace: { ...workspace, testing: false } })}
            />
            {scope.project && target && (
              <label className="flex h-9 cursor-pointer items-center gap-2 self-end text-sm">
                <input type="checkbox" className="size-4 appearance-auto accent-primary" checked={!!compute.subagents} onChange={event => {
                  const childrenOnly = event.target.checked
                  setCompute({ ...draft, machine: childrenOnly ? null : target, subagents: childrenOnly ? target : null, workspace: { ...workspace, testing: false } })
                }} />
                Use only for subagents
              </label>
            )}
            {compute.machine ? <>
              <Field label="Worker folder name">
                <Input aria-label="Worker folder name" aria-invalid={!validWorkerFolder(workspace.name)} maxLength={48}
                  className="h-9" value={workspace.name} onChange={event => setCompute({ ...draft, workspace: { ...workspace, name: event.target.value, testing: false } })} />
              </Field>
              <label className="flex min-w-0 flex-col gap-1.5">
                <span className="eyebrow">Workspace source</span>
                <select className="h-9 rounded-lg border border-border bg-background px-2 text-sm" value={projectSource ?? ''} onChange={event => {
                  const projectSource = event.target.value || undefined
                  setCompute({ ...draft, workspace: { ...workspace, source: projectSource ? 'project' : 'empty', testing: false }, projectSource })
                }}>
                  <option value="">New empty workspace</option>
                  {projectSource && !sourceFolder && <option disabled value={projectSource}>{projectSource} (unavailable)</option>}
                  {folders.filter(folder => folder.cwd !== HOME_FOLDER).map(folder => <option key={folder.cwd} value={folder.cwd}>{folder.label} (committed files)</option>)}
                </select>
              </label>
              <label className="flex flex-col gap-1 text-sm">
                <span className="flex items-center gap-2">
                  <input type="checkbox" checked={workspace.testing} disabled={!workspace.testing && !testRunnerReady}
                    onChange={event => setCompute({ ...draft, workspace: { ...workspace, testing: event.target.checked } })} />
                  Allow builds and tests
                </span>
                <span className="text-[12px] text-muted-foreground">
                  {testRunnerReady ? 'Commands run in a disposable offline copy. Their output returns here.' : 'This worker has not reported a verified test environment.'}
                </span>
              </label>
            </> : compute.subagents && <p className="col-span-2 text-[12px] text-muted-foreground">The chat stays on This Mac. For its first turn, subagents may receive a task and the committed project files on {compute.subagents.name}.</p>}
          </>}
        </div>

        <Field label="Model or mode">
          <EngineGroup offers={offers} choice={choice} onChoose={setChosen} />
          <AnimatePresence initial={false}>
            {choice.kind === 'pi' ? <Custom key="custom" models={customModels} choice={choice} onChoose={setChosen} /> : null}
            {choice.kind === 'claude' ? <ClaudeOptions key="claude" choice={choice} onChoose={setChosen} /> : null}
            {choice.kind === 'autoresearch' && autoresearchOffer ? (
              <AutoresearchOptions key="autoresearch" offer={autoresearchOffer} choice={choice} onChoose={setChosen} goal={prompt ? null : goal} onGoal={setGoal} form={form} />
            ) : null}
          </AnimatePresence>
          {engine?.kind === 'claude' && (
            <p className="mt-1 text-[13px] text-muted-foreground">Claude Code uses your subscription and can read files, edit them, and run commands without asking.</p>
          )}
          {autoresearch && (
            <p className="mt-1 text-[13px] text-muted-foreground">It loops on its own until you pause it: it edits, commits and reverts in this folder, and runs its benchmark and checks.</p>
          )}
        </Field>
      </div>

      <footer className="flex items-center gap-3 border-t border-border px-7 py-4">
        <p role={problem ? 'alert' : undefined} className={cn('min-w-0 flex-1 text-[12px] leading-snug', problem || !connected ? 'text-bad-fg' : 'text-muted-foreground')}>
          {status ?? (
            <span className="flex items-center gap-1.5">
              <Kbd>Tab</Kbd> tier <Kbd>↑</Kbd> folder <Kbd>↵</Kbd> start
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
          onClick={() => void start()}
        >
          {needsWorker ? 'Choose a worker' : busy ? `Starting on ${destination}…` : `${engine?.kind === 'claude' ? 'Start Claude Code' : autoresearch ? 'Start Autoresearch' : 'Start'} on ${destination}${childDestination}`}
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

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <span className="eyebrow flex items-baseline gap-2">{label}</span>
      {children}
    </div>
  )
}

/** What a choice is called inside the group, so the selected row can be found again. Autoresearch is one row, whatever its tier. */
const keyOf = (choice: EngineChoice | EngineOffer) => (choice.kind === 'tier' ? `tier:${choice.tier}` : choice.kind)

/** Which way an arrow key moves along a radio group: one on, one back, or not at all. */
function stepOf(key: string): number {
  if (key === 'ArrowDown' || key === 'ArrowRight') return 1
  if (key === 'ArrowUp' || key === 'ArrowLeft') return -1
  return 0
}

/** Arrow keys move along a radio group's buttons and choose, as Pi's own pickers do. */
function moveIn(event: KeyboardEvent<HTMLElement>, count: number, at: number, choose: (index: number) => void) {
  const delta = stepOf(event.key)
  if (!delta || event.metaKey || event.ctrlKey || event.altKey) return
  event.preventDefault()
  const group = event.currentTarget
  const next = Math.min(count - 1, Math.max(0, at + delta))
  if (next === at) return
  choose(next)
  requestAnimationFrame(() => group.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus())
}

const CLAUDE_LINE = 'Spends the Claude subscription, and never asks before it acts.'

/** The line under an offer's name: a tier's model and thinking, what Claude Code costs, what Custom reaches, or what Autoresearch does. */
function offerDetail(offer: EngineOffer): string {
  if (offer.kind === 'tier') return offer.effort ? `${offer.model} · ${offer.effort}` : offer.model
  if (offer.kind === 'claude') return CLAUDE_LINE
  if (offer.kind === 'autoresearch') return 'pi-autoresearch on a tier: try an idea, measure it, keep what helps, revert what does not'
  return 'Any model Pi can reach, with its own thinking'
}

/** A select that sits beside a text field reads as one: the same height, edge and ground. */
const FIELD_SELECT = 'rounded-full border-[1.5px] bg-background px-3.5 text-[14px] data-[size=default]:h-9 dark:bg-background dark:hover:bg-background'

/** One group for what it runs on: the four tiers with their models, Claude Code while it is installed, and Custom. */
function EngineGroup({ offers, choice, onChoose }: { offers: readonly EngineOffer[]; choice: EngineChoice; onChoose: (choice: EngineChoice) => void }) {
  const still = useStill()
  const at = Math.max(0, offers.findIndex((offer) => keyOf(offer) === keyOf(choice)))

  const pick = (offer: EngineOffer) => {
    if (offer.kind === 'tier') onChoose({ kind: 'tier', tier: offer.tier })
    // Claude Code keeps the model and effort already chosen, or starts on what the last Claude hobkin used.
    else if (offer.kind === 'claude') onChoose(choice.kind === 'claude' ? choice : { kind: 'claude' })
    // Autoresearch keeps its tier, or starts on the tier already chosen, else Mid.
    else if (offer.kind === 'autoresearch') onChoose(choice.kind === 'autoresearch' ? choice : { kind: 'autoresearch', tier: choice.kind === 'tier' ? choice.tier : 'mid' })
    // Custom keeps the model and thinking already chosen, or starts on Pi's first model.
    else if (choice.kind === 'pi') onChoose(choice)
    else onChoose({ kind: 'pi', model: offer.models[0]?.id ?? null, effort: null })
  }

  return (
    <div role="radiogroup" aria-label="Model or mode" className="grid gap-1 sm:grid-cols-2" onKeyDown={(event) => moveIn(event, offers.length, at, (index) => pick(offers[index]!))}>
      {offers.map((offer, index) => {
        const selected = index === at
        return (
          <button
            key={keyOf(offer)}
            type="button"
            role="radio"
            aria-checked={selected}
            tabIndex={selected ? 0 : -1}
            onClick={() => pick(offer)}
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

/**
 * Autoresearch: its tier, each with the Pi model and thinking it runs on, and its goal. With a prompt carried from the
 * editor, that prompt is the goal and there is no field (`goal` null). The goal takes the keyboard when it appears, unless
 * the user has moved it inside the form.
 */
function AutoresearchOptions({ offer, choice, onChoose, goal, onGoal, form }: {
  offer: AutoresearchOffer
  choice: Extract<EngineChoice, { kind: 'autoresearch' }>
  onChoose: (choice: EngineChoice) => void
  goal: string | null
  onGoal: (goal: string) => void
  form: RefObject<HTMLFormElement | null>
}) {
  const still = useStill()
  const field = useRef<HTMLInputElement | null>(null)
  const at = Math.max(0, TIER_IDS.indexOf(choice.tier))
  useEffect(() => {
    if (startTakesKeyboard(document.activeElement, form.current)) field.current?.focus()
  }, [form])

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
      {goal === null ? null : (
        <input
          ref={field}
          aria-label="What to optimize"
          value={goal}
          maxLength={2000}
          onChange={(event) => onGoal(event.target.value)}
          placeholder="What to optimize, such as unit test runtime, monitor correctness"
          className={cn('h-9 w-full border-input outline-none placeholder:text-muted-foreground focus-visible:border-ring', FIELD_SELECT)}
        />
      )}
    </motion.div>
  )
}

/** How the model list names a model: its name, then who serves it. */
const modelLabel = ({ name, provider }: ModelChoice) => `${name} · ${provider}`

/** Custom: any model Pi can reach now, and one of that model's own thinking levels. */
function Custom({ models, choice, onChoose }: { models: readonly ModelChoice[]; choice: Extract<EngineChoice, { kind: 'pi' }>; onChoose: (choice: EngineChoice) => void }) {
  const still = useStill()
  const model = models.find(({ id }) => id === choice.model)
  const efforts = model?.efforts ?? []
  // The level it will run at: the one chosen, or that model's nearest.
  const engine = engineOf(choice, models)
  const level = engine?.kind === 'pi' ? engine.effort : null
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
        onValueChange={(value) => value && onChoose({ kind: 'pi', model: String(value), effort: choice.effort })}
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
                {option}
              </button>
            )
          })}
        </div>
      ) : model ? (
        <span className="text-[12px] text-muted-foreground">This model does not think.</span>
      ) : null}
    </motion.div>
  )
}
