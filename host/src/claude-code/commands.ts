import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { stripVTControlCharacters } from 'node:util'
import { claudeCommand, readLines } from './harness.ts'

/**
 * Claude Code's own slash commands for an agent on Claude Code (079-claude-code-commands). The list is what Claude Code
 * answers its `initialize` control request with in the agent's folder, and an info command runs in a `claude -p` of its
 * own that resumes the agent's session without saving to it, so the page shows Claude Code's answer and no turn starts.
 */

/** One of Claude Code's commands, without its slash, as its `initialize` answer names it. */
export interface ClaudeCommand {
  name: string
  description: string
  argumentHint: string
  /** `shown`: Claude Code answers it by itself, and the page shows the answer. `sent`: it goes to the agent as its message. */
  way: 'shown' | 'sent'
}

/** What an info command runs with: the agent's folder, its Claude session when it has one, and its model and level. */
export interface ShowRequest {
  cwd: string
  session: string | null
  model: string | null
  effort: string | null
  /** The command without its slash, and what follows it. */
  name: string
  args: string
}

export interface ClaudeCommandsSetup {
  findClaude: () => string | null
  spawnProcess?: typeof spawn
  env?: NodeJS.ProcessEnv
  now?: () => number
  /** How long a folder's list holds. */
  keepMs?: number
  /** How long Claude Code has to answer before its process is ended. */
  answerMs?: number
}

/** Claude Code answers these by itself, with no model except /recap's one short summary. Each says whether it reads the agent's session. */
const SHOWN: ReadonlyMap<string, { session: boolean }> = new Map([
  ['usage', { session: false }],
  ['context', { session: true }],
  ['recap', { session: true }],
])

/**
 * Left out of the list: the window's own /model and /effort, what works only in Claude Code's terminal, what hobkin does
 * its own way, what spends money with no confirmation when headless, fast mode, which needs an SDK that opts in, and
 * Claude Code's internal ones.
 */
const LEFT_OUT = new Set([
  'model',
  'effort',
  'doctor',
  'color',
  'focus',
  'reload-plugins',
  'heapdump',
  'clear',
  'rename',
  'ultrareview',
  'usage-credits',
  'extra-usage',
  'fast',
  'workflow-launch-exec',
])

const KEEP_MS = 10 * 60_000
const ANSWER_MS = 60_000
const KILL_MS = 2000
const NOT_INSTALLED = 'Claude Code is not installed on this Mac.'

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
// Claude Code's words as they are to be read, with its line breaks and tabs.
const clean = (value: unknown) => stripVTControlCharacters(String(value ?? '')).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')

/** A command hobkin offers: a plain name, none of Claude Code's internal ones, and none it leaves out. */
const isOffered = (name: string): boolean => /^[^\s/]{1,120}$/.test(name) && !name.startsWith('__') && !LEFT_OUT.has(name)

/** Claude Code's listing as hobkin offers it: each command with its words, without the ones left out. */
export function claudeCommandsOf(listed: unknown): ClaudeCommand[] {
  if (!Array.isArray(listed)) return []

  return listed.flatMap((entry): ClaudeCommand[] => {
    if (!isRecord(entry) || typeof entry.name !== 'string') return []
    const name = entry.name.trim()
    if (!isOffered(name)) return []

    return [{
      name,
      description: clean(entry.description).trim(),
      argumentHint: clean(entry.argumentHint).trim(),
      way: SHOWN.has(name) ? 'shown' : 'sent',
    }]
  })
}

/** One short exchange with a `claude -p` on stream-json: one line in, and the records read until one answers. */
interface Exchange<Answer> {
  cwd: string
  /** What the process starts with besides its stream-json channel. */
  flags: readonly string[]
  /** The one line written to Claude. */
  line: object
  /** What was asked, as a failure names it: `/usage`, or "its commands". */
  what: string
  /** Each record Claude prints, until one gives the answer or Claude's refusal. */
  read: (record: Record<string, unknown>) => Answer | Error | undefined
}

export class ClaudeCommands {
  private readonly setup: ClaudeCommandsSetup
  private readonly kept = new Map<string, { at: number; commands: Promise<ClaudeCommand[]> }>()

  constructor(setup: ClaudeCommandsSetup) {
    this.setup = setup
  }

  private now(): number {
    return (this.setup.now ?? Date.now)()
  }

  /** Claude Code's commands for a folder: kept ten minutes, asked once by callers at the same time, and asked again after a failure. */
  list(cwd: string): Promise<ClaudeCommand[]> {
    const kept = this.kept.get(cwd)
    if (kept && this.now() - kept.at < (this.setup.keepMs ?? KEEP_MS)) return kept.commands

    const commands = this.initialize(cwd)
    this.kept.set(cwd, { at: this.now(), commands })
    commands.catch(() => {
      if (this.kept.get(cwd)?.commands === commands) this.kept.delete(cwd)
    })
    return commands
  }

