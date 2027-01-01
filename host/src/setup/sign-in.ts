import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { scrubText } from '#shared/integrations/redact.ts'
import { SIGN_IN_CODE_MAX, type ProgramSignIn, type ProgramSignInEnd, type SignInProgram } from '#shared/protocol/setup.ts'
import { Unavailable } from '../commands.ts'
import type { PiRun } from '../pi/install.ts'
import { failure, lastLines, ran, realRun } from './run.ts'

/**
 * A program's own web sign-in, run for the user from the setup's review (025-onboarding), so no one needs Terminal.
 * The program owns the whole sign-in and keeps what it gets, as it does in Terminal: hobkin only starts it, shows the
 * window what it says to do, and passes along a code the user pastes. Nothing it prints is logged.
 *
 * - gh: `gh auth login --web`. Without a terminal it opens no browser and asks nothing: it prints a one-time code and
 *   GitHub's device page on stderr (`internal/authflow/flow.go` in cli/cli), then waits until the code is entered there.
 *   Once it signs in, `gh auth setup-git` makes git use that sign-in over https, which `gh auth login` only offers in a
 *   terminal. It writes the user's global git config. If it fails, the sign-in still stands, and the failure is said.
 * - Claude Code: `claude auth login --claudeai`. It opens the browser itself, and prints the sign-in page on stdout for
 *   a browser that did not open. That page ends with a code, which it reads from stdin.
 */

/** How long a program may take to say what to do. */
const PROMPT_MS = 30_000
/** How long a sign-in may wait for the user. gh's code lasts 15 minutes. */
const SIGN_IN_MS = 16 * 60_000
/** How long what runs after a sign-in may take. */
const AFTER_MS = 30_000
const USER_CANCELLED = 'Sign-in cancelled.'

const ESCAPES = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[A-Za-z]/g
/** An address in a terminal link, `ESC ] 8 ; ; <address> ST`, which a program may print around the text. */
const LINKED = /\x1b\]8;[^;\x07\x1b]*;(https:\/\/[^\x07\x1b\s]+)/
const ADDRESS = /https:\/\/[^\s"'<>]+/
const GH_DEVICE = 'https://github.com/login/device'
// cli/cli v2.105.0 defaults to clipboard: enabled (internal/config/config.go). DisplayCode
// in internal/authflow/flow.go uses the older form when clipboard is off or the copy failed.
const GH_COPIED = /\bOne-time code \(([A-Z0-9]{4}-[A-Z0-9]{4})\) copied to clipboard[ \t]*$/m
const GH_CODE = /\bone-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})[ \t]*$/m

interface SignInWay {
  args: string[]
  /** The pages it may send the user to, by their host and the hosts under it. */
  sites: string[]
  /** It prints what to do on stderr, not stdout. */
  onStderr: boolean
  pastes: boolean
  /** What runs with the same program once it signed in, and what its failure is called. */
  after?: { args: string[]; failed: string }
}

const WAYS: Record<SignInProgram, SignInWay> = {
  gh: {
    args: ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https'],
    sites: ['github.com'],
    onStderr: true,
    pastes: false,
    after: { args: ['auth', 'setup-git', '--hostname', 'github.com'], failed: 'Git could not be set to use this GitHub account.' },
  },
  claude: { args: ['auth', 'login', '--claudeai'], sites: ['claude.ai', 'claude.com', 'anthropic.com'], onStderr: false, pastes: true },
}

const NAMES: Record<SignInProgram, string> = { gh: 'gh', claude: 'Claude Code' }

