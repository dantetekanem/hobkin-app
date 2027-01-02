import { execFile } from 'node:child_process'
import { findQmd, toolCommand } from 'hobkin/src/cli/qmd-command.mjs'
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import { askWith, ghState, gitState, type Ask, type Asked } from 'hobkin/src/cli/setup.mjs'
import { ANTIGRAVITY_INSTALL_URL, type AntigravitySettings, type AntigravityStatus } from '#shared/protocol/antigravity.ts'
import type { ClaudeCodeSettings, ClaudeCodeStatus } from '#shared/protocol/claude-code.ts'
import type { AntigravityTiers } from '#shared/tiers/antigravity.ts'
import type { ClaudeTiers } from '#shared/tiers/claude-code.ts'
import { hasUsableModel, type ModelsState } from '#shared/protocol/models.ts'
import type { ProofTools } from '#shared/protocol/proofs.ts'
import { hexNeed, PI_MIN_MAJOR, type HexState, type PiSetup, type SetupFix, type SetupNeed, type SetupNeeds, type SetupProgram, type SignInProgram } from '#shared/protocol/setup.ts'
import { PI_NODE } from '#shared/setup/agent-prompt.ts'
import { PI_PACKAGES } from '#shared/setup/pi-packages.ts'
import type { HostHandlers } from './commands.ts'
import { findProgram } from './pi/install.ts'
import { findGh } from './review/gh.ts'
import { findAgenticSearch } from './review/vicinity-scan.ts'
import { GH_VERSION } from './setup/gh.ts'
import { QMD_VERSION } from './setup/programs.ts'

/**
 * The setup's review of everything hobkin needs on this Mac (025-onboarding): one row each, with what needs it,
 * whether it was found, its version, and how to fix it. Every read runs at once and only reads: programs are asked
 * about themselves, and only the GitHub account check reaches the network. Check github.com specifically, the account used
 * by Change Review. git follows `hobkin setup` so the Mac's /usr/bin/git stand-in is never run.
 */

/** The longest one program may take. `gh api` waits on GitHub. */
const PROGRAM_MS = 10_000
/** The longest a reader handed in may take. Pi's own read runs programs of its own and may ask the login shell too. */
const READER_MS = 20_000
const VERSION = /\d+\.\d+\.\d+\S*/

/** Claude Code as it is, and whether hobkin's agents or any tier run on it. */
export interface ClaudeCodeFound {
  settings: Pick<ClaudeCodeSettings, 'enabled'> & { tiers?: ClaudeTiers }
  status: ClaudeCodeStatus
}

/** Antigravity CLI as it is, and whether hobkin's agents or any tier run on it. */
export interface AntigravityFound {
  settings: Pick<AntigravitySettings, 'enabled'> & { tiers?: AntigravityTiers }
  status: AntigravityStatus
}

export interface SetupNeedsOptions {
  /** Check for existing dictation files without downloading them. */
  hex?: () => Promise<HexState>
  /** Pi, its packages and the Node npm runs on, as `setup.pi` answers. */
  pi: () => Promise<PiSetup>
  /** The providers Pi reaches, as `models.list` answers. */
  models: () => Promise<ModelsState>
  /** The TLA+ tools in hobkin's home, found without running any. */
  proofTools: () => ProofTools | Promise<ProofTools>
  claude: () => Promise<ClaudeCodeFound>
  antigravity?: () => Promise<AntigravityFound>
  /** Finds a program by name as the code that runs it does, or null. */
  find?: (name: string) => string | null
  /** Runs a program and answers with what it printed, throwing as execFile does. */
  exec?: (file: string, args: readonly string[]) => Promise<string>
  platform?: NodeJS.Platform
  arch?: string
  /** The longest a reader handed in may take. */
  timeoutMs?: number
  /** The `bin` folder of hobkin's own Node, whose npm Terminal does not find. */
  ownNode?: string
  /** The user's home, which a line to copy names as `~`. */
  userHome?: string
  /**
   * The programs this host installs and signs in on a press (`setup/programs.ts`). Without it every program's fix is
   * the line to copy, as on a host that installs nothing.
   */
  presses?: Presses
}

/** Whether a press can install a program, or run its sign-in, on this host. */
export interface Presses {
  install: (name: SetupProgram) => boolean
  signIn: (name: SignInProgram) => boolean
}

const NO_PRESSES: Presses = { install: () => false, signIn: () => false }

