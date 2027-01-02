import type { CommandArgs, CommandName, CommandResults } from '#shared/commands/registry.ts'
import { PROTOCOL_VERSION, READS_PARAM, type ClientMessage, type CommandFailure, type HostMessage } from '#shared/protocol/messages.ts'
import { isUiDriveAction, UI_DRIVE_TIMEOUT_MS, type UiDriveAction, type UiDriveReceipt, type UiDriveRequest } from '#shared/protocol/ui-drive.ts'
import { isPreOwnerSetupAction, preOwnerSetupEpoch } from '#shared/protocol/setup-admission.ts'
import type { OwnerState } from '#shared/protocol/messages.ts'
import type { BlogIllustrationResult } from '#shared/protocol/blog-illustration.ts'
import type { SignInState } from '#shared/protocol/signin.ts'
import type { UiDriveResult } from '../../app/ui-drive.ts'
import type { Link } from './state.ts'

export interface HostAddress {
  /** `ws://127.0.0.1:<port>` */
  url: string
  token: string
}

/** The part of the browser's WebSocket this uses, so a test can stand in for it. */
export interface SocketLike {
  readonly readyState?: number
  onopen: (() => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: (() => void) | null
  onerror: (() => void) | null
  send(data: string): void
  close(): void
}

export interface WindowDrive {
  run(action: UiDriveAction, signal?: AbortSignal, wireReady?: () => boolean): UiDriveResult | Promise<UiDriveResult>
  dispose(): void
  /** Consumes only a pending exact native reload request, never a generic response effect. */
  finishReload?(signal:AbortSignal,wireReady:()=>boolean):void
}

export interface ConnectionOptions {
  /** Only the actual mounted desktop window opts in. May load the adapter lazily. */
  createUiDrive?: () => WindowDrive | Promise<WindowDrive>
  /** Where the host is right now, or null when there is none. Asked before every attempt, because a restarted host has a new token. */
  discover: () => Promise<HostAddress | null>
  createSocket?: (url: string) => SocketLike
  schedule?: (run: () => void, ms: number) => void
  onMessage: (message: HostMessage) => void
  onLink: (link: Link) => void
  onConfirmed?: (address: HostAddress, home: string) => void
}

/** A command refusal or transport failure. A lost reply can leave an already-started command in flight. */
export class CommandError extends Error {
  readonly code: CommandFailure | 'disconnected'
  readonly mayHaveRun: boolean

  constructor(code: CommandFailure | 'disconnected', message: string, mayHaveRun = false) {
    super(message)
    this.code = code
    this.mayHaveRun = mayHaveRun
  }
}

// A host that was here comes back within seconds. One that was never found is looked for less often.
const RETRY_AFTER_LOSS_MS = [500, 1000, 2000, 4000]
const RETRY_WITHOUT_HOST_MS = [1000, 2000, 5000, 15000]

interface Waiting {
  resolve: (value: unknown) => void
  reject: (error: Error) => void
}

/** One WebSocket to the host that comes back by itself. It carries state in and commands out. The window keeps one, in `client.ts`. */
export class HostConnection {
  private readonly options: ConnectionOptions
  private socket: SocketLike | null = null
  private confirmed: HostAddress | null = null

  /** Only a hello on the current socket admits this address. Not part of the visible store. */
  getLiveHostAddress(): HostAddress | null {
    if (this.socket?.readyState !== undefined && this.socket.readyState !== 1) return null
    return this.confirmed
  }
  private revokeUiDrive?: () => void
  private readonly waiting = new Map<string, Waiting>()
  private readonly requestFailures = new Set<() => void>()
  private commands = 0
  private attempts = 0
  private everOpen = false
  private stopped = true
  /** Goes up with every start, so an attempt begun before a stop gives up when it wakes. */
  private run = 0

  constructor(options: ConnectionOptions) {
    this.options = options
  }

  start(): void {
    if (!this.stopped) return
    this.stopped = false
    this.run += 1
    this.options.onLink('connecting')
    void this.connect(this.run)
  }

  stop(): void {
    this.stopped = true
    this.confirmed = null
    this.revokeUiDrive?.()
    this.revokeUiDrive = undefined
    const socket = this.socket
    this.socket = null
    for (const { reject } of this.waiting.values()) reject(new CommandError('disconnected', 'Disconnected from Hobkin.', true))
    this.waiting.clear()
    socket?.close()
  }

  private current(run: number): boolean {
    return !this.stopped && run === this.run
  }

