import { spawn, type ChildProcess } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, resolve } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { redactSecrets } from 'hobkin/src/cli/feedback/draft.mjs'
import { atUtilityPriority } from 'hobkin/src/cli/priority.mjs'
import { readLines } from '../claude-code/harness.ts'

/**
 * JSON-RPC 2.0 ACP v1 stdio transport for `agy acp`, plus `KeptAcpSessions` — a bounded idle pool for durable
 * Antigravity Hobkins so consecutive turns reuse the warm `agy acp` process with zero spawn overhead and full
 * prompt-cache continuity (`092-antigravity-cli`).
 */

type Signal = 'SIGTERM' | 'SIGKILL'

const MAX_STDERR = 4096
const DEFAULT_CALL_MS = 60_000
const IDLE_MS = 10 * 60_000
const MAX_KEPT = 4

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const clean = (value: unknown) => stripVTControlCharacters(String(value ?? '')).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')

const defaultSignalGroup = (child: ChildProcess, signal: Signal) => {
  if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal)
  else child.kill(signal)
}

const live = new Set<() => void>()
let reaping = false
function killAtExit(kill: () => void): () => void {
  live.add(kill)
  if (!reaping) {
    reaping = true
    process.once('exit', () => {
      for (const each of live) each()
    })
  }
  return () => live.delete(kill)
}

function runnable(program: string, cwd: string, path: string | undefined): boolean {
  const places = program.includes('/') ? [resolve(cwd, program)] : (path ?? '').split(delimiter).filter(Boolean).map((folder) => resolve(cwd, folder, program))
  return places.some((place) => {
    try {
      accessSync(place, constants.X_OK)
      return statSync(place).isFile()
    } catch {
      return false
    }
  })
}

export function agyCommand(agy: string, args: string[], { cwd = process.cwd(), path = process.env.PATH }: { cwd?: string; path?: string } = {}): { command: string; args: string[] } {
  return runnable(agy, cwd, path) ? atUtilityPriority(agy, args) : { command: agy, args }
}

export interface AcpError extends Error {
  code?: number
  data?: unknown
}

export type AcpRequestHandler = (method: string, params: Record<string, unknown>) => Promise<Record<string, unknown>>
export type AcpNotificationHandler = (method: string, params: Record<string, unknown>) => void

export interface AcpSpawnOptions {
  agy: string
  args: string[]
  cwd: string
  env?: NodeJS.ProcessEnv
  spawnProcess?: typeof spawn
  signalGroup?: (child: ChildProcess, signal: Signal) => void
}

/**
 * One live `agy acp` child process speaking JSON-RPC 2.0 over newline-delimited stdio.
 * Notification and server-request handlers can be rebound across consecutive turns when a durable session stays warm.
 */
export class AcpClient {
  readonly child: ChildProcess
  readonly closed: Promise<{ code: number | null; signal: string | null }>
  stderr = ''
  exited = false
  spawnError: unknown = null

  private nextId = 1
  private readonly pending = new Map<number, { resolve: (result: Record<string, unknown>) => void; reject: (error: AcpError) => void; timer: NodeJS.Timeout | null }>()
  private readonly timers: NodeJS.Timeout[] = []
  private readonly signalAll: (child: ChildProcess, signal: Signal) => void
  private unwatch: () => void = () => {}
  private onNotification: AcpNotificationHandler | null = null
  private onRequest: AcpRequestHandler | null = null