/** gh and agentic-search are looked for where Change Review looks; qmd also checks Bun's global bin; the rest on PATH. */
function findDefault(name: string): string | null {
  if (name === 'gh') return findGh()
  if (name === 'agentic-search') return findAgenticSearch()
  if (name === 'qmd') return findQmd()
  return findProgram(name, { places: [] })
}

function execDefault(file: string, args: readonly string[]): Promise<string> {
  const { file: command, prefix, env } = toolCommand(file)
  const options = { timeout: PROGRAM_MS, maxBuffer: 1024 * 1024, encoding: 'utf8' as const, env }
  const commandArgs = [...prefix, ...args]
  return new Promise((resolve, reject) => {
    execFile(command, commandArgs, options, (error, stdout) => {
      if (error) reject(error)
      else resolve(stdout)
    })
  })
}

/** Asks a program by its name or its path. One that is not found is absent, as a missing file is to execFile. */
function askFor(find: (name: string) => string | null, exec: (file: string, args: readonly string[]) => Promise<string>): Ask {
  return askWith((command, args) => {
    const file = command.includes('/') ? command : find(command)
    if (file) return exec(file, args)

    const absent = Object.assign(Error(`${command} is not installed.`), { code: 'ENOENT' })
    return Promise.reject(absent)
  })
}

/** What a reader answered, or null when it threw or took longer than `ms`, so no one read holds the review up. */
function settled<T>(read: () => T | Promise<T>, ms: number): Promise<T | null> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), ms)
    Promise.resolve()
      .then(read)
      .then(resolve, () => resolve(null))
      .finally(() => clearTimeout(timer))
  })
}

type Need = Pick<SetupNeed, 'id' | 'group' | 'name' | 'neededBy'>

const NODE: Need = { id: 'node', group: 'run', name: 'Node', neededBy: 'Pi runs on it' }
const PI: Need = { id: 'pi', group: 'run', name: 'Pi', neededBy: 'The chat, agents and checks' }
const SIGN_IN: Need = { id: 'sign-in', group: 'run', name: 'Model sign-in', neededBy: 'Every model hobkin runs' }
const GIT: Need = { id: 'git', group: 'code', name: 'git', neededBy: 'Local repositories and file changes' }
const GH: Need = { id: 'gh', group: 'code', name: 'GitHub CLI', neededBy: 'GitHub pull requests' }
const TLA: Need = { id: 'tla', group: 'features', name: 'TLA+ tools', neededBy: 'Checks of state machine models' }
const SEARCH: Need = { id: 'agentic-search', group: 'features', name: 'agentic-search', neededBy: "Change Review's search facts" }
const CLAUDE: Need = { id: 'claude', group: 'features', name: 'Claude Code', neededBy: 'Agents set to run on it' }
const ANTIGRAVITY: Need = { id: 'antigravity', group: 'features', name: 'Antigravity CLI', neededBy: 'Agents set to run on it' }
const QMD: Need = { id: 'qmd', group: 'optional', name: 'qmd', neededBy: 'Memory search for agents' }

/** What each press installs, and from where, in the words its row shows. */
const SAYS = {
  git: "Installs Apple's Command Line Tools, which bring git. Not the Xcode app.",
  gh: `Installs gh ${GH_VERSION} from GitHub in Hobkin’s folder.`,
  ghSignIn: 'Sign in with a one-time code. Hobkin sets git to use that sign-in for github.com over HTTPS.',
  claude: "Installs Claude Code with Anthropic's own installer, from claude.ai.",
  claudeSignIn: 'Signs Claude Code in to your Claude account in the browser.',
  qmd: `Installs qmd ${QMD_VERSION} from npm. It downloads its search model on first use.`,
}

const NO_ANSWER = 'Did not answer'

const found = (need: Need, version: string | null = null): SetupNeed => ({
  ...need,
  found: true,
  version,
  problem: null,
  fix: null,
})

const missing = (need: Need, problem: string, fix: SetupFix | null, version: string | null = null): SetupNeed => ({
  ...need,
  found: false,
  version,
  problem,
  fix,
})

const command = (line: string): SetupFix => ({ kind: 'command', command: line })

/** The setup's own install of a program where this host has one, and otherwise the line to copy. */
const installOr = (presses: Presses, name: SetupProgram, says: string, byHand: string): SetupFix =>
  presses.install(name) ? { kind: 'install-program', name, says, byHand } : command(byHand)
/** The program's own sign-in where this host runs it, and otherwise the line to copy. */
const signInOr = (presses: Presses, name: SignInProgram, says: string, byHand: string): SetupFix =>
  presses.signIn(name) ? { kind: 'sign-in-program', name, says, byHand } : command(byHand)
