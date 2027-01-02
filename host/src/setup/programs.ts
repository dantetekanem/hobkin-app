import { createHash, timingSafeEqual } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import type { ProgramInstalled, SetupProgram, SignInProgram } from '#shared/protocol/setup.ts'
import { Unavailable, type HostHandlers } from '../commands.ts'
import type { PiRun } from '../pi/install.ts'
import type { NodeFetch } from '../pi/node.ts'
import type { ProgramSignIns } from './sign-in.ts'
import { download, failure, MAX_TEXT_BYTES, minimalEnv, ran, realFetch, realRun } from './run.ts'

/**
 * The setup's own installs of the programs Work, Change Review and agents use (025-onboarding), each on the user's
 * press in the setup's review, so no one needs Terminal: Apple's command line tools for git, a gh of hobkin's own
 * (`gh.ts`), Claude Code when pinned by SHA-256, and qmd with npm. Only a live host installs anything.
 */

const INSTALL_MS = 10 * 60_000
const READ_MS = 30_000

/** The qmd version the setup was tried with. It moves up with hobkin's releases, once the new one has been tried. */
export const QMD_VERSION = '2.9.0'
const QMD_PACKAGE = '@tobilu/qmd'
/** Anthropic's installer URL for Claude Code. Unpinned by default so Hobkin never executes a mutable remote shell script blindly. */
export const CLAUDE_INSTALLER = 'https://claude.ai/install.sh'
export const CLAUDE_INSTALLER_SHA256: string | null = null

function sameDigest(actualHex: string, expectedHex: string): boolean {
  if (!/^[0-9a-f]{64}$/i.test(actualHex) || !/^[0-9a-f]{64}$/i.test(expectedHex)) return false
  return timingSafeEqual(Buffer.from(actualHex.toLowerCase(), 'hex'), Buffer.from(expectedHex.toLowerCase(), 'hex'))
}

/**
 * Asks the Mac to install its command line tools, which bring git. `xcode-select --install` opens Apple's own installer
 * window and returns at once, so the install goes on there and Look again finds git once it is done.
 */
export async function installCommandLineTools({ run = realRun }: { run?: PiRun } = {}): Promise<ProgramInstalled> {
  const asked = await ran(run, '/usr/bin/xcode-select', ['--install'], READ_MS, minimalEnv())
  if (asked.error) throw failure("Apple's installer for the command line tools did not open.", asked, READ_MS)
  return { finished: false }
}

export interface ClaudeInstallOptions {
  fetch?: NodeFetch
  run?: PiRun
  env?: NodeJS.ProcessEnv
  /** Required SHA-256 hex digest of the installer script; refuses unverified remote execution when absent or mismatched. */
  expectedSha256?: string | null
  /** Permits local HTTP loopback servers in tests only. */
  allowHttpLoopback?: boolean
}

/**
 * Installs Claude Code from Anthropic's installer only when a pinned SHA-256 matches the downloaded script, with
 * HTTPS-only redirects, a 2 MiB streaming cap, and a minimal allowlisted environment (never ambient secrets or HOBKIN_*).
 */