  private async connect(run: number): Promise<void> {
    const address = await this.options.discover().catch(() => null)
    if (!this.current(run)) return
    if (!address) return this.retry(run)

    const create = this.options.createSocket ?? ((url: string) => new WebSocket(url) as SocketLike)
    // What this window reads: a host from before ignores it and sends every feed whole.
    const factory = this.options.createUiDrive
    const socket = create(`${address.url}/?token=${encodeURIComponent(address.token)}&${READS_PARAM}=tails,extend,reports${factory ? '&ui=1' : ''}`)
    this.revokeUiDrive?.()
    this.confirmed = null
    this.socket = socket
    const current = () => this.socket === socket && this.current(run)
    const windowDrive = factory ? new SocketUiDrive(factory, socket, current) : undefined
    this.revokeUiDrive = () => windowDrive?.dispose()
    socket.onmessage = ({ data }) => {
      if (current()) this.receive(String(data), address, windowDrive)
    }
    socket.onclose = () => {
      windowDrive?.dispose()
      if (this.socket !== socket) return
      this.revokeUiDrive = undefined
      this.socket = null
      this.confirmed = null
      for (const { reject } of this.waiting.values()) reject(new CommandError('disconnected', 'Disconnected from Hobkin.', true))
      this.waiting.clear()
      if (this.current(run)) this.retry(run)
    }
    // An error is always followed by a close, which is where the retry starts.
    socket.onerror = () => { if (current()) this.confirmed = null }
  }

  private retry(run: number): void {
    this.options.onLink(this.everOpen ? 'lost' : 'none')
    const delays = this.everOpen ? RETRY_AFTER_LOSS_MS : RETRY_WITHOUT_HOST_MS
    const wait = delays[Math.min(this.attempts, delays.length - 1)]!
    this.attempts += 1
    const schedule = this.options.schedule ?? ((again, ms) => void setTimeout(again, ms))
    schedule(() => {
      if (this.current(run)) void this.connect(run)
    }, wait)
  }

  private receive(text: string, address: HostAddress, windowDrive?: SocketUiDrive): void {
    let message: HostMessage
    try {
      message = JSON.parse(text) as HostMessage
    } catch {
      return
    }
    if (!message || typeof message !== 'object') return
    if (message.type === 'ui-request') {
      windowDrive?.request(message)
      return
    }
    windowDrive?.observe(message)
    if (message.type === 'hello') {
      // A fresh object identifies this confirmation even if a replacement has identical credentials.
      this.confirmed = { ...address }
      this.options.onConfirmed?.(this.confirmed, message.home)
      this.everOpen = true
      this.attempts = 0
    }
    if (message.type === 'agent-request-failed') {
      for (const listener of [...this.requestFailures]) {
        try { listener() } catch { /* One observer does not own the connection. */ }
      }
      return
    }
    if (message.type === 'result') {
      const asked = this.waiting.get(message.id)
      this.waiting.delete(message.id)
      if (message.ok) asked?.resolve(message.value)
      else asked?.reject(new CommandError(message.error.code, message.error.message))
      return
    }
    this.options.onMessage(message)
  }

  /** Hears new failed agent requests across all host agents, not state or history. */
  subscribeAgentRequestFailures(listener: () => void): () => void {
    this.requestFailures.add(listener)
    return () => { this.requestFailures.delete(listener) }
  }

  /** Sends a message the host needs no answer for. False when there is no open connection. */
  send(message: ClientMessage): boolean {
    if (!this.socket || (typeof this.socket.readyState === 'number' && this.socket.readyState !== 1)) return false
    try {
      this.socket.send(JSON.stringify(message))
      return true
    } catch {
      return false
    }
  }

  /** Waits for the existing result packet, but submits only through the private native bridge. Never resends. */
  waitForBlogIllustration(id: string, submit: () => Promise<void>, timeoutMs = 30_000): Promise<BlogIllustrationResult> {
    return this.waitForNativeResult(id, submit, 'Illustration start unconfirmed. Check Agents before retrying.', timeoutMs).then(value => {
      if (value && typeof value === 'object' && 'id' in value && typeof value.id === 'string' && /^[a-f0-9]{8}$/u.test(value.id) &&
          'run' in value && value.run === `hobkin:${value.id}:1`) return { id: value.id, run: value.run }
      throw new CommandError('disconnected', 'Illustration start unconfirmed. Check Agents before retrying.', true)
    })
  }