const versionOf = (asked: Asked) => asked.text?.match(VERSION)?.[0] ?? null
const atLeast = (version: string, least: string) => version.localeCompare(least, 'en', { numeric: true }) >= 0

/** What a line to copy can count on in Terminal: Homebrew, and the words that start npm. */
interface Lines {
  readonly homebrew: boolean
  /** `npm`, hobkin's own npm with its folder first on the PATH, or null when this Mac has no npm. */
  readonly npm: string | null
}

/** A path as a line names it: `~` for the home, so no line holds the user's folder name, and quoted where it must be. */
function pathForLine(path: string, home: string): string {
  const inHome = path.startsWith(`${home}/`)
  const rest = inHome ? path.slice(home.length + 1) : path
  const plain = /^[\w./-]+$/.test(rest)
  const quoted = plain ? rest : `'${rest.replaceAll("'", "'\\''")}'`
  return inHome ? `~/${quoted}` : quoted
}

/**
 * The words that start the npm found. The host's PATH is the login shell's, so Terminal finds the same npm, but for
 * hobkin's own. That npm, and the install scripts it runs, start `node` from the PATH, so its folder goes first.
 */
function npmWords(npm: string | null, ownNode: string | undefined, home: string): string | null {
  if (!npm) return null
  if (ownNode && dirname(npm) === ownNode) return `PATH=${pathForLine(ownNode, home)}:"$PATH" npm`
  return 'npm'
}

function linesOn(find: (name: string) => string | null, ownNode: string | undefined, home: string): Lines {
  let homebrew: boolean | undefined
  let npm: string | null | undefined
  return {
    get homebrew() {
      if (homebrew === undefined) homebrew = find('brew') !== null
      return homebrew
    },
    get npm() {
      if (npm === undefined) npm = npmWords(find('npm'), ownNode, home)
      return npm
    },
  }
}

/** Without Homebrew, the official installers, which need nothing else. */
const nodeByHand = (lines: Lines) => command(lines.homebrew ? 'brew install node' : 'https://nodejs.org/en/download')
const ghByHand = (lines?: Lines) => (lines?.homebrew ? 'brew install gh' : 'https://cli.github.com')

/** The setup's own install that brings Pi: Pi itself with npm, or first a Node of hobkin's own. Null when neither can run. */
function piInstall(pi: PiSetup | null): SetupFix | null {
  if (pi?.canInstall) return { kind: 'install', what: 'pi' }
  if (pi?.canInstallNode) return { kind: 'install', what: 'node' }
  return null
}

/** qmd, which npm installs: on a press through the npm found, or with no npm, hobkin's own Node first where it has one. */
function qmdInstall(pi: PiSetup | null, lines: Lines, presses: Presses): SetupFix {
  const line = (npm: string) => `${npm} install -g --ignore-scripts @tobilu/qmd@${QMD_VERSION}`
  if (pi?.bunVersion) return installOr(presses, 'qmd', SAYS.qmd, line('bun'))
  const npm = lines.npm
  if (npm) return installOr(presses, 'qmd', SAYS.qmd, line(npm))
  if (pi?.canInstallNode) return { kind: 'install', what: 'node' }
  return command(line('npm'))
}

const GIT_BY_HAND = 'xcode-select --install'
const SIGN_IN_FIX: SetupFix = { kind: 'sign-in' }
const INSTALL_PROOF_TOOLS: SetupFix = { kind: 'install', what: 'proof-tools' }

function nodeNeed(pi: PiSetup | null, lines: Lines): SetupNeed {
  const node = pi?.node
  if (!pi || !node) return missing(NODE, NO_ANSWER, command('node --version'))

  // hobkin's own Node comes with npm, so it stands in for a Node or an npm that is missing. It does not replace an old one.
  const ownNode = (): SetupFix => (pi.canInstallNode ? { kind: 'install', what: 'node' } : nodeByHand(lines))
  const tooOld = !node.version || !atLeast(node.version, PI_NODE)

  if (!node.found) return missing(NODE, 'Not found', ownNode())
  if (tooOld) return missing(NODE, `Needs ${PI_NODE} or newer`, nodeByHand(lines), node.version)
  if (!pi.canInstall) return missing(NODE, 'No npm beside it', ownNode(), node.version)
  return found(NODE, node.version)
}