  constructor(options: AcpSpawnOptions) {
    this.signalAll = options.signalGroup ?? defaultSignalGroup
    const env = options.env ?? process.env
    const started = options.spawnProcess ? { command: options.agy, args: options.args } : agyCommand(options.agy, options.args, { cwd: options.cwd, path: env.PATH })

    this.child = (options.spawnProcess ?? spawn)(started.command, started.args, {
      cwd: options.cwd,
      env,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    })

    this.closed = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
      let done = false
      const finish = (code: number | null, signal: string | null) => {
        if (done) return
        done = true
        this.exited = true
        for (const timer of this.timers) clearTimeout(timer)
        this.timers.length = 0
        for (const waiter of this.pending.values()) {
          if (waiter.timer) clearTimeout(waiter.timer)
          waiter.reject(Error(this.exitMessage(code, signal)))
        }
        this.pending.clear()
        this.unwatch()
        resolve({ code, signal })
      }
      this.child.on('error', (error) => {
        if (this.child.pid !== undefined) return
        this.spawnError = error
        finish(null, null)
      })
      this.child.once('exit', (code, signal) => {
        this.exited = true
        const timer = setTimeout(() => {
          this.child.stdout?.destroy()
          this.child.stderr?.destroy()
          finish(code, signal)
        }, 1000)
        timer.unref()
        this.timers.push(timer)
      })
      this.child.once('close', (code, signal) => finish(code, signal))
    })

    if (this.child.pid !== undefined) {
      this.unwatch = killAtExit(() => this.kill('SIGTERM'))
    }

    this.child.stdin?.on('error', () => {})
    this.child.stderr?.on('data', (chunk) => {
      this.stderr = (this.stderr + String(chunk)).slice(-MAX_STDERR)
    })
    if (this.child.stdout) {
      readLines(this.child.stdout, (line) => {
        let msg: unknown
        try {
          msg = JSON.parse(line)
        } catch {
          return
        }
        if (!isRecord(msg)) return
        this.handleMessage(msg)
      })
    }
  }

  get alive(): boolean {
    return !this.exited && this.child.pid !== undefined && Boolean(this.child.stdin?.writable)
  }

  setHandlers(handlers: { onNotification?: AcpNotificationHandler | null; onRequest?: AcpRequestHandler | null }): void {
    if ('onNotification' in handlers) this.onNotification = handlers.onNotification ?? null
    if ('onRequest' in handlers) this.onRequest = handlers.onRequest ?? null
  }

  private exitMessage(code: number | null, signal: string | null): string {
    const said = redactSecrets(clean(this.stderr)).trim().slice(-1500)
    const how = signal ? `was ended by ${signal}` : `exited with code ${code}`
    return `Antigravity CLI ${how} before finishing${said ? `: ${said}` : '.'}`
  }

  private write(payload: Record<string, unknown>): boolean {
    if (this.exited || !this.child.stdin?.writable) return false
    try {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`)
      return true
    } catch {
      return false
    }
  }

  /** Sends a JSON-RPC request. Passing `timeoutMs = 0` disables timeout (used for long-running `session/prompt`). */
  send(method: string, params: Record<string, unknown>, timeoutMs = DEFAULT_CALL_MS): Promise<Record<string, unknown>> {
    if (!this.alive) return Promise.reject(Error('Antigravity CLI is no longer running.'))
    const id = this.nextId++
    return new Promise<Record<string, unknown>>((resolve, reject) => {
      let timer: NodeJS.Timeout | null = null
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id)
          reject(Error(`Antigravity CLI did not answer ${method} in time.`))
        }, timeoutMs)
        timer.unref()
      }
      this.pending.set(id, { resolve, reject, timer })
      if (!this.write({ jsonrpc: '2.0', id, method, params })) {
        this.pending.delete(id)
        if (timer) clearTimeout(timer)
        reject(Error('Antigravity CLI closed its input pipe.'))
      }
    })
  }

  notify(method: string, params: Record<string, unknown>): void {
    this.write({ jsonrpc: '2.0', method, params })
  }

  private handleMessage(msg: Record<string, unknown>): void {
    const hasId = typeof msg.id === 'number' || typeof msg.id === 'string'
    const hasMethod = typeof msg.method === 'string'

    // Response to one of our outgoing requests.
    if (hasId && !hasMethod) {
      const waiter = typeof msg.id === 'number' ? this.pending.get(msg.id) : undefined
      if (!waiter) return
      this.pending.delete(msg.id as number)
      if (waiter.timer) clearTimeout(waiter.timer)
      if (isRecord(msg.error)) {
        const err: AcpError = Error(clean(msg.error.message).trim() || 'Antigravity CLI returned an error.')
        if (typeof msg.error.code === 'number') err.code = msg.error.code
        err.data = msg.error.data
        waiter.reject(err)
      } else {
        waiter.resolve(isRecord(msg.result) ? msg.result : {})
      }
      return
    }

    // Server-to-client request (e.g. `session/request_permission`, `elicitation/create`).
    if (hasId && hasMethod) {
      const id = msg.id
      const method = msg.method as string
      const params = isRecord(msg.params) ? msg.params : {}
      const handler = this.onRequest
      if (!handler) {
        this.write({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unsupported method: ${method}` } })
        return
      }
      Promise.resolve()
        .then(() => handler(method, params))
        .then(
          (result) => {
            this.write({ jsonrpc: '2.0', id, result })
          },
          (error: unknown) => {
            const message = clean((error as Error | null)?.message ?? error).trim() || 'Request could not be handled.'
            this.write({ jsonrpc: '2.0', id, error: { code: -32000, message } })
          },
        )
      return
    }

    // Server notification (e.g. `session/update`).
    if (hasMethod) {
      const params = isRecord(msg.params) ? msg.params : {}
      try {
        this.onNotification?.(msg.method as string, params)
      } catch {
        // Notification errors never crash the transport.
      }
    }
  }

  kill(signal: Signal): void {
    if (this.exited) return
    try {
      this.signalAll(this.child, signal)
    } catch {
      // Already gone.
    }
  }

  terminate(graceMs = 2000): void {
    if (this.exited) return
    try {
      this.child.stdin?.end()
    } catch {
      // Closed.
    }
    this.kill('SIGTERM')
    const timer = setTimeout(() => this.kill('SIGKILL'), graceMs)
    timer.unref()
    this.timers.push(timer)
  }

  async closeGracefully(sessionId: string | null, graceMs = 1500): Promise<void> {
    if (this.exited) return
    if (sessionId && this.alive) {
      try {
        await this.send('session/close', { sessionId }, 1000)
      } catch {
        // Best-effort close.
      }
    }
    this.terminate(graceMs)
    await this.closed
  }
}

