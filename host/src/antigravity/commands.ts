import { execFile, spawn } from 'node:child_process'
import { stripVTControlCharacters } from 'node:util'
import type { AntigravityQuotaGroup } from '#shared/protocol/antigravity.ts'
import { parseUsageJson, type AgyRun } from './install.ts'

/**
 * Antigravity CLI's own slash commands for an agent on Antigravity (`092-antigravity-cli`).
 * Discovered from ACP `available_commands_update` (passively seeded by live sessions or probed cleanly
 * via `initialize` + `session/new` + `session/close`). `/usage` answers directly via `agy usage --json`
 * without starting a turn; runnable commands (`/compact`, `/plan`, `/grill-me`, `/boost`, skills) go to
 * the agent as its message.
 */

export interface AntigravityCommand {
  name: string
  description: string
  /** `shown`: host answers directly without starting a turn. `sent`: sent to the agent as its message. */
  way: 'shown' | 'sent'
}

export interface AntigravityCommandsSetup {
  findAgy: () => string | null
  run?: AgyRun
  spawnProcess?: typeof spawn
  env?: NodeJS.ProcessEnv
  now?: () => number
  keepMs?: number
  answerMs?: number
}

const SHOWN = new Set(['usage'])

/**
 * Interactive TUI-only commands and commands Hobkin handles natively (`/model`, `/effort`) are left out of
 * the agent slash menu.
 */
const LEFT_OUT = new Set([
  'model',
  'effort',
  'config',
  'keybindings',
  'statusline',
  'exit',
  'quit',
  'logout',
  'clear',
  'new',
  'rename',
  'resume',
  'switch',
  'conversation',
  'copy',
  'open',
  'voice',
  'record',
  'diff',
  'codesearch',
  'agents',
  'tasks',
  'hooks',
  'mcp',
  'plugin',
  'plugins',
  'skills',
  'permissions',
  'artifact',
  'feedback',
  'remote-control',
  'title',
  'help',
])

const KEEP_MS = 10 * 60_000
const ANSWER_MS = 12_000
const NOT_INSTALLED = 'Antigravity CLI is not installed on this Mac.'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const clean = (value: unknown) => stripVTControlCharacters(String(value ?? '')).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
const isOffered = (name: string): boolean => /^[^\s/]{1,120}$/.test(name) && !name.startsWith('__') && !LEFT_OUT.has(name)

