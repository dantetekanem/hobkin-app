import { execFile } from 'node:child_process'
import { parseLauncherModels, type LauncherModel } from 'hobkin/src/cli/launcher.mjs'
import { scrubText } from '#shared/integrations/redact.ts'
import type { ModelChoice, ModelsState, ProviderAccess } from '#shared/protocol/models.ts'
import { Unavailable } from './commands.ts'
import type { ModelAccess } from './model-access.ts'
import { loadPiAi, type PiModel } from './pi.ts'

/**
 * The launcher named in Hobkin's `config.json`, as Hobkin's own `hobkin setup` check treats it (its
 * `src/cli/launcher.mjs`, `src/cli/setup.mjs`): a command that starts Pi, so a Pi that company tooling wraps. Pi inside
 * this process never sees the providers or credentials the launcher brings, so the launcher is asked for its models,
 * with `--no-approve --list-models`, and counts as one connected account.
 */
export interface Launcher {
  command: string[]
  env?: Record<string, string>
  managedExtensions?: boolean
}

/** The id of the one account the launcher makes. */
export const LAUNCHER_ACCOUNT = 'launcher'

const ASK_MS = 15_000
/** How long an answer is kept before the launcher is asked again. */
export const LAUNCHER_KEEP_MS = 5 * 60_000

/** Every thinking level the picker knows, lowest first. Pi brings a level down to what a model has. */
const THINKING = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

export { parseLauncherModels, type LauncherModel }

