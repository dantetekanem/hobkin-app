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
const GH_CODE = /one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})\b/

interface SignInWay {
  args: string[]
  /** The pages it may send the user to, by their host and the hosts under it. */
  sites: string[]
  /** It prints what to do on stderr, not stdout. */
  onStderr: boolean
  needsCode: boolean
  pastes: boolean
  /** What runs with the same program once it signed in, and what its failure is called. */
  after?: { args: string[]; failed: string }
}

const WAYS: Record<SignInProgram, SignInWay> = {
  gh: {
    args: ['auth', 'login', '--web', '--hostname', 'github.com', '--git-protocol', 'https'],
    sites: ['github.com'],
    onStderr: true,
    needsCode: true,
    pastes: false,
    after: { args: ['auth', 'setup-git', '--hostname', 'github.com'], failed: 'Git could not be set to use this GitHub account.' },
  },
  claude: { args: ['auth', 'login', '--claudeai'], sites: ['claude.ai', 'claude.com', 'anthropic.com'], onStderr: false, needsCode: false, pastes: true },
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

/** What the user does next, once the program has printed all of it: its page, and gh's code too. Null until then. */
function promptIn(printed: string, name: SignInProgram, attempt: string): ProgramSignIn | null {
  const way = WAYS[name]
  const url = signInPage(printed, way.sites)
  const code = GH_CODE.exec(printed.replace(ESCAPES, ''))?.[1] ?? null
  if (!url || (way.needsCode && !code)) return null

  return {
    name,
    attempt,
    url,
    code: way.needsCode ? code : null,
    pastes: way.pastes,
  }
}

/** Why a sign-in ended without signing in, then the program's last lines, without the one-time code, which is spent. */
function lastWords(why: string, said: string): string {
  const lines = lastLines(said).filter((line) => !GH_CODE.test(line))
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

    const finish = (signedIn: boolean, why: string) => {
      if (!record.active) return
      delete record.active
      clearTimeout(promptTimer)
      clearTimeout(signInTimer)
      if (!shown) {
        const ended = name === 'gh' ? 'GitHub returned no sign-in code.' : `${NAMES[name]} is signed in.`
        prompt.reject(signedIn ? new Unavailable(ended) : Error(why))
      }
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
    const promptTimer = setTimeout(() => stop(`${NAMES[name]} did not say how to sign in within ${Math.round(promptMs / 1000)} seconds, so it was stopped.`), promptMs)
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
        // A chunk is not a line. In particular, a provider's bare hostname can already parse as a URL.
        const complete = Math.max(printed.lastIndexOf('\n'), printed.lastIndexOf('\r'), printed.lastIndexOf('\x07'))
        if (complete < 0) return
        const found = promptIn(printed.slice(0, complete + 1), name, attempt)
        if (!found) return
        shown = true
        clearTimeout(promptTimer)
        prompt.resolve(found)
      })
    }
    child.on('exit', code => {
      clearTimeout(escalation)
      finish(code === 0, lastWords(`${NAMES[name]} did not sign in.`, said))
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