  waitForNativeResult(id: string, submit: () => Promise<void>, unconfirmed: string, timeoutMs: number): Promise<unknown> {
    if (!this.getLiveHostAddress() || this.waiting.has(id)) {
      return Promise.reject(new CommandError('disconnected', 'Not submitted: no available connection to Hobkin.'))
    }
    return new Promise((resolve, reject) => {
      const uncertain = () => new CommandError('disconnected', unconfirmed, true)
      const fail = (error: Error) => { clearTimeout(timer); reject(error) }
      const abandon = () => {
        if (this.waiting.get(id) !== waiting) return
        this.waiting.delete(id)
        fail(uncertain())
      }
      const waiting: Waiting = {
        resolve: (value) => {
          clearTimeout(timer)
          resolve(value)
        },
        reject: fail,
      }
      const timer = setTimeout(abandon, timeoutMs)
      this.waiting.set(id, waiting)
      // Register first: the result can arrive before the native send acknowledgment.
      try { void submit().catch(abandon) } catch { abandon() }
    })
  }

  /** Runs a command in the host. Rejects with the host's reason, or at once when there is no connection. */
  command<Name extends CommandName>(name: Name, args: CommandArgs<Name>): Promise<CommandResults[Name]> {
    return new Promise((resolve, reject) => {
      const id = `c${++this.commands}`
      if (!this.send({ type: 'command', id, name, args })) return reject(new CommandError('disconnected', 'Disconnected from Hobkin.'))
      this.waiting.set(id, { resolve: resolve as (value: unknown) => void, reject })
    })
  }
}

/** A drive never uses HostConnection.send: its receipts belong only to this admitted socket and owner. */
class SocketUiDrive {
  private home: string | null = null
  private ownerLive = false
  private owner: OwnerState | null = null
  private signIn: SignInState | null = null
  private liveModel = false
  private setupEpoch: string | null = null
  private connected = true
  private windowId: string | null = null
  private adapter?: WindowDrive
  private pending?: AbortController
  private deadlineTimer?: ReturnType<typeof setTimeout>
  /** Retain accepted identities for their usable lifetime; expired envelopes cannot run again. */
  private readonly seen = new Map<string, number>()

  private readonly factory: NonNullable<ConnectionOptions['createUiDrive']>
  private readonly socket: SocketLike
  private readonly current: () => boolean

  constructor(factory: NonNullable<ConnectionOptions['createUiDrive']>, socket: SocketLike, current: () => boolean) {
    this.factory = factory
    this.socket = socket
    this.current = current
  }

  observe(message: HostMessage): void {
    if (message.type === 'hello') {
      const home = message.protocol === PROTOCOL_VERSION && typeof message.home === 'string' && message.home ? message.home : null
      const live = message.owner?.state === 'live'
      // Hello is the identity boundary. The normal host sends it only once per socket.
      this.revoke()
      this.home = home
      this.ownerLive = live
      this.owner = message.owner ?? null
      this.signIn = message.signIn ?? null
      this.liveModel = message.model === 'live'
      this.setupEpoch = this.liveModel ? preOwnerSetupEpoch(this.owner, this.signIn, this.home) : null
      this.connected = true
    } else if (message.type === 'state' && this.home !== null) {
      if (message.owner) {
        this.owner = message.owner
        const live = message.owner.state === 'live'
        if (live !== this.ownerLive) this.revoke()
        this.ownerLive = live
      }
      if (message.signIn) this.signIn = message.signIn
      if (message.reset) {
        this.owner = message.owner ?? null
        this.signIn = message.signIn ?? null
      }
      const setupEpoch = this.liveModel ? preOwnerSetupEpoch(this.owner, this.signIn, this.home) : null
      if (setupEpoch !== this.setupEpoch || message.reset && setupEpoch) this.revoke()
      this.setupEpoch = setupEpoch
      if (message.set?.connection !== undefined) {
        const connected = message.set.connection === 'connected'
        if (connected !== this.connected) this.revoke()
        this.connected = connected
      }
    }
  }

  private revoke(): void {
    this.pending?.abort()
    this.pending = undefined
    clearTimeout(this.deadlineTimer)
    this.deadlineTimer = undefined
    const adapter = this.adapter
    this.adapter = undefined
    adapter?.dispose()
  }

  dispose(): void {
    this.home = null
    this.ownerLive = false
    this.owner = null
    this.signIn = null
    this.setupEpoch = null
    this.revoke()
  }