/** Normalizes ACP `available_commands_update.availableCommands` into Hobkin's slash command list. */
export function antigravityCommandsOf(listed: unknown): AntigravityCommand[] {
  const out: AntigravityCommand[] = []
  const seen = new Set<string>()
  const push = (name: string, description: string) => {
    const trimmed = name.replace(/^\//, '').trim()
    if (!isOffered(trimmed) || seen.has(trimmed)) return
    seen.add(trimmed)
    out.push({
      name: trimmed,
      description: clean(description).trim(),
      way: SHOWN.has(trimmed) ? 'shown' : 'sent',
    })
  }

  if (Array.isArray(listed)) {
    for (const entry of listed) {
      if (!isRecord(entry) || typeof entry.name !== 'string') continue
      push(entry.name, typeof entry.description === 'string' ? entry.description : '')
    }
  }
  // Always ensure `/usage` and `/compact` are available even if ACP didn't list them explicitly.
  push('usage', 'Show Antigravity rolling quota windows')
  push('compact', 'Compact the conversation context to free up the context window')
  return out
}

/** Formats `agy usage --json` quota groups as clean Markdown for Hobkin's `CommandAnswer` card. */
export function formatAntigravityUsage(groups: readonly AntigravityQuotaGroup[]): string {
  if (groups.length === 0) return 'No Antigravity usage quota windows were reported.'
  const lines: string[] = []
  for (const group of groups) {
    lines.push(`### ${group.name}`)
    if (group.description) lines.push(group.description)
    for (const bucket of group.buckets) {
      const remaining = Math.round(bucket.remainingFraction * 100)
      const used = 100 - remaining
      const win = bucket.window ? ` (${bucket.window})` : ''
      const reset = bucket.resetTime ? ` · resets ${new Date(bucket.resetTime).toLocaleString()}` : ''
      lines.push(`- **${bucket.name}**${win}: ${remaining}% left (${used}% used)${reset}`)
    }
    lines.push('')
  }
  return lines.join('\n').trim()
}

const defaultRun: AgyRun = (file, args, options, done) => execFile(file, [...args], options, done)

export class AntigravityCommands {
  private readonly setup: AntigravityCommandsSetup
  private readonly kept = new Map<string, { at: number; commands: Promise<AntigravityCommand[]> }>()

  constructor(setup: AntigravityCommandsSetup) {
    this.setup = setup
  }

  private now(): number {
    return (this.setup.now ?? Date.now)()
  }

  /** Passively caches `available_commands_update` received by a live ACP session in `cwd`. */
  remember(cwd: string, availableCommands: unknown): void {
    const parsed = antigravityCommandsOf(availableCommands)
    if (parsed.length > 0) {
      this.kept.set(cwd, { at: this.now(), commands: Promise.resolve(parsed) })
    }
  }

  /** Lists Antigravity CLI commands for `cwd`, cached for 10 minutes. */
  list(cwd: string): Promise<AntigravityCommand[]> {
    const kept = this.kept.get(cwd)
    if (kept && this.now() - kept.at < (this.setup.keepMs ?? KEEP_MS)) return kept.commands

    const commands = this.probeCommands(cwd)
    this.kept.set(cwd, { at: this.now(), commands })
    commands.catch(() => {
      if (this.kept.get(cwd)?.commands === commands) this.kept.delete(cwd)
    })
    return commands
  }

  /** Answers `/usage` directly via `agy usage --json` without starting an agent turn. */
  async show(name: string): Promise<string> {
    if (name !== 'usage') throw Error(`/${name} is not answered directly by Antigravity.`)
    const agy = this.setup.findAgy()
    if (!agy) throw Error(NOT_INSTALLED)

    const execute = this.setup.run ?? defaultRun
    const raw = await new Promise<string | null>((resolve) => {
      try {
        execute(
          agy,
          ['usage', '--json'],
          { timeout: this.setup.answerMs ?? ANSWER_MS, maxBuffer: 256 * 1024, encoding: 'utf8' },
          (error, stdout) => {
            const answered = !error || (typeof (error as { code?: unknown }).code === 'number' && Boolean(stdout?.trim()))
            resolve(answered ? stdout : null)
          },
        )
      } catch {
        resolve(null)
      }
    })
    if (!raw) throw Error('Antigravity CLI did not report usage.')
    const parsed = parseUsageJson(raw)
    if (parsed.signedIn === false) throw Error('Antigravity CLI is not signed in. Run `agy` in Terminal to sign in.')
    return formatAntigravityUsage(parsed.groups)
  }

  private probeCommands(cwd: string): Promise<AntigravityCommand[]> {
    const agy = this.setup.findAgy()
    if (!agy) return Promise.reject(Error(NOT_INSTALLED))

    return new Promise<AntigravityCommand[]>((resolve) => {
      let child: ReturnType<typeof spawn>
      try {
        child = (this.setup.spawnProcess ?? spawn)(agy, ['acp'], {
          cwd,
          env: this.setup.env ?? process.env,
          stdio: ['pipe', 'pipe', 'pipe'],
          shell: false,
        })
      } catch {
        return resolve(antigravityCommandsOf([]))
      }

      let settled = false
      let buf = ''
      let nextId = 1
      let initId = 0
      let newId = 0
      let sessionId: string | null = null
      let commands: AntigravityCommand[] | null = null

      const finish = (list: AntigravityCommand[]) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        try {
          if (sessionId && child.stdin?.writable) {
            child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'session/close', params: { sessionId } })}\n`)
          }
          child.stdin?.end()
        } catch {
          // Closed.
        }
        try {
          child.kill('SIGTERM')
        } catch {
          // Exited.
        }
        resolve(list)
      }

      const send = (method: string, params: Record<string, unknown>): number => {
        const id = nextId++
        try {
          child.stdin?.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
        } catch {
          finish(commands ?? antigravityCommandsOf([]))
        }
        return id
      }

      const timer = setTimeout(() => finish(commands ?? antigravityCommandsOf([])), this.setup.answerMs ?? ANSWER_MS)
      timer.unref()

      child.on('error', () => finish(commands ?? antigravityCommandsOf([])))
      child.on('close', () => finish(commands ?? antigravityCommandsOf([])))
      child.stdin?.on('error', () => {})

      child.stdout?.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8')
        let idx: number
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).trim()
          buf = buf.slice(idx + 1)
          if (!line) continue
          let msg: unknown
          try {
            msg = JSON.parse(line)
          } catch {
            continue
          }
          if (!isRecord(msg)) continue

          if (msg.method === 'session/update' && isRecord(msg.params) && isRecord(msg.params.update)) {
            const update = msg.params.update
            if (update.sessionUpdate === 'available_commands_update') {
              commands = antigravityCommandsOf(update.availableCommands)
              finish(commands)
              return
            }
          }

          if (msg.id === initId) {
            if (isRecord(msg.error)) return finish(antigravityCommandsOf([]))
            newId = send('session/new', { cwd, mcpServers: [] })
          } else if (msg.id === newId) {
            if (isRecord(msg.error)) return finish(antigravityCommandsOf([]))
            const res = isRecord(msg.result) ? msg.result : {}
            sessionId = typeof res.sessionId === 'string' ? res.sessionId : null
            // Wait briefly for `available_commands_update` notification right after `session/new`.
            const after = setTimeout(() => finish(commands ?? antigravityCommandsOf([])), 1200)
            after.unref()
          }
        }
      })

      initId = send('initialize', {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: 'hobkin', version: '0.4.15' },
      })
    })
  }
}