export type LauncherRun = (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => Promise<{ text: string }>

export const runLauncher: LauncherRun = (file, args, env) =>
  new Promise((resolve, reject) => {
    execFile(file, [...args], { timeout: ASK_MS, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8', env }, (error, stdout, stderr) => {
      // What the command printed says why it failed better than the error's own words.
      if (error) reject(Error(lastLines(stderr.trim() ? stderr : stdout) || error.message))
      // Pi prints its table on stdout, and some launchers print it on stderr.
      else resolve({ text: stdout.trim() ? stdout : stderr })
    })
  })

const SHOWN_LINES = 6

/** The last lines a program printed, with anything shaped like a secret hidden. */
function lastLines(printed: string): string {
  const lines = printed.split('\n').map((line) => line.trimEnd()).filter(Boolean)
  return scrubText(lines.slice(-SHOWN_LINES).join('\n'))
}

/** Asks a launcher for its models. Throws, with what it printed, when it fails or lists none. */
export async function listLauncher({ command, env = {} }: Launcher, run: LauncherRun = runLauncher): Promise<LauncherModel[]> {
  const [file, ...rest] = command
  if (!file) throw Error('The launcher has no command.')
  const { text } = await run(file, [...rest, '--no-approve', '--list-models'], { ...process.env, ...env })
  const models = parseLauncherModels(text)
  if (!models.length) throw Error(lastLines(text) || 'It printed nothing.')
  return models
}

export interface LauncherAnswer {
  /** The one connected account the launcher makes, named by its command. */
  account: ProviderAccess
  models: ModelChoice[]
}

export interface LauncherModelsOptions {
  /** The launcher in the home's config now, read each time so a change is seen. Undefined when it names none. */
  launcher: () => Launcher | undefined | Promise<Launcher | undefined>
  run?: LauncherRun
  now?: () => number
}

/** Asks the launcher for its models, and keeps the answer five minutes, or until the launcher in the config changes. */
export class LauncherModels {
  private kept: { key: string; at: number; answer: Promise<LauncherAnswer | null> } | null = null
  private readonly run: LauncherRun
  private readonly now: () => number

  private readonly options: LauncherModelsOptions

  constructor(options: LauncherModelsOptions) {
    this.options = options
    this.run = options.run ?? runLauncher
    this.now = options.now ?? Date.now
  }

  /** The launcher's account and models, or null when the config names none, or it lists no model or could not be asked. */
  async list(): Promise<LauncherAnswer | null> {
    let launcher: Launcher | undefined
    try {
      launcher = await this.options.launcher()
    } catch {
      return null
    }
    if (!launcher) return null
    const key = JSON.stringify(launcher)
    const kept = this.kept
    if (kept && kept.key === key && this.now() - kept.at < LAUNCHER_KEEP_MS) return kept.answer
    const answer = this.ask(launcher)
    this.kept = { key, at: this.now(), answer }
    // Share the pending request, but never make a failed check stick for five minutes.
    void answer.then(found => { if (!found && this.kept?.answer === answer) this.kept = null })
    return answer
  }

  /** Asks the launcher again at once, not waiting out the kept answer. `added` is what the new answer lists that the kept one did not. */
  async refresh(): Promise<{ answer: LauncherAnswer | null; added: string[] }> {
    const before = await this.kept?.answer.catch(() => null)
    this.kept = null
    const answer = await this.list()
    const known = new Set((before?.models ?? []).map(({ provider, id }) => `${provider}/${id}`))
    return { answer, added: (answer?.models ?? []).map(({ provider, id }) => `${provider}/${id}`).filter((id) => !known.has(id)) }
  }

  /** Admission already paid for this listing. The first refresh must not start the company command again. */
  remember(launcher: Launcher, models: LauncherModel[]): void {
    this.kept = { key: JSON.stringify(launcher), at: this.now(), answer: Promise.resolve(answerOf(launcher, models)) }
  }

  private async ask(launcher: Launcher): Promise<LauncherAnswer | null> {
    try {
      return answerOf(launcher, await listLauncher(launcher, this.run))
    } catch {
      return null
    }
  }
}

function answerOf(launcher: Launcher, models: LauncherModel[]): LauncherAnswer {
  return {
    account: { id: LAUNCHER_ACCOUNT, name: launcher.command.join(' '), connected: true, connectedBy: 'launcher' },
    models: models.map(({ provider, id, thinks, contextWindow }) => ({ id, provider, accountId: LAUNCHER_ACCOUNT, name: id, thinking: thinks ? THINKING : ['off'], contextWindow })),
  }
}

/**
 * --list-models gives only yes/no for thinking, and table order is not the launcher's default.
 * Reuse the model from the already-open session, but only if this command still lists that exact
 * provider and id. Don't change the shared listing or expose any extra fields from the RPC model.
 */
export async function launcherDefaults(state: ModelsState, active: PiModel): Promise<ModelsState> {
  const row = state.models.find(m => m.accountId === LAUNCHER_ACCOUNT && m.provider === active.provider && m.id === active.id)
  if (!row) return state
  const thinking = typeof active.reasoning === 'boolean' ? (await loadPiAi()).getSupportedThinkingLevels(active) : row.thinking
  return {
    providers: state.providers.map(p => p.id === LAUNCHER_ACCOUNT ? { ...p, defaultModel: row.id } : p),
    // A single launcher may serve two providers with the same bare model id.
    models: [{ ...row, thinking }, ...state.models.filter(m => m !== row)],
  }
}

/** A launcher owns the entire catalog and its credentials. Never open or mix in the personal SDK. */
export function launcherAccess(source: LauncherModels | 'blocked' | 'missing'): ModelAccess {
  const launcher = typeof source === 'string' ? undefined : source
  const state = (found?: LauncherAnswer | null): ModelsState => ({
    providers: found ? [found.account] : [], models: found?.models ?? [],
    ...(source === 'missing' ? { piMissing: true } : {}),
  })
  const managed = async (): Promise<never> => {
    throw new Unavailable(launcher ? 'This launcher manages its own sign-in.' : 'Check your Pi command in setup first.')
  }
  return {
    list: async () => state(await launcher?.list()),
    update: async () => {
      const updated = await launcher?.refresh()
      return { ...state(updated?.answer), added: updated?.added ?? [], errors: [] }
    },
    login: managed, logout: managed, storeKeyCommand: managed, hasStoredCredential: async () => false,
  }
}