export interface KeptAcpEntry {
  client: AcpClient
  sessionId: string
  cwd: string
  permissions: string
  sandbox: boolean
  mcpKey: string
  model: string | null
  effort: string | null
  window: number | null
  onEvict?: () => void
  timer: NodeJS.Timeout
}

/**
 * Bounded idle pool of warm `agy acp` processes for durable Hobkins, keyed by `sessionFile`.
 * Reusing a warm process preserves the live conversation and prompt cache with zero startup delay.
 */
export class KeptAcpSessions {
  private readonly entries = new Map<string, KeptAcpEntry>()
  // Eviction removes a warm entry before its process exits. A guarded End still needs that exact client's receipt.
  private readonly exits = new Map<string, Set<AcpClient['closed']>>()
  private readonly mediaCheckpoints = new Map<string, number>()
  private readonly idleMs: number
  private readonly max: number

  constructor({ idleMs = IDLE_MS, max = MAX_KEPT }: { idleMs?: number; max?: number } = {}) {
    this.idleMs = idleMs
    this.max = max
  }

  /** Do not automatically retry maintenance for the same native checkpoint, even after a cold resume. */
  reserveMediaCheckpoint(sessionId: string, checkpoint: number): boolean {
    if (this.mediaCheckpoints.get(sessionId) === checkpoint) return false
    this.mediaCheckpoints.delete(sessionId)
    this.mediaCheckpoints.set(sessionId, checkpoint)
    if (this.mediaCheckpoints.size > 128) {
      const oldest = this.mediaCheckpoints.keys().next()
      if (!oldest.done) this.mediaCheckpoints.delete(oldest.value)
    }
    return true
  }

  take(
    sessionFile: string,
    match: { sessionId: string; cwd: string; permissions: string; sandbox: boolean; mcpKey: string },
  ): KeptAcpEntry | null {
    const entry = this.entries.get(sessionFile)
    if (!entry) return null
    this.entries.delete(sessionFile)
    clearTimeout(entry.timer)
    if (
      !entry.client.alive ||
      entry.sessionId !== match.sessionId ||
      entry.cwd !== match.cwd ||
      entry.permissions !== match.permissions ||
      entry.sandbox !== match.sandbox ||
      entry.mcpKey !== match.mcpKey
    ) {
      entry.onEvict?.()
      void entry.client.closeGracefully(entry.sessionId)
      return null
    }
    return entry
  }

  put(sessionFile: string, entry: Omit<KeptAcpEntry, 'timer'>): void {
    if (sessionFile) {
      const exits = this.exits.get(sessionFile) ?? new Set<AcpClient['closed']>()
      const { closed } = entry.client
      if (!exits.has(closed)) {
        this.exits.set(sessionFile, exits.add(closed))
        void closed.then(() => {
          exits.delete(closed)
          if (!exits.size) this.exits.delete(sessionFile)
        })
      }
    }
    if (!sessionFile || !entry.client.alive) {
      void entry.client.closeGracefully(entry.sessionId)
      return
    }
    this.close(sessionFile)
    entry.client.setHandlers({ onNotification: null, onRequest: null })

    const timer = setTimeout(() => {
      const current = this.entries.get(sessionFile)
      if (current?.client === entry.client) {
        this.entries.delete(sessionFile)
        current.onEvict?.()
        void entry.client.closeGracefully(entry.sessionId)
      }
    }, this.idleMs)
    timer.unref()

    const held: KeptAcpEntry = { ...entry, timer }
    this.entries.set(sessionFile, held)

    void entry.client.closed.then(() => {
      const current = this.entries.get(sessionFile)
      if (current?.client === entry.client) {
        clearTimeout(timer)
        this.entries.delete(sessionFile)
        current.onEvict?.()
      }
    })

    for (const oldest of this.entries.keys()) {
      if (this.entries.size <= this.max) break
      if (oldest !== sessionFile) this.close(oldest)
    }
  }

  close(sessionFile: string): void {
    const entry = this.entries.get(sessionFile)
    if (!entry) return
    this.entries.delete(sessionFile)
    clearTimeout(entry.timer)
    entry.onEvict?.()
    void entry.client.closeGracefully(entry.sessionId)
  }

  /** Called inside the native End fence. Capture once: never look up this filename to close a later holder. */
  async closeForEnd(sessionFile: string): Promise<void> {
    const exits = [...(this.exits.get(sessionFile) ?? [])]
    const entry = this.entries.get(sessionFile)
    if (entry) {
      this.entries.delete(sessionFile)
      clearTimeout(entry.timer)
      try { entry.onEvict?.() } finally { await entry.client.closeGracefully(entry.sessionId) }
    }
    // A graceful close request (or an already evicted entry) is not proof that its child process exited.
    await Promise.all(exits)
  }

  async closeAll(): Promise<void> {
    const all = [...this.entries.values()]
    this.entries.clear()
    for (const entry of all) {
      clearTimeout(entry.timer)
      entry.onEvict?.()
    }
    await Promise.all(all.map((entry) => entry.client.closeGracefully(entry.sessionId)))
  }
}