/** Under a launcher, Pi is what it starts, so only the launcher can change it. Otherwise the setup installs it, or the user does. */
function piFix(pi: PiSetup): SetupFix {
  if (pi.launcher) return command(`${pi.launcher} --version`)
  return piInstall(pi) ?? command(pi.installCommand)
}

function piNeed(pi: PiSetup | null): SetupNeed {
  if (!pi) return missing(PI, NO_ANSWER, command('pi --version'))

  const need = pi.launcher ? { ...PI, name: `Pi through ${pi.launcher}` } : PI
  const fix = piFix(pi)

  if (pi.problem) return missing(need, pi.problem, null, pi.version)
  if (!pi.installed) return missing(need, pi.launcher ? 'Launcher did not report a Pi version' : 'Not installed', fix)
  if (!pi.matches) return missing(need, pi.version ? `Needs ${PI_MIN_MAJOR}.0 or newer` : 'Did not say its version', fix, pi.version)
  return found(need, pi.version)
}

/** Pi installs one of its packages once Pi is here. Until then the setup brings Pi, or the user has the package's line. */
function packageFix(pi: PiSetup | null, name: string): SetupFix {
  if (pi?.installed) return { kind: 'install-package', name }
  const bringPi = piInstall(pi)
  if (bringPi) return bringPi

  const source = PI_PACKAGES.find((known) => known.name === name)?.source ?? name
  return command(`pi install ${source}`)
}

/** Each package hobkin's agents use. */
function packageNeeds(pi: PiSetup | null): SetupNeed[] {
  return (pi?.packages ?? []).map(({ name, adds, installed }) => {
    const need: Need = { id: `package:${name}`, group: 'features', name, neededBy: adds }
    if (installed) return found(need)
    return missing(need, 'Not installed', packageFix(pi, name))
  })
}

function signInNeed(models: ModelsState | null, pi: PiSetup | null): SetupNeed {
  if (pi?.source === 'missing') return missing(SIGN_IN, 'Set up Pi first', null)
  if (pi?.launcher && (!pi.matches || !hasUsableModel(models))) return missing(SIGN_IN, 'The Pi command manages sign-in', null)
  if (!models) return missing(SIGN_IN, NO_ANSWER, SIGN_IN_FIX)
  if (!hasUsableModel(models)) return missing(SIGN_IN, 'No usable model was found', SIGN_IN_FIX)
  return found(SIGN_IN)
}

async function gitNeed(ask: Ask, which: (name: string) => string | null, platform: NodeJS.Platform, presses: Presses): Promise<SetupNeed> {
  const git = await gitState(ask, { which, platform })
  // Apple's installer is the Mac's own, so only a Mac gets the press.
  const fix = platform === 'darwin' ? installOr(presses, 'git', SAYS.git, GIT_BY_HAND) : command('https://git-scm.com/downloads/linux')

  if (git.found) return found(GIT, git.version)
  if (git.why === 'no-tools') return missing(GIT, 'Needs the command line tools', fix)
  return missing(GIT, git.why === 'absent' ? 'Not installed' : 'Did not run', fix)
}

/** Resolve once, including Hobkin's private installation. Terminal may not have the host's PATH. */
async function ghNeed(file: string | null, ask: Ask, presses: Presses, home: string, lines?: Lines): Promise<SetupNeed> {
  const install = () => missing(GH, 'Not installed', installOr(presses, 'gh', SAYS.gh, ghByHand(lines)))
  if (!file) return install()
  const [account, versionSaid] = await Promise.all([ghState(ask, file), ask(file, ['--version'])])
  if (!account.installed) return install()
  const version = versionOf(versionSaid)
  if (account.signedIn) return found(GH, version)
  if (account.signedIn === null) return { ...GH, found: false, version, problem: 'Could not verify GitHub. Press Look again.', fix: null }
  const login = `${pathForLine(file, home)} auth login --hostname github.com`
  return missing(GH, 'Not signed in', signInOr(presses, 'gh', SAYS.ghSignIn, login), version)
}

function tlaNeed(tools: ProofTools | null, supportsTlaps: boolean): SetupNeed {
  if (!tools) return missing(TLA, NO_ANSWER, INSTALL_PROOF_TOOLS)
  if (!tools.java) return missing(TLA, 'No Java', INSTALL_PROOF_TOOLS)
  if (!tools.tlc) return missing(TLA, 'No TLC', INSTALL_PROOF_TOOLS)
  if (supportsTlaps && !tools.tlaps) return missing(TLA, 'Model checks are ready. Retry to install TLAPS for proofs.', INSTALL_PROOF_TOOLS)
  return found(TLA)
}