export async function installClaude({
  fetch: fetcher = realFetch,
  run = realRun,
  env = process.env,
  expectedSha256 = CLAUDE_INSTALLER_SHA256,
  allowHttpLoopback = false,
}: ClaudeInstallOptions = {}): Promise<ProgramInstalled> {
  if (!expectedSha256 || !/^[0-9a-f]{64}$/i.test(expectedSha256)) {
    throw new Unavailable(
      'Hobkin does not execute an unverified remote installer script from claude.ai. Install Claude Code in Terminal with: curl -fsSL https://claude.ai/install.sh | bash',
    )
  }

  const script = await download(fetcher, CLAUDE_INSTALLER, 'claude.ai', INSTALL_MS, (answer) => answer.text(), {
    maxBytes: MAX_TEXT_BYTES,
    allowHttpLoopback,
  })
  if (!script.startsWith('#!')) throw Error("claude.ai did not answer with Claude Code's installer, so nothing was installed.")
  const digest = createHash('sha256').update(script, 'utf8').digest('hex')
  if (!sameDigest(digest, expectedSha256)) {
    throw Error("The Claude Code installer from claude.ai did not match its expected SHA-256 checksum, so nothing was installed.")
  }

  const childEnv = minimalEnv(env)
  const work = mkdtempSync(join(tmpdir(), 'hobkin-claude-install-'))
  try {
    const file = join(work, 'install.sh')
    writeFileSync(file, script, { mode: 0o700 })
    const installed = await ran(run, '/bin/bash', [file], INSTALL_MS, childEnv)
    if (installed.error) throw failure("Anthropic's installer could not install Claude Code.", installed, INSTALL_MS)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  return { finished: true }
}

export interface QmdInstallOptions {
  /** Finds npm: the one the Pi setup finds, which is hobkin's own on a Mac that had none. */
  findNpm?: () => string | null
  run?: PiRun
  version?: string
  env?: NodeJS.ProcessEnv
}

/** Installs the qmd version hobkin was tried with, globally, with the npm found, as Pi is installed. */
export async function installQmd({ findNpm, run = realRun, version = QMD_VERSION, env: baseEnv = process.env }: QmdInstallOptions = {}): Promise<ProgramInstalled> {
  const npm = findNpm ? findNpm() : process.execPath
  if (!npm) throw new Unavailable('npm is not on this Mac, so qmd cannot be installed from here. Install Node first.')
  // npm, and the qmd it installs, start `node` from the PATH, so the Node beside npm comes first.
  const env = minimalEnv(baseEnv, {
    PATH: [dirname(npm), baseEnv.PATH ?? ''].filter(Boolean).join(delimiter),
    ...(baseEnv.BUN_INSTALL ? { BUN_INSTALL: baseEnv.BUN_INSTALL } : {}),
  })
  const installed = await ran(run, npm, ['install', '-g', '--ignore-scripts', `${QMD_PACKAGE}@${version}`], INSTALL_MS, env)
  if (installed.error) throw failure(`${findNpm ? 'npm' : 'Bun'} could not install qmd.`, installed, INSTALL_MS)
  return { finished: true }
}

/** The installs a host was handed. Only the entry hands them in, for a live host. */
export type ProgramInstallers = Partial<Record<SetupProgram, () => Promise<ProgramInstalled>>>

export interface ProgramSetupOptions {
  /** The host runs the real model. A scripted development host installs nothing, so a check never changes the Mac. */
  live: boolean
  installers: ProgramInstallers
  /** Whether this Mac can take the program's install, such as gh's build for its chip. Every one when not given. */
  installable?: (name: SetupProgram) => boolean
  /** The sign-ins the setup runs. Without them it runs none. */
  signIns?: ProgramSignIns
}

/** What the setup's review may offer as a press, and what a press runs. */
export interface ProgramSetup {
  offers: {
    install: (name: SetupProgram) => boolean
    signIn: (name: SignInProgram) => boolean
  }
  handlers: Pick<HostHandlers, 'setup.install-program' | 'setup.sign-in-program' | 'setup.sign-in-program-code' | 'setup.sign-in-program-wait' | 'setup.sign-in-program-cancel'>
}

export function programSetup({ live, installers, installable = () => true, signIns }: ProgramSetupOptions): ProgramSetup {
  const mayChange = () => {
    if (!live) throw new Unavailable('This is the scripted development host, so nothing is installed or signed in on this Mac. Start the host with --live for that.')
  }
  const offers = {
    install: (name: SetupProgram) => live && installers[name] !== undefined && installable(name),
    signIn: (_name: SignInProgram) => live && signIns !== undefined,
  }
  const signInsHere = () => {
    mayChange()
    if (!signIns) throw new Unavailable('This host runs no sign-ins.')
    return signIns
  }

  return {
    offers,
    handlers: {
      'setup.install-program': async ({ name }) => {
        mayChange()
        const install = installers[name]
        if (!install || !installable(name)) throw new Unavailable(`This host does not install ${name}.`)
        return install()
      },
      'setup.sign-in-program': ({ name }) => signInsHere().start(name),
      'setup.sign-in-program-code': ({ name, code, attempt }) => {
        signInsHere().paste(name, code, attempt)
        return { ok: true as const }
      },
      'setup.sign-in-program-wait': ({ name, attempt }) => signInsHere().wait(name, attempt),
      'setup.sign-in-program-cancel': ({ name, attempt }) => {
        signInsHere().cancel(name, attempt)
        return { ok: true as const }
      },
    },
  }
}
