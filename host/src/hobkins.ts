import { realpathSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { experimentCheckout, experimentRequest } from 'hobkin/src/cli/experiment-handoff.mjs'
import { experimentGoal } from 'hobkin/src/cli/experiment-start-contract.mjs'
import { readTiers } from 'hobkin/src/cli/settings.mjs'
import { readProjects } from 'hobkin/src/cli/work/store.mjs'
import type { DurableHobkins, HobkinCreation } from 'hobkin/src/cli/application.mjs'
import type { CommandArgs, CommandName, CommandResults } from '#shared/commands/registry.ts'
import type { AntigravityModelOption } from '#shared/protocol/antigravity.ts'
import { HOBKIN_MESSAGE_MAX, isLocalPiChat, type HobkinAntigravityEffort, type HobkinBrief } from '#shared/protocol/hobkins.ts'
import { splitScreenDictationBlocks } from '#shared/protocol/screen-dictation.ts'
import { appendScreenDictationContext } from './voice/screen-capture.ts'
import type { ModelsState } from '#shared/protocol/models.ts'
import { antigravityChange, antigravityEngineWords, normalizeAntigravityModel, type AntigravityTiers } from '#shared/tiers/antigravity.ts'
import { effortsOf } from '#shared/tiers/from-pi.ts'
import { clampEffort } from '#shared/tiers/tiers.ts'
import { claudeChange, claudeEngineWords, type ClaudeTiers } from '#shared/tiers/claude-code.ts'
import { imageContents, type AgentImages } from './attachments.ts'
import { Unavailable, type HostHandlers } from './commands.ts'
import { changeFrom } from './model-name.ts'
import { rasterImage } from './message-images.ts'

/**
 * The durable Hobkins' commands (034-durable-hobkins), passed to Hobkin's runtime as they are. The window starts,
 * talks to and ends them. Hobkin may read, list and message them (`hobkin: true` on `hobkin.read`, `hobkin.list` and
 * `hobkin.tell`): a message through its `client` tool is the main Hobkin's, never the user's. The runtime keeps the
 * conversations and starts each turn as a run, so this checks only what the host knows: the folder and what can run.
 */

export interface HobkinsSeat {
  /** Only the live host serving the user's own home can authorize remote work. */
  externalCompute?: boolean
  /** Data directory of this live home's project registry. */
  data?: () => string
  /** Hobkin's application. Throws, with the reason, while Hobkin is not open in this host. */
  app: () => { hobkins?: DurableHobkins }
  /** Why Claude Code cannot run now, in plain words, or null when it can. */
  claudeMissing: () => Promise<string | null>
  /** Why Antigravity CLI cannot run now, in plain words, or null when it can. */
  antigravityMissing?: () => Promise<string | null>
  /** Live models reported by Antigravity CLI, for `/model` matching and display labels. */
  antigravityModels?: () => Promise<readonly AntigravityModelOption[]>
  /** Called when a durable Hobkin ends so warm external sessions (e.g. `KeptAcpSessions`) close cleanly. */
  onEnd?: (sessionFile: string) => void
  /** Why Pi cannot run this model at this thinking level now, or null when it can. */
  modelProblem: (model: string, effort: string) => Promise<string | null> | string | null
  /** Why Pi would not run pi-autoresearch in this folder, in plain words, or null when it would (080-autoresearch). */
  autoresearchMissing?: (cwd: string) => Promise<string | null>
  /** The current, file-backed CLI routing overrides for tier launches. */
  tierOverrides?: () => { claude: ClaudeTiers; antigravity: AntigravityTiers }
  /** The models Pi can use now, read again, or null while it has not listed them. */
  models?: () => Promise<ModelsState | null>
  /** The user's home folder, for a folder that starts with ~. */
  home?: string
  /** The images attached to the messages being written. Without them a message can only be words. */
  images?: AgentImages
  /** Reads or generates a cached two-line brief for a durable Hobkin (`agent-briefs.ts`). */
  brief?: (id: string, again?: boolean) => Promise<HobkinBrief | null>
}

type Names = Extract<CommandName, `hobkin.${string}`>
type HobkinHandlers = Pick<HostHandlers, Exclude<Names, 'hobkin.start' | 'hobkin.say'>> & {
  'hobkin.say': (args: CommandArgs<'hobkin.say'>, connected?: () => boolean) => Promise<CommandResults['hobkin.say']>
  'hobkin.start': (args: CommandArgs<'hobkin.start'>, onCreated?: (creation: HobkinCreation) => void) => Promise<CommandResults['hobkin.start']>
}

const OLD_RUNTIME = 'This Hobkin does not have durable Hobkins yet. Restart the app to load them.'
const NO_MESSAGES = 'This Hobkin cannot pass messages between Hobkins yet. Restart the app to load them.'
const TIER_ROUTE_CHANGED = "This tier's harness, model, or effort changed while the launch sheet was open. Refresh the tier choices and try again. Nothing started."

const PERSISTENT_LOCAL = 'Persistent is only available in local Pi chats, without external compute.'
const PERSISTENT_MODEL = 'Persistent requires GPT-6.3 Astra through OpenAI or ChatGPT Codex.'

function catalogChoice(models: ModelsState | null, model: string | undefined) {
  return models?.models.find((choice) => `${choice.provider}/${choice.id}` === model)
}

/** Ends one, and closes what the host kept open for it. False when it was to end only an idle one, and it works. */
export async function endHobkin(hobkins: DurableHobkins, id: string, { data, onEnd }: Pick<HobkinsSeat, 'data' | 'onEnd'>, how: { idle?: boolean; signal?: AbortSignal } = {}): Promise<boolean> {
  const { ok } = await hobkins.end(id, how)
  if (ok && onEnd && data) onEnd(join(data(), 'hobkins', `${id}.jsonl`))
  return ok
}

export function hobkinHandlers({ app, data, externalCompute = false, claudeMissing, antigravityMissing, antigravityModels, onEnd, modelProblem, autoresearchMissing, tierOverrides, models, home = homedir(), images: attached, brief }: HobkinsSeat): HobkinHandlers {
  const durable = (): DurableHobkins => {
    const hobkins = app().hobkins
    if (!hobkins) throw new Unavailable(OLD_RUNTIME)
    return hobkins
  }

  /** What the runtime does, with its refusals told as the command's reason. */
  const ask = async <T>(run: (hobkins: DurableHobkins) => Promise<T>): Promise<T> => {
    const hobkins = durable()
    try {
      return await run(hobkins)
    } catch (error) {
      if (error instanceof Unavailable || !(error instanceof Error)) throw error
      throw new Unavailable(error.message)
    }
  }

  /** The folder as an absolute path, or why it cannot be one. */
  const folder = (cwd: string): string => {
    const path = cwd === '~' ? home : cwd.startsWith('~/') ? join(home, cwd.slice(2)) : cwd
    if (!isAbsolute(path)) throw new Unavailable('The folder must be a full path, such as ~/Projects/app.')
    let isFolder = false
    try {
      isFolder = statSync(path).isDirectory()
    } catch {
      // Not there.
    }
    if (!isFolder) throw new Unavailable(`The folder ${path} is not there.`)
    return path
  }

  const registeredFolder = (root: string, slug: string) => {
    const matches = readProjects(root).filter(project => project.slug === slug && project.state === 'chosen' && project.kind !== 'goal')
    const path = matches.length === 1 && matches[0].path
    if (!path || !isAbsolute(path)) throw new Unavailable('This must be a uniquely registered code project.')
    return realpathSync(path)
  }
  async function checkAutoresearch(root: string, project: string, cwd: string) {
    const missing = autoresearchMissing ? await autoresearchMissing(cwd) : 'This host cannot check the Autoresearch extension.'
    if (missing) throw new Unavailable(missing)
    if (registeredFolder(root, project) !== cwd) throw new Unavailable('The project folder changed. Review it again.')
  }
  async function handoffSource(hobkins: DurableHobkins, id: string, fromRun: string) {
    if (!data || !hobkins.continueInProject) throw new Unavailable('Restart the app to load project handoffs.')
    const { hobkin, turns } = await hobkins.read(id)
    const turn = turns.at(-1)
    if (hobkin.id !== id || !turn?.reply?.trim() || hobkin.state !== 'waiting' || hobkin.run || turn?.run !== fromRun || turn.n !== hobkin.turns || turn.status !== 'completed' || turn.from?.kind !== 'user') {
      throw new Unavailable('This chat no longer has that completed user turn. Nothing was sent.')
    }
    if (hobkin.cwd !== home && realpathSync(hobkin.cwd) !== realpathSync(home)) throw new Unavailable('This chat already has a project workspace.')
    return { hobkin, turn, root: data() }
  }
  async function prepareExperiment(all: DurableHobkins, { id, fromRun, project, task, worktree, checkoutPin }: CommandArgs<'hobkin.startExperiment'>) {
    if (!experimentGoal(task)) throw new Unavailable('The approved task must be bounded, ordinary text.')
    const { hobkin, turn, root } = await handoffSource(all, id, fromRun)
    if (hobkin.mode !== 'autoresearch' || hobkin.machine || hobkin.subagentMachine || hobkin.projectSessionTurn || hobkin.engine?.kind === 'claude' || hobkin.engine?.kind === 'antigravity') {
      throw new Unavailable('Only a local Home Autoresearch conversation can start this experiment.')
    }
    const proposal = experimentRequest(turn.reply)
    if (proposal?.worktree && (proposal.project !== project || (worktree && realpathSync(worktree) !== realpathSync(proposal.worktree)))) throw new Unavailable('The requested worktree must be selected exactly.')
    const requestedWorktree = worktree ?? proposal?.worktree
    const selected = { project, ...(requestedWorktree ? { worktree: requestedWorktree } : {}) }
    const { cwd, revision, pin: actualPin } = experimentCheckout(root, home, selected)
    const sourcePin = (h: typeof hobkin, t: typeof turn) => { const s = statSync(root); return createHash('sha256').update(JSON.stringify([realpathSync(root),s.dev,s.ino,h.id,h.createdAt,h.cwd,h.engine,h.mode,h.turns,h.run,t.run,t.asked,t.reply,actualPin])).digest('hex') }
    const pin = sourcePin(hobkin,turn)
    if (checkoutPin && checkoutPin !== pin) throw new Unavailable('The checkout changed after preview.')
    const missing = autoresearchMissing ? await autoresearchMissing(cwd) : 'This host cannot check the Autoresearch extension.'
    if (missing) throw new Unavailable(missing)
    const latest = await handoffSource(all, id, fromRun)
    if (durable() !== all || latest.root !== root || sourcePin(latest.hobkin,latest.turn) !== pin || experimentCheckout(root, home, selected).pin !== actualPin) throw new Unavailable('The approval changed. Review the experiment again.')
    return { cwd, revision, pin, actualPin, root, ...(requestedWorktree ? { worktree: requestedWorktree } : {}) }
  }
  return {
    'hobkin.prepareExperiment': ({ id, fromRun, project, task, worktree }) => ask(async all => {
      const { cwd, revision, pin, worktree: selected } = await prepareExperiment(all, { id, fromRun, project, task, worktree })
      return { cwd, revision, pin, ...(selected ? { worktree: selected } : {}) }
    }),
    'hobkin.startExperiment': (args) => ask(async all => {
      const { id, fromRun, project, task } = args
      const { cwd, revision, actualPin, root, worktree } = await prepareExperiment(all, args)
      const assertCurrent = () => { if (durable() !== all || data?.() !== root) throw new Unavailable('The active Hobkin home changed.') }
      const started = await all.continueInProject!(id, { fromRun, cwd, revision, task, experiment: { project, ...(worktree ? { worktree } : {}), pin: actualPin }, assertCurrent })
      return { ...started, cwd }
    }),
    'hobkin.handoffAntigravity': async ({ id, fromRun, model, effort }) => {
      const hobkins = durable()
      if (!hobkins.handoffToAntigravity) throw new Unavailable('Restart the app to load Antigravity handoffs.')
      const missing = antigravityMissing ? await antigravityMissing() : null
      if (missing) throw new Unavailable(missing)
      const liveAgyModels = (await antigravityModels?.().catch(() => [])) ?? []
      let chosenModel = model
      let chosenEffort = effort
      if (chosenModel === undefined || chosenEffort === undefined) {
        const { turns } = await ask((all) => all.read(id))
        const offer = turns.at(-1)?.run === fromRun ? turns.at(-1)?.antigravityHandoff : undefined
        if (offer) {
          chosenModel ??= offer.model
          chosenEffort ??= offer.effort
        }
      }
      if (chosenModel && chosenModel !== 'default' && liveAgyModels.length > 0) {
        const normalized = normalizeAntigravityModel(chosenModel, liveAgyModels)
        const match = liveAgyModels.find((item) => item.id === normalized)
        if (match) {
          chosenModel = match.id
          if (chosenEffort && chosenEffort !== 'default' && (match.efforts.length === 0 || !match.efforts.includes(chosenEffort))) {
            chosenEffort = 'default'
          }
        } else {
          chosenModel = 'default'
          chosenEffort = 'default'
        }
      }
      const handed = await ask((all) => all.handoffToAntigravity!(id, {
        fromRun,
        ...(chosenModel === undefined ? {} : { model: chosenModel }),
        ...(chosenEffort === undefined ? {} : { effort: chosenEffort }),
      }))
      return {
        id: handed.id,
        run: handed.run,
        engine: {
          kind: 'antigravity' as const,
          ...(handed.engine.model === undefined ? {} : { model: handed.engine.model }),
          ...(handed.engine.effort === undefined ? {} : { effort: handed.engine.effort as HobkinAntigravityEffort }),
        },
      }
    },
    'hobkin.prepareAutoresearch': async ({ project }) => {
      if (!project) {
        if (!durable().continueInProject) throw new Unavailable('Restart Hobkin to open Autoresearch as a discussion.')
        return { cwd: '~', pin: null }
      }
      if (!data) throw new Unavailable('The project registry is unavailable.')
      const root = data()
      let target: ReturnType<typeof experimentCheckout>
      try { target = experimentCheckout(root, home, { project }) } catch { throw new Unavailable('Autoresearch project unavailable: choose an eligible registered code checkout.') }
      const missing = autoresearchMissing ? await autoresearchMissing(target.cwd) : 'The host cannot check the extension.'
      if (missing) throw new Unavailable(`Autoresearch extension unavailable: ${missing}`)
      try { if (data() !== root || experimentCheckout(root, home, { project }).pin !== target.pin) throw new Error() } catch { throw new Unavailable('Autoresearch project unavailable: the checkout changed. Prepare again.') }
      return { cwd: target.cwd, pin: target.pin }
    },
    'hobkin.start': async ({ text, cwd, engine, title, selectedTier, mode, machine, subagentMachine, workspace, autoresearchProject }, onCreated) => {
      const hobkins = durable()
      if (selectedTier !== undefined && !hobkins.change) throw new Unavailable('This Hobkin cannot save the launch selection yet. Restart the app to load it.')
      if (mode !== 'autoresearch' && tierOverrides) {
        const tier = engine.kind === 'tier'
          ? engine.tier
          : selectedTier !== undefined && selectedTier !== null && (engine.kind === 'claude' || engine.kind === 'antigravity')
            ? selectedTier
            : null
        if (tier) {
          const { claude, antigravity } = tierOverrides()
          const claudeChoice = claude[tier]
          const antigravityChoice = antigravity[tier]
          const current = claudeChoice
            ? { kind: 'claude' as const, model: claudeChoice.model, effort: claudeChoice.effort }
            : antigravityChoice
              ? { kind: 'antigravity' as const, model: antigravityChoice.model, effort: antigravityChoice.effort }
              : null
          if (engine.kind === 'tier') {
            if (current) throw new Unavailable(TIER_ROUTE_CHANGED)
          } else {
            const matching = current?.kind === 'claude' && engine.kind === 'claude'
              ? current.model === (engine.model ?? 'default') && current.effort === (engine.effort ?? 'default')
              : current?.kind === 'antigravity' && engine.kind === 'antigravity'
                ? current.model === (engine.model ?? 'default') && current.effort === (engine.effort ?? 'default')
                : false
            if (!matching) throw new Unavailable(TIER_ROUTE_CHANGED)
          }
        }
      }
      if (workspace !== undefined && (!workspace || !externalCompute || !machine || subagentMachine || mode || engine.kind === 'claude' || engine.kind === 'antigravity'
        || (workspace.source === 'empty' && cwd !== '~') || !hobkins.startWorkspaceOnCompute)) {
        throw new Unavailable('This host cannot start the selected worker workspace. Nothing started.')
      }
      const path = workspace?.source === 'empty' ? home : folder(cwd)
      if (engine.kind === 'claude') {
        const missing = await claudeMissing()
        if (missing) throw new Unavailable(missing)
      }
      if (engine.kind === 'antigravity' && !machine) {
        const missing = antigravityMissing ? await antigravityMissing() : null
        if (missing) throw new Unavailable(missing)
      }
      if (engine.kind === 'pi' && engine.effort === 'persistent') {
        if (mode || machine || subagentMachine || workspace || selectedTier) throw new Unavailable(PERSISTENT_LOCAL)
        if (!catalogChoice((await models?.()) ?? null, engine.model)?.persistent) throw new Unavailable(PERSISTENT_MODEL)
      } else if (!machine && engine.kind === 'pi') {
        const problem = await modelProblem(engine.model, engine.effort)
        if (problem) throw new Unavailable(problem)
      }
      if (!machine && engine.kind === 'tier' && engine.effort && data) {
        try {
          const tier = readTiers(data()).tiers[engine.tier]
          if (tier?.model) {
            const problem = await modelProblem(tier.model, engine.effort)
            if (problem) throw new Unavailable(problem)
          }
        } catch (error) {
          if (error instanceof Unavailable) throw error
        }
      }
      // Without the extension `/autoresearch` would reach the model as words, so it is refused before anything starts.
      if (mode === 'autoresearch') {
        if (machine || subagentMachine || workspace || engine.kind === 'claude' || engine.kind === 'antigravity') throw new Unavailable('Autoresearch requires local Pi.')
        if (autoresearchProject) {
          if (!data) throw new Unavailable('Project registry is unavailable.')
          const target = experimentCheckout(data(), home, { project: autoresearchProject.project })
          if (target.cwd !== path || target.pin !== autoresearchProject.pin) throw new Unavailable('The approved checkout changed. Prepare again.')
          await checkAutoresearch(data(), autoresearchProject.project, path)
          if (experimentCheckout(data(), home, { project: autoresearchProject.project }).pin !== target.pin) throw new Unavailable('The checkout changed. Prepare again.')
        } else if (path === home || realpathSync(path) === realpathSync(home)) {
          if (!hobkins.continueInProject) throw new Unavailable('Restart Hobkin to open Autoresearch as a conversation. Nothing started.')
        } else {
          const missing = autoresearchMissing ? await autoresearchMissing(path) : 'This host cannot check the Autoresearch extension.'
          if (missing) throw new Unavailable(missing)
        }
      }
      // Preserve the explicit Home choice until native admission. Never infer it from a bad project path.
      const options = { cwd: machine && engine.kind === 'antigravity' && cwd === '~' ? '~' : path, engine, ...(text === undefined ? {} : { text }), ...(title === undefined ? {} : { title }) }
      const started = await ask(all => {
        if (workspace && machine) return all.startWorkspaceOnCompute!({ ...options, machine, workspace })
        if (!machine && !subagentMachine) {
          const local = { ...options, ...(mode ? { mode } : {}) }
          return onCreated ? all.start(local, onCreated) : all.start(local)
        }
        if (!externalCompute || !all.startOnCompute) throw new Unavailable('This host cannot launch on an external worker. Nothing started.')
        return all.startOnCompute({ ...options, ...(machine ? { machine } : {}), ...(subagentMachine ? { subagentMachine } : {}) })
      })
      if (selectedTier === undefined) return started
      try {
        await hobkins.change!((records) => {
          const saved = records[started.id]?.engine
          if ((saved?.kind === 'claude' || saved?.kind === 'antigravity') && selectedTier !== null) saved.tier = selectedTier
          else if (saved?.kind === 'pi' && selectedTier === null) saved.tier = null
          else throw new Error('The created Hobkin no longer has the selected engine.')
        })
      } catch (error) {
        // The Hobkin already exists. Return its receipt so the caller never launches a duplicate.
        return { ...started, warning: `The Hobkin started, but its launch selection could not be saved: ${error instanceof Error ? error.message : String(error)}` }
      }
      return started
    },
    'hobkin.say': ({ id, text, images = [], screenCaptures = [], noteId, sentAt, queue, expectedWorker }, connected) => ask(async (hobkins) => {
      // The images attached for it go with the words, and a message of pictures alone gets Hobkin's own words.
      const pictures = images.length ? { images: imageContents(attached, images) } : {}
      const baseWords = text?.trim() ? text : pictures.images ? attached?.wordsAlone() ?? '' : ''
      const withCaptures = appendScreenDictationContext(baseWords, screenCaptures, undefined, { maxChars: HOBKIN_MESSAGE_MAX, maxBytes: 65536 })
      const words = withCaptures.text
      if (!words.trim()) throw Error('A message needs words, an image, or a screen capture.')
      if (expectedWorker && (!externalCompute || !hobkins.sayOnCompute)) throw new Unavailable('This host cannot send this turn to the selected worker. Nothing was sent.')
      const args = {
        text: words,
        ...(connected ? { connected } : {}),
        ...pictures,
        ...(noteId === undefined ? {} : { noteId }),
        ...(sentAt === undefined ? {} : { sentAt }),
        ...(queue === undefined ? {} : { queue }),
      }
      const said = expectedWorker ? await hobkins.sayOnCompute!(id, args, expectedWorker) : await hobkins.say(id, args)
      // The Hobkin has them now, so they leave the draft.
      if (images.length) attached?.given(images)
      return said
    }),
    'hobkin.subagent': ({ id, run, ...target }) => ask(hobkins => {
      if (!hobkins.subagent) throw new Unavailable('Restart the app to load subagent controls.')
      return hobkins.subagent(id, run, target)
    }),
    'hobkin.reopen': ({ id }) => ask(hobkins => {
      if (!hobkins.reopen) throw new Unavailable('Restart the app to continue conversations from History.')
      return hobkins.reopen(id)
    }),
    'hobkin.end': ({ id }) => ask(async (hobkins) => {
      await endHobkin(hobkins, id, { data, onEnd })
      return { ok: true }
    }),
    'hobkin.dequeue': ({ id }) => ask(async (hobkins) => {
      if (!hobkins.takeBack) throw new Unavailable('This Hobkin cannot take messages back from a Hobkin yet. Restart the app to load it.')
      const taken = await hobkins.takeBack(id)
      return {
        unsent: taken.unsent.map(entry => ({ ...entry, text: splitScreenDictationBlocks(entry.text).text })),
      }
    }),
    'hobkin.rename': ({ id, title }) => ask((hobkins) => hobkins.rename(id, title)),
    'hobkin.seen': ({ id }) => ask((hobkins) => hobkins.seen(id)),
    'hobkin.change': async ({ id, model, effort }) => {
      const hobkins = durable()
      if (!hobkins.changeEngine) throw new Unavailable("This Hobkin cannot change a Hobkin's model yet. Restart the app to load it.")
      // One on Claude Code moves among Claude Code's own (079-claude-code-commands). A level alone is checked against
      // the model the Hobkin runs on now, when it has one of its own.
      const { hobkin } = await ask((all) => all.read(id))
      const { engine } = hobkin
      if (effort === 'persistent' && !isLocalPiChat(hobkin)) throw new Unavailable(PERSISTENT_LOCAL)
      const liveAgyModels = engine.kind === 'antigravity' ? (await antigravityModels?.().catch(() => [])) ?? [] : []
      const piModels = engine.kind === 'pi' || engine.kind === 'tier' ? (await models?.()) ?? null : null
      const asked =
        engine.kind === 'claude'
          ? claudeChange({ model, effort })
          : engine.kind === 'antigravity'
            ? antigravityChange({ model, effort }, liveAgyModels)
            : changeFrom(piModels, { model, effort: effort === 'persistent' ? undefined : effort }, engine.kind === 'pi' ? engine.model : null)
      if ('problem' in asked) throw new Unavailable(asked.problem)
      if (effort === 'persistent') {
        // Changing a tier chat saves its resolved model on this chat alone. The runtime checks the
        // actual model in flight before saving, even if the tier changed since the picker opened.
        const target = asked.change.model ?? (engine.kind === 'tier' ? hobkins.binding?.(engine).model : engine.model)
        if (!target || !catalogChoice(piModels, target)?.persistent) throw new Unavailable(PERSISTENT_MODEL)
        asked.change.effort = effort
      } else if (engine.kind === 'pi' && engine.effort === 'persistent' && asked.change.model && asked.change.model !== engine.model && effort === undefined) {
        const efforts = effortsOf(catalogChoice(piModels, asked.change.model)?.thinking ?? [])
        asked.change.effort = efforts.length ? clampEffort({ efforts }, 'medium') : 'off'
      }
      const { engine: saved, turn } = await ask((all) => all.changeEngine!(id, asked.change))
      const now =
        saved.kind === 'claude'
          ? claudeEngineWords(saved)
          : saved.kind === 'antigravity'
            ? antigravityEngineWords(saved, liveAgyModels)
            : `${saved.model} at ${saved.effort}`
      if (!turn) return { message: `It will work on ${now} from its next turn.` }
      if (turn.took) return { message: `It works on ${now} from its next step, and its later turns keep it.` }
      return { message: `Its turn ended before it took the change. It will work on ${now} from its next turn.` }
    },
    'hobkin.shown': async ({ id }) => {
      const hobkins = app().hobkins
      // A runtime from before has nothing to start, so the page is still welcome.
      if (!hobkins?.pageShown) return { ok: true }
      return ask((all) => all.pageShown!(id))
    },
    'hobkin.read': ({ id }) => ask((hobkins) => hobkins.read(id)),
    'hobkin.brief': ({ id, again = false }) => (brief ? brief(id, again) : Promise.resolve(null)),
    'hobkin.image': ({ id, run, row, ordinal }) => ask(async (hobkins) => rasterImage(await hobkins.image?.(id, run, row, ordinal))),
    'hobkin.list': () => ask((hobkins) => {
      if (!hobkins.reach) throw new Unavailable(NO_MESSAGES)
      return hobkins.reach()
    }),
    'hobkin.tell': ({ id, text }) => ask((hobkins) => {
      if (!hobkins.tell) throw new Unavailable(NO_MESSAGES)
      return hobkins.tell(id, { text })
    }),
  }
}