/** A program that was asked its version: found when it answered, and otherwise fixed by `fix`. */
function programNeed(need: Need, said: Asked, fix: SetupFix | null | (() => SetupFix)): SetupNeed {
  if (said.failed) return missing(need, said.absent ? 'Not installed' : 'Did not run', typeof fix === 'function' ? fix() : fix)
  return found(need, versionOf(said))
}

/** Claude Code has a row whenever agents or any tier run on it. */
function claudeNeeds(claude: ClaudeCodeFound | null, presses: Presses): SetupNeed[] {
  const active = Boolean(claude?.settings.enabled || Object.keys(claude?.settings.tiers ?? {}).length > 0)
  if (!claude) return [missing(CLAUDE, NO_ANSWER, command('claude auth status'))]
  if (!active) return []

  const { installed, signedIn, version } = claude.status
  if (!installed) return [missing(CLAUDE, 'Not installed', installOr(presses, 'claude', SAYS.claude, 'curl -fsSL https://claude.ai/install.sh | bash'))]
  // Null is a sign-in it could not tell, which is not a missing one.
  if (signedIn === null || !version) return [missing(CLAUDE, NO_ANSWER, command(!version ? 'claude --version' : 'claude auth status'), version)]
  if (signedIn === false) return [missing(CLAUDE, 'Not signed in', signInOr(presses, 'claude', SAYS.claudeSignIn, 'claude auth login'), version)]
  return [found(CLAUDE, version)]
}

/** Antigravity CLI has a row whenever agents or any tier run on it. */
function antigravityNeeds(antigravity: AntigravityFound | null): SetupNeed[] {
  const active = Boolean(antigravity?.settings.enabled || Object.keys(antigravity?.settings.tiers ?? {}).length > 0)
  if (!antigravity || !active) return []

  const { installed, signedIn, version } = antigravity.status
  if (!installed) return [missing(ANTIGRAVITY, 'Not installed', command(ANTIGRAVITY_INSTALL_URL))]
  if (signedIn === false) return [missing(ANTIGRAVITY, 'Not signed in', command('agy acp --login'), version)]
  return [found(ANTIGRAVITY, version)]
}

/** Everything hobkin needs, read at once, in the order the review shows it. */
export async function readSetupNeeds({
  find = findDefault,
  exec = execDefault,
  platform = process.platform,
  arch = process.arch,
  timeoutMs = READER_MS,
  ownNode,
  userHome = homedir(),
  presses = NO_PRESSES,
  ...read
}: SetupNeedsOptions, only?: 'gh'): Promise<SetupNeeds> {
  const ask = askFor(find, exec)
  const lines = linesOn(find, ownNode, userHome)
  const github = ghNeed(find('gh'), ask, presses, userHome, only ? undefined : lines)
  if (only === 'gh') return { needs: [await github] }

  const [pi, models, tools, claude, antigravity, git, gh, search, qmd, hex] = await Promise.all([
    settled(read.pi, timeoutMs),
    settled(read.models, timeoutMs),
    settled(read.proofTools, timeoutMs),
    settled(read.claude, timeoutMs),
    read.antigravity ? settled(read.antigravity, timeoutMs) : Promise.resolve(null),
    gitNeed(ask, find, platform, presses),
    github,
    ask(SEARCH.id, ['--version']),
    ask(QMD.id, ['--version']),
    read.hex ? settled(read.hex, timeoutMs) : null,
  ])

  const needs = [
    pi?.bunVersion ? found({ id: 'bun', group: 'run', name: 'Bun', neededBy: 'Hobkin and Pi run on it' }, pi.bunVersion) : nodeNeed(pi, lines),
    piNeed(pi),
    signInNeed(models, pi),
    git,
    gh,
    ...packageNeeds(pi),
    tlaNeed(tools, platform === 'darwin' && arch === 'arm64'),
    // Pi keeps the program in its own folder with its package, where Change Review looks for it.
    programNeed(SEARCH, search, pi?.launcher ? null : packageFix(pi, 'pi-agentic-search')),
    ...claudeNeeds(claude, presses),
    ...antigravityNeeds(antigravity),
    ...(read.hex ? [hexNeed(hex ?? 'unchecked')] : []),
    programNeed(QMD, qmd, () => qmdInstall(pi, lines, presses)),
  ]
  return { needs }
}

export function setupNeedsHandlers(options: SetupNeedsOptions): Pick<HostHandlers, 'setup.needs'> {
  return { 'setup.needs': ({ only }) => readSetupNeeds(options, only) }
}
