import { Unavailable } from './commands.ts'
import { piVersionPasses } from '#shared/protocol/setup.ts'
import { listLauncher, runLauncher, type Launcher, type LauncherModel, type LauncherRun } from './launcher-models.ts'

/**
 * Setup accepts an optional company command to start Pi, regardless of whose Mac it is (025-onboarding). It is
 * kept as the `launcher` in the hobkin config only after it has listed models, the way hobkin's own setup check asks.
 */

/** Words as a shell reads them: split on spaces, with single or double quotes keeping a word whole. */
export function splitCommand(text: string): string[] {
  const words: string[] = []
  let word = ''
  let quote: string | null = null
  let started = false
  for (const char of text.trim()) {
    if (quote) {
      if (char === quote) quote = null
      else word += char
    } else if (char === '"' || char === "'") {
      quote = char
      started = true
    } else if (/\s/.test(char)) {
      if (started || word) words.push(word)
      word = ''
      started = false
    } else word += char
  }
  if (quote) throw new Unavailable('The command has a quote that is never closed.')
  if (started || word) words.push(word)
  return words
}

export interface VerifiedLauncher {
  launcher: Launcher
  version: string
  models: LauncherModel[]
}

export async function launcherVersion({ command, env }: Launcher, run: LauncherRun): Promise<string> {
  const [file, ...args] = command
  const { text } = await run(file!, [...args, '--version'], { ...process.env, ...env })
  const version = text.match(/\d+\.\d+\.\d+\S*/)?.[0]
  if (!version || !piVersionPasses(version)) throw Error('No supported Pi version found.')
  return version
}

export interface UseLauncherDeps {
  run?: LauncherRun
  /** hobkin's own rule for a launcher: it throws a plain sentence for one it would refuse. */
  validate: (launcher: Launcher) => void
  /** The home's config as it is now, and its replacement, written whole through hobkin's own code. */
  read: () => Record<string, unknown>
  write: (config: Record<string, unknown>, previous: unknown) => void
  /** Starts the main conversation again, so it runs behind the launcher. */
  restart: (verified: VerifiedLauncher) => Promise<void>
}

/**
 * Tests the command by asking it for its models, and keeps it as the launcher in the config only when it lists some.
 * A command that lists none is refused with what it printed. Replace only the launcher the user saw.
 */
export async function useLauncher(text: string, { run = runLauncher, validate, read, write, restart }: UseLauncherDeps, replace?: string): Promise<Launcher> {
  const command = splitCommand(text)
  if (!command.length) throw new Unavailable('Type the command that starts Pi.')
  const launcher: Launcher = { command }
  try {
    validate(launcher)
  } catch (error) {
    throw new Unavailable(`hobkin cannot use that command: ${error instanceof Error ? error.message : String(error)}`)
  }
  const config = read()
  const previous = config.launcher as Launcher | undefined
  if (previous && !replace) throw new Unavailable('The hobkin config already names a launcher.')
  if (previous?.command.join(' ') !== replace) throw new Unavailable('The launcher changed. Check again before replacing it.')
  let version: string
  try {
    version = await launcherVersion(launcher, run)
  } catch (error) {
    throw new Unavailable(`Could not verify the Pi version: ${error instanceof Error ? error.message : String(error)}`)
  }

  let models: LauncherModel[]
  try {
    models = await listLauncher(launcher, run)
  } catch (error) {
    throw new Unavailable(`\`${command.join(' ')}\` listed no models. It printed:\n${error instanceof Error ? error.message : String(error)}`)
  }
  write({ ...config, launcher }, previous)
  await restart({ launcher, version, models })
  return launcher
}

/** The launcher the home's `config.json` names now, read each time with hobkin's own code. Undefined when it names none. */
export async function configLauncher(root: string): Promise<Launcher | undefined> {
  const { loadConfig } = await import('hobkin/src/cli/config.mjs')
  return loadConfig(root).launcher as Launcher | undefined
}

/**
 * hobkin's own checks and write for the home's config, as `useLauncher` takes them. A new home has no config until its
 * main conversation first opens (`prepareHome` in owner.ts), which may itself need the launcher to open. Initialize
 * a missing config the same way. Leave an existing one alone.
 */
export async function configDeps(root: string): Promise<Pick<UseLauncherDeps, 'validate' | 'read' | 'write'>> {
  const { updateConfig, initialize, validateConfig } = await import('hobkin/src/cli/config.mjs')
  const { validateLauncher } = await import('hobkin/src/cli/launcher.mjs')
  return {
    validate: (launcher) => validateLauncher(launcher),
    read: () => ({ ...initialize(root, { cwd: root }) }),
    write: (config, previous) => {
      updateConfig(root, current => {
        if (JSON.stringify(current.launcher) !== JSON.stringify(previous)) throw new Unavailable('The launcher changed. Check again before replacing it.')
        return validateConfig({ ...current, launcher: config.launcher }, { allowLegacyHarness: true })
      })
    },
  }
}