  /** `initialize` in a process that saves no session, loads no MCP server and sends no message, so no model runs. */
  private async initialize(cwd: string): Promise<ClaudeCommand[]> {
    const id = `hobkin-${randomUUID()}`
    const readAnswer = (record: Record<string, unknown>) => {
      const answer = isRecord(record.response) ? record.response : null
      if (record.type !== 'control_response' || answer?.request_id !== id) return undefined
      if (answer.subtype !== 'success') return Error(clean(answer.error).trim() || 'Claude Code could not list its commands.')
      return isRecord(answer.response) ? answer.response : {}
    }

    const response = await this.talk({
      cwd,
      flags: ['--strict-mcp-config'],
      line: { type: 'control_request', request_id: id, request: { subtype: 'initialize' } },
      what: 'its commands',
      read: readAnswer,
    })
    return claudeCommandsOf(response.commands)
  }

  /**
   * Claude Code's answer to an info command, in the agent's folder, on its model and level. The process resumes the
   * agent's session for a command that reads it, and saves nothing, so the session file stays as it was.
   */
  async show({ cwd, session, model, effort, name, args }: ShowRequest): Promise<string> {
    const shown = SHOWN.get(name)
    if (!shown) throw Error(`/${name} is not one Claude Code answers by itself.`)

    const text = args ? `/${name} ${args}` : `/${name}`
    const flags = [
      ...(shown.session && session ? ['--resume', session] : []),
      ...(model && model !== 'default' ? ['--model', model] : []),
      ...(effort && effort !== 'default' ? ['--effort', effort] : []),
    ]
    const message = {
      type: 'user',
      message: { role: 'user', content: [{ type: 'text', text }] },
      parent_tool_use_id: null,
      session_id: session ?? '',
      uuid: randomUUID(),
    }
    const readResult = (record: Record<string, unknown>) => {
      if (record.type !== 'result') return undefined
      const said = clean(record.result).trim()
      if (record.subtype !== 'success' || record.is_error === true) return Error(said || `Claude Code could not answer /${name}.`)
      return said || `/${name} said nothing.`
    }

    return this.talk({ cwd, flags, line: message, what: `/${name}`, read: readResult })
  }

  /**
   * One short `claude -p` on stream-json in the exchange's folder: its line goes in, and each record Claude prints is
   * read until one gives the answer. Then Claude's input closes and it exits. One that does not answer in time is ended.
   */
  private talk<Answer>({ cwd, flags, line, what, read }: Exchange<Answer>): Promise<Answer> {
    const claude = this.setup.findClaude()
    if (!claude) return Promise.reject(Error(NOT_INSTALLED))

    const args = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', ...flags]
    // Set when a Claude Code session started the host. This process is one of its own, not that one's child.
    const { CLAUDECODE: _code, CLAUDE_CODE_ENTRYPOINT: _entry, ...env } = this.setup.env ?? process.env
    const started = this.setup.spawnProcess ? { command: claude, args } : claudeCommand(claude, args, { cwd, path: env.PATH })

    return new Promise<Answer>((resolve, reject) => {
      let child: ChildProcess
      try {
        child = (this.setup.spawnProcess ?? spawn)(started.command, started.args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], shell: false })
      } catch (error) {
        return reject(Error(`Claude Code could not start: ${clean((error as Error | null)?.message ?? error)}`))
      }

      let settled = false
      const settle = (outcome: Answer | Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.stdin?.end()
        if (outcome instanceof Error) reject(outcome)
        else resolve(outcome)
      }

      const endUnanswered = () => {
        settle(Error(`Claude Code did not answer ${what} in time.`))
        child.kill('SIGTERM')
        const stubborn = setTimeout(() => {
          const running = child.exitCode === null && child.signalCode === null
          if (running) child.kill('SIGKILL')
        }, KILL_MS)
        stubborn.unref()
      }
      const timer = setTimeout(endUnanswered, this.setup.answerMs ?? ANSWER_MS)
      timer.unref()

      child.on('error', (error) => settle(Error(`Claude Code could not start: ${clean(error.message)}`)))
      // Close comes once its output has ended, so an answer printed just before Claude went is read first.
      child.once('close', (code, signal) => settle(Error(`Claude Code ended before it answered ${what} (${signal ?? `code ${code}`}).`)))
      child.stdin?.on('error', () => {})
      if (child.stdout) {
        readLines(child.stdout, (text) => {
          try {
            const record: unknown = JSON.parse(text)
            const answer = isRecord(record) ? read(record) : undefined
            if (answer !== undefined) settle(answer)
          } catch {
            // A record this cannot read is left out.
          }
        })
      }

      child.stdin?.write(`${JSON.stringify(line)}\n`)
    })
  }
}
