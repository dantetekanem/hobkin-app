import { realpathSync } from 'node:fs'
import { delimiter, dirname, isAbsolute, resolve } from 'node:path'
import { loadConfig } from 'hobkin/src/cli/config.mjs'
import { validateLauncher } from 'hobkin/src/cli/launcher.mjs'
import type { PiSetup } from '#shared/protocol/setup.ts'
import { Unavailable } from '../commands.ts'
import { LauncherModels, launcherAccess, listLauncher, runLauncher, type Launcher, type LauncherRun } from '../launcher-models.ts'
import { piModelAccess, type ModelAccess } from '../model-access.ts'
import { cliBin } from '../setup/cli-shims.ts'
import { configDeps, launcherVersion, type VerifiedLauncher } from '../setup-launcher.ts'
import { retryableAccess } from '../signin.ts'
import { bundledPiSetup, findProgram, pinnedPi } from './install.ts'

type Candidate = { source: 'path'; launcher: Launcher }
type External = Candidate | { source: 'configured'; launcher: Launcher }
type Checked = External & { version: string | null; problem?: string }
const noModels = 'This command returned no usable models. Check its sign-in and try again.'

/** Use the Mac app's login PATH. Never execute a checkout-local binary or rediscover our own (possibly stale) shim. */
export function findDesktopPi(root: string, path = process.env.PATH ?? ''): Candidate | null {
  const bin = cliBin(root)
  const excluded = (folder: string) => folder === bin || folder.endsWith('/node_modules/.bin')
  const folders = [...new Set(path.split(delimiter).filter(isAbsolute).map(folder => resolve(folder)).filter(folder => !excluded(folder)))]
  for (const folder of folders) {
    const file = findProgram('pi', { path: folder, places: [] })
    if (!file) continue
    try {
      if (excluded(dirname(realpathSync(file)))) continue
    } catch { continue }
    return { source: 'path', launcher: { command: [file] } }
  }
  return null
}

interface Options {
  root: string
  find: () => Candidate | null
  local: () => 'private' | 'bundled' | null
  activate?: () => void
  run?: LauncherRun
}

function config(root: string) {
  try { return loadConfig(root) }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return undefined
  }
}

const same = (left: Launcher | undefined, right: Launcher | undefined) => JSON.stringify(left) === JSON.stringify(right)

/**
 * Startup and setup share admission. Once a command is found, an error, no models or a changed PATH cannot
 * silently send work to a different Pi. An explicit Look again retries failures; normal catalog reads do not.
 */
export class DesktopPi {
  private readonly options: Options
  private readonly run: LauncherRun
  private readonly catalog: LauncherModels
  private readonly external: ModelAccess
  private readonly blocked = launcherAccess('blocked')
  private readonly missing = launcherAccess('missing')
  private readonly personal = retryableAccess(() => {
    this.options.activate?.()
    return piModelAccess({}, config(this.options.root)?.providerExtensions)
  })
  private candidate?: Candidate | null
  private checked?: Checked
  private checking?: Promise<Checked>
  private readonly pin = pinnedPi()

  constructor(options: Options) {
    this.options = options
    this.run = options.run ?? runLauncher
    this.catalog = new LauncherModels({ launcher: () => this.checked?.launcher, run: this.run })
    this.external = launcherAccess(this.catalog)
  }

  private async verify(choice: External): Promise<Checked> {
    const { root } = this.options
    const { launcher, source } = choice
    validateLauncher(launcher)
    let version: string
    try {
      version = await launcherVersion(launcher, this.run)
    } catch {
      return { ...choice, version: null, problem: "I couldn't start a compatible Pi with this command. Check it or use another command." }
    }
    let models
    try {
      models = await listLauncher(launcher, this.run)
    } catch {
      return { ...choice, version, problem: noModels }
    }
    if (source !== 'configured') {
      const deps = await configDeps(root)
      // A new home is initialized only after the command passed both checks. The writer compares inside its lock.
      deps.write({ ...deps.read(), launcher }, undefined)
    } else if (!same(config(root)?.launcher as Launcher | undefined, launcher)) {
      throw new Unavailable('The launcher changed. Check again.')
    }
    this.catalog.remember(launcher, models)
    return { ...choice, version }
  }

  private select(recheck: boolean): Promise<Checked | null> {
    if (this.checking) return this.checking
    const saved = config(this.options.root)?.launcher as Launcher | undefined
    if (this.checked && same(this.checked.launcher, saved) && !(recheck && this.checked.problem)) return Promise.resolve(this.checked)
    if (!saved && (this.candidate === undefined || (recheck && this.candidate === null && !this.options.local()))) {
      this.candidate = this.options.find()
    }
    const choice = saved ? { source: 'configured' as const, launcher: saved } : this.candidate
    if (!choice) return Promise.resolve(null)
    if (!recheck && this.checked?.problem && same(choice.launcher, this.checked.launcher)) return Promise.resolve(this.checked)
    this.checking = this.verify(choice).then(checked => this.checked = checked).finally(() => { this.checking = undefined })
    return this.checking
  }

  async access(): Promise<ModelAccess> {
    const checked = await this.select(false)
    if (checked) return checked.problem ? this.blocked : this.external
    return this.options.local() ? this.personal() : this.missing
  }

  async read(): Promise<PiSetup> {
    const checked = await this.select(true)
    const base = { pinned: this.pin, bunVersion: process.versions.bun, packages: [], matches: false, canInstall: false }
    if (checked) {
      const { version, source } = checked
      const launcher = checked.launcher.command.join(' ')
      const problem = checked.problem ?? (await this.catalog.list() ? null : noModels)
      return { ...base, source, launcher, version, installed: version !== null, matches: !problem, installCommand: launcher + ' --version', ...(problem ? { problem } : {}) }
    }
    const source = this.options.local()
    if (source) return { ...await bundledPiSetup(), source }
    return { ...base, source: 'missing', installed: false, version: null, canInstall: true, installCommand: 'Install Pi for Hobkin in setup.' }
  }

  /** Only a missing Pi may be installed. Check again under the current config and PATH at the press. */
  async requireMissing(): Promise<void> {
    if (await this.select(true) || this.options.local()) throw new Unavailable('Pi is already present or managed by a command. Check again.')
  }

  async requireLocal(): Promise<void> {
    if (await this.select(false) || !this.options.local()) throw new Unavailable('Only a local Pi can install these packages through Hobkin.')
  }

  /** An unverified discovery was shown in setup but never saved. Never relax the compare for a saved command. */
  async replacement(replace?: string): Promise<string | undefined> {
    const checked = await this.select(false)
    if (checked && checked.source !== 'configured' && checked.problem && replace === checked.launcher.command.join(' ')) return undefined
    return replace
  }

  use({ launcher, version, models }: VerifiedLauncher): void {
    this.candidate = null
    this.checked = { source: 'configured', launcher, version }
    this.catalog.remember(launcher, models)
  }
}