  request(request: UiDriveRequest): void {
    if (!this.current() || this.home === null) return
    // A malformed envelope cannot name a receipt; never reflect arbitrary text.
    if (!validId(request.id) || !validId(request.windowId) || this.seen.has(request.id)) return
    if (request.home !== this.home || (this.windowId !== null && request.windowId !== this.windowId)) return this.fail(request.id, 'stale')
    const now = Date.now()
    if (Object.keys(request).length !== 6 || !isUiDriveAction(request.action) || !Number.isSafeInteger(request.expiresAt)
        || request.expiresAt > now + UI_DRIVE_TIMEOUT_MS) return this.fail(request.id, 'invalid')
    if (request.expiresAt <= now) return this.fail(request.id, 'timeout')
    for (const [id, expiry] of this.seen) if (expiry <= now) this.seen.delete(id)
    // Never evict an unexpired identity to make room for another request.
    if (this.seen.size >= 1024) return this.fail(request.id, 'unavailable')
    this.seen.set(request.id, request.expiresAt)
    const setup = !this.ownerLive && this.setupEpoch !== null && isPreOwnerSetupAction(request.action)
    if ((!this.ownerLive && !setup) || !this.connected || this.pending) return this.fail(request.id, 'unavailable')
    this.windowId = request.windowId
    const pending = new AbortController()
    this.pending = pending
    void this.run(request, pending, request.expiresAt - now, setup ? this.setupEpoch : null)
  }

  private async run(request: UiDriveRequest, pending: AbortController, remaining: number, setupEpoch: string | null): Promise<void> {
    const active = () => this.current() && this.pending === pending && !pending.signal.aborted &&
      (setupEpoch === null ? this.ownerLive : !this.ownerLive && this.setupEpoch === setupEpoch)
    // The wire deadline survives suspension; the local monotonic deadline also resists a wall-clock rollback after admission.
    const deadline = performance.now() + remaining
    const timeout = () => {
      if (!active()) return
      pending.abort()
      this.pending = undefined
      clearTimeout(this.deadlineTimer)
      this.deadlineTimer = undefined
      this.fail(request.id, 'timeout')
    }
    const ready = () => {
      if (!active()) return false
      if (Date.now() >= request.expiresAt || performance.now() >= deadline) { timeout(); return false }
      return true
    }
    this.deadlineTimer = setTimeout(timeout, remaining)
    try {
      if (!ready()) return
      if (!this.adapter) {
        const adapter = await this.factory()
        if (!ready()) { adapter.dispose(); return }
        this.adapter = adapter
      }
      if (!ready()) return
      // These reviewed landings may do synchronous layout before a local effect. A queued abort
      // timer cannot interleave with layout, so give them this exact request's wire deadline.
      const action = request.action
      const result = action.kind === 'skills-drive' || action.kind === 'extensions-drive' || action.kind === 'memory-drive' || action.kind === 'memory-now-drive' || action.kind === 'native-window' || action.kind === 'alerts' || action.kind === 'update-window' || action.kind === 'open-proof' || action.kind === 'open-collection' || action.kind === 'open-report' || action.kind === 'report-browse' || action.kind === 'layout' || action.kind === 'history-window' || action.kind === 'chat-window' || action.kind === 'canvas-toolbar' || action.kind === 'browser-chrome' ||
        action.kind === 'setup-controls-window' || action.kind === 'setup-mac-window' || action.kind === 'setup-signin-window' || action.kind === 'setup-suggestions-window' || action.kind === 'model-picker-window' ||
        (action.kind === 'shell' && action.op === 'open-target' && action.target === 'canvas')
        ? await this.adapter.run(request.action, pending.signal, ready)
        : await this.adapter.run(request.action, pending.signal)
      if (ready()) {
        const queued=this.reply({ type: 'ui-receipt', id: request.id, ...result })
        if(queued&&action.kind==='native-window'&&action.op==='reload'&&result.ok&&result.view.nativeWindow?.effect==='reload-requested'){
          const stillReady=()=>active()&&Date.now()<request.expiresAt&&performance.now()<deadline&&(this.socket.readyState===undefined||this.socket.readyState===1)
          // A queued reply is not proof of delivery or reload completion. Never retry on a replacement socket.
          if(stillReady())try{this.adapter?.finishReload?.(pending.signal,stillReady)}catch{/* The queued receipt requested reload, not completed it. */}
        }
      }
    } catch {
      if (ready()) this.fail(request.id, 'unavailable')
    } finally {
      if (this.pending === pending) {
        this.pending = undefined
        clearTimeout(this.deadlineTimer)
        this.deadlineTimer = undefined
      }
    }
  }

  private fail(id: string, code: 'invalid' | 'stale' | 'unavailable' | 'timeout'): void {
    this.reply({ type: 'ui-receipt', id, ok: false, error: { code, message: 'The window request was not available.' } })
  }

  private reply(receipt: UiDriveReceipt): boolean {
    if (!this.current() || this.socket.readyState!==undefined&&this.socket.readyState!==1) return false
    try { this.socket.send(JSON.stringify(receipt));return true } catch { return false /* A closing socket cannot receive a receipt. Never retry. */ }
  }
}

const validId = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(id)