/** gh asks nothing, prints no colors and says nothing of updates. Claude Code has no switches for these. */
const QUIET: NodeJS.ProcessEnv = { GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', GH_SPINNER_DISABLED: '1', NO_COLOR: '1', CLICOLOR: '0' }

export interface SignInChild {
  stdout: Readable | null
  stderr: Readable | null
  stdin: Writable | null
  kill(signal?: NodeJS.Signals): boolean
  on(event: 'exit', listener: (code: number | null) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
}

export type SignInSpawn = (file: string, args: readonly string[], env: NodeJS.ProcessEnv) => SignInChild

const realSpawn: SignInSpawn = (file, args, env) => spawn(file, [...args], { env, stdio: ['pipe', 'pipe', 'pipe'] })

/** The first page in what a program printed, from a terminal link where it printed one, if it is on one of `sites`. */
export function signInPage(printed: string, sites: readonly string[]): string | null {
  const found = LINKED.exec(printed)?.[1] ?? ADDRESS.exec(printed.replace(ESCAPES, ''))?.[0]
  if (!found) return null
  try {
    const url = new URL(found)
    const onSite = sites.some((site) => url.hostname === site || url.hostname.endsWith(`.${site}`))
    return url.protocol === 'https:' && onSite ? url.href : null
  } catch {
    return null
  }
}

/** A chunk is not a line. In particular, a provider's bare hostname can already parse as a URL. */
function completeLines(printed: string): string {
  const end = Math.max(printed.lastIndexOf('\n'), printed.lastIndexOf('\r'), printed.lastIndexOf('\x07'))
  return printed.slice(0, end + 1)
}

function ghChallenge(lines: string) {
  const text = lines.replace(ESCAPES, '')
  const code = GH_COPIED.exec(text)?.[1] ?? GH_CODE.exec(text)?.[1] ?? null
  // A warning may link elsewhere on GitHub. Never send a code to that page.
  const page = lines.split(/[\r\n]/).some(line => signInPage(line, WAYS.gh.sites) === GH_DEVICE)
  return { code, page }
}

/** What the user does next, once the program has printed all of it: its page, and gh's code too. Null until then. */
function promptIn(lines: string, name: SignInProgram, attempt: string): ProgramSignIn | null {
  const way = WAYS[name]
  if (name === 'gh') {
    const { code, page } = ghChallenge(lines)
    return code && page ? { name, attempt, url: GH_DEVICE, code, pastes: way.pastes } : null
  }
  const url = signInPage(lines, way.sites)
  return url ? { name, attempt, url, code: null, pastes: way.pastes } : null
}

/** Even a failed attempt may print an unrecognized or partial device code. Never echo gh's transcript. */
function ghTimeout(printed: string): string {
  const { code, page } = ghChallenge(completeLines(printed))
  if (code) return 'GitHub CLI did not show the expected GitHub device page. Try again.'
  if (page || printed.trim()) return 'Hobkin could not read a one-time code from GitHub CLI. Try again.'
  return 'GitHub CLI did not respond in time. Check your connection to github.com and try again.'
}

function ghFailure(said: string): string {
  if (/error connecting|failed to connect|dial tcp|tls handshake|timeout/i.test(said)) {
    return 'GitHub CLI could not reach GitHub. Check your connection and try again.'
  }
  if (/environment variable is being used for authentication/i.test(said)) {
    return 'GitHub CLI is using an authentication token from the environment. Remove it before trying again.'
  }
  return 'GitHub CLI did not finish signing in. Try again with a new code.'
}

function lastWords(why: string, said: string): string {
  const lines = lastLines(said).filter(line => !/\bone-time code\b/i.test(line))
  const printed = lines.length ? `\n${lines.join('\n')}` : ''
  return scrubText(`${why}${printed}`)
}

interface Running {
  attempt: string
  active?: { child: SignInChild; stop: (why: string) => void }
  ended: Promise<ProgramSignInEnd>
}

export interface ProgramSignInsOptions {
  /** Finds the program to run, or null when it is not installed. */
  find: (name: SignInProgram) => string | null
  spawn?: SignInSpawn
  /** Runs what follows a sign-in, such as `gh auth setup-git`. */
  run?: PiRun
  env?: () => NodeJS.ProcessEnv
  promptMs?: number
  signInMs?: number
  graceMs?: number
}

/** The sign-ins under way, one per program. Starting one again stops the one before. */
export class ProgramSignIns {
  private readonly running = new Map<SignInProgram, Running>()
  private readonly options: ProgramSignInsOptions
  private readonly spawn: SignInSpawn

  constructor(options: ProgramSignInsOptions) {
    this.options = options
    this.spawn = options.spawn ?? realSpawn
  }

  /** Starts the program's sign-in and answers with what the user does next, once the program has said it. */
  start(name: SignInProgram): Promise<ProgramSignIn> {
    const file = this.options.find(name)
    if (!file) return Promise.reject(new Unavailable(`${NAMES[name]} is not installed, so it cannot sign in. Install it first.`))
    this.running.get(name)?.active?.stop('Replaced by a new sign-in.')
    const way = WAYS[name]
    const env = { ...(this.options.env?.() ?? process.env), ...QUIET }
    const child = this.spawn(file, way.args, env)
    const attempt = randomUUID()
    const prompt = Promise.withResolvers<ProgramSignIn>()
    const result = Promise.withResolvers<ProgramSignInEnd>()
    const record: Running = { attempt, ended: result.promise }
    const promptMs = this.options.promptMs ?? PROMPT_MS
    const signInMs = this.options.signInMs ?? SIGN_IN_MS
    let said = ''
    let printed = ''
    let shown = false
    let escalation: ReturnType<typeof setTimeout> | undefined

    const finish = (success: boolean, why: string) => {
      if (!record.active) return
      delete record.active
      clearTimeout(promptTimer)
      clearTimeout(signInTimer)
      if (!shown) {
        const ended = name === 'gh' ? 'GitHub CLI returned no sign-in code. Try again.' : `${NAMES[name]} is signed in.`
        prompt.reject(success ? new Unavailable(ended) : Error(why))
      }
      // An exit alone, without a device challenge, cannot authorize changing git's global config.
      const signedIn = success && (name !== 'gh' || shown)
      if (signedIn && way.after && this.running.get(name) === record) {
        const after = way.after
        void ran(this.options.run ?? realRun, file, after.args, AFTER_MS, env).then(
          run => result.resolve({ signedIn, message: run.error ? failure(after.failed, run, AFTER_MS).message : null }),
          () => result.resolve({ signedIn, message: after.failed }),
        )
      } else result.resolve({ signedIn, message: signedIn || why === USER_CANCELLED ? null : why })
    }
    const stop = (why: string) => {
      if (!record.active) return
      // Settle first, even when the program never reports exit. Only signal this attempt's own child.
      finish(false, why)
      escalation = setTimeout(() => child.kill('SIGKILL'), this.options.graceMs ?? 2000)
      escalation.unref?.()
      child.kill('SIGTERM')
    }
    const promptTimer = setTimeout(() => stop(name === 'gh'
      ? ghTimeout(printed)
      : `${NAMES[name]} did not say how to sign in within ${Math.round(promptMs / 1000)} seconds, so it was stopped.`), promptMs)
    const signInTimer = setTimeout(() => stop(`The sign-in waited ${Math.round(signInMs / 60_000)} minutes for you, so it was stopped. Press Sign in to start again.`), signInMs)
    record.active = { child, stop }
    // One bounded receipt per program. A fast exit cannot race the window's first wait.
    this.running.set(name, record)
    for (const stream of [child.stdout, child.stderr]) {
      stream?.setEncoding('utf8').on('data', (chunk: string) => {
        if (!record.active) return
        said = (said + chunk).slice(-16_384)
        if (shown || stream !== (way.onStderr ? child.stderr : child.stdout)) return
        printed = (printed + chunk).slice(-65_536)
        const lines = completeLines(printed)
        if (!lines) return
        const found = promptIn(lines, name, attempt)
        if (!found) return
        shown = true
        clearTimeout(promptTimer)
        prompt.resolve(found)
      })
    }
    child.on('exit', code => {
      clearTimeout(escalation)
      finish(code === 0, name === 'gh' ? ghFailure(said) : lastWords(`${NAMES[name]} did not sign in.`, said))
    })
    child.on('error', error => finish(false, `${NAMES[name]} could not start its sign-in: ${scrubText(error.message)}`))
    child.stdin?.on('error', () => stop('The sign-in stopped accepting input.'))
    return prompt.promise
  }

  private active(name: SignInProgram, attempt: string) {
    const record = this.running.get(name)
    if (!record?.active || record.attempt !== attempt) throw new Unavailable('That sign-in is no longer active.')
    return record.active
  }

  paste(name: SignInProgram, code: string, attempt: string): void {
    const { child } = this.active(name, attempt)
    if (!WAYS[name].pastes || !child.stdin?.writable) throw new Unavailable(`No ${NAMES[name]} sign-in is waiting for a code. Press Sign in again.`)
    const line = code.trim()
    const oneLine = line !== '' && line.length <= SIGN_IN_CODE_MAX && !/[\r\n\0]/.test(line)
    if (!oneLine) throw new Unavailable('That is not a code to paste. Copy the whole code from the page, then paste it.')
    child.stdin.write(`${line}\n`)
  }

  wait(name: SignInProgram, attempt: string): Promise<ProgramSignInEnd> {
    const record = this.running.get(name)
    return record && record.attempt === attempt ? record.ended : Promise.resolve({ signedIn: false, message: null })
  }

  cancel(name: SignInProgram, attempt: string): void {
    this.active(name, attempt).stop(USER_CANCELLED)
  }

  close(): void {
    for (const record of this.running.values()) record.active?.stop('The window closed.')
    this.running.clear()
  }
}
