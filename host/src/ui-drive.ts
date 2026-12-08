import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import type { RawData, WebSocket } from 'ws'
import { isUiDriveScreen, isUiDriveView, UI_DRIVE_TIMEOUT_MS, type UiDriveAction, type UiDriveRequest, type UiDriveView } from '#shared/protocol/ui-drive.ts'

const errors = {
  'no-window': 'No connected Hobkin window supports this request.',
  'ambiguous-window': 'More than one Hobkin window is connected.',
  stale: 'The home, window, or its view changed. Read the current window again.',
  unavailable: 'The window is not available for this request.',
  invalid: 'Invalid window request or receipt.',
  timeout: 'The window request timed out. It was not retried.',
  unauthorized: 'The host did not accept these credentials.',
  forbidden: 'This endpoint is only for local CLI requests.',
} as const
export type UiDriveError = keyof typeof errors
export const uiDriveFailure = (code: UiDriveError) => ({ ok: false as const, error: { code, message: errors[code] } })
export type UiDriveResult = { ok: true; windowId: string; home: string; view: UiDriveView } | ReturnType<typeof uiDriveFailure>

interface WindowSeat {
  id: string
  epoch: string | null
  revision: number
  /** Still set after a timeout: until its receipt or disconnect we cannot know this window has finished. */
  outstanding: string | null
}

interface Pending {
  socket: WebSocket
  seat: WindowSeat
  request: UiDriveRequest
  canonicalHome: string
  expires: number
  timer: NodeJS.Timeout
  resolve: (result: UiDriveResult) => void
}

const bytesOf = (data: RawData | string) => typeof data === 'string' ? Buffer.byteLength(data) : Array.isArray(data) ? data.reduce((n, b) => n + b.byteLength, 0) : data.byteLength
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

/** One private, non-replayed request; never use the state/broadcast channel for a window action. */
export class UiDrive {
  private readonly root: string
  private readonly captureEpoch: () => string | null
  private readonly timeoutMs: number
  private canonical: string | null = null
  private readonly seats = new Map<WebSocket, WindowSeat>()
  private pending: Pending | null = null
  private closed = false

  constructor({ root, captureEpoch, timeoutMs = UI_DRIVE_TIMEOUT_MS }: { root: string; captureEpoch: () => string | null; timeoutMs?: number }) {
    this.root = root
    this.captureEpoch = captureEpoch
    this.timeoutMs = timeoutMs
    this.pinHome()
  }

  /** A new home need not exist until host.json is written. Pin it at startup, never on a CLI request. */
  pinHome(): void {
    try { this.canonical ??= realpathSync(this.root) } catch { /* Without a pinned home no request is served. */ }
  }

  /** Canonical configured workspace, not the app's data subdirectory and never a path from the client. */
  get home(): string | null {
    try { return this.canonical === realpathSync(this.root) ? this.canonical : null }
    catch { return null }
  }

  /** Called only after the host's usual origin + token admission. Voice and browser paths never opt in. */
  open(socket: WebSocket, address: string | undefined): void {
    const url = new URL(address ?? '/', 'http://127.0.0.1')
    const ui = url.searchParams.getAll('ui')
    if (this.closed || url.pathname !== '/' || ui.length !== 1 || ui[0] !== '1') return
    if (this.pending) this.finish(this.pending, uiDriveFailure('stale'))
    this.seats.set(socket, { id: randomUUID(), epoch: this.captureEpoch(), revision: -1, outstanding: null })
    socket.once('close', () => {
      this.seats.delete(socket)
      if (this.pending?.socket === socket) this.finish(this.pending, uiDriveFailure('stale'))
    })
  }

  async run(action: UiDriveAction, canonicalHome: string): Promise<UiDriveResult> {
    if (this.closed) return uiDriveFailure('unavailable')
    if (this.home !== canonicalHome) return uiDriveFailure('stale')
    let target: [WebSocket, WindowSeat] | null = null
    for (const entry of this.seats) {
      if (entry[0].readyState !== entry[0].OPEN) continue
      if (target) return uiDriveFailure('ambiguous-window')
      target = entry
    }
    if (!target) return uiDriveFailure('no-window')
    const [socket, seat] = target
    if (this.pending || seat.outstanding) return uiDriveFailure('unavailable')
    const epoch = this.captureEpoch()
    if (!epoch) return uiDriveFailure('unavailable')
    seat.epoch ??= epoch // hello may have been sent while the home was still opening
    if (seat.epoch !== epoch) return uiDriveFailure('stale')
    const expires = performance.now() + this.timeoutMs
    const request: UiDriveRequest = { type: 'ui-request', id: randomUUID(), windowId: seat.id, home: this.root, action, expiresAt: Date.now() + this.timeoutMs }
    return new Promise(resolve => {
      const call: Pending = { socket, seat, request, canonicalHome, resolve, expires,
        timer: setTimeout(() => this.finish(call, uiDriveFailure('timeout')), this.timeoutMs),
      }
      this.pending = call
      seat.outstanding = request.id
      try { socket.send(JSON.stringify(request), error => { if (error) this.finish(call, uiDriveFailure('unavailable')) }) }
      catch { this.finish(call, uiDriveFailure('unavailable')) }
    })
  }

  receipt(socket: WebSocket, message: unknown, raw: RawData | string): void {
    const seat = this.seats.get(socket)
    if (!seat || !seat.outstanding || !record(message) || message.type !== 'ui-receipt' || message.id !== seat.outstanding) return
    seat.outstanding = null
    const call = this.pending
    if (!call || call.socket !== socket || call.request.id !== message.id) return // late or already settled
    const fail = (code: UiDriveError) => this.finish(call, uiDriveFailure(code))
    if (performance.now() >= call.expires || Date.now() >= call.request.expiresAt) return fail('timeout')
    if (socket.readyState !== socket.OPEN || seat.epoch !== this.captureEpoch() || this.home !== call.canonicalHome) return fail('stale')
    if (bytesOf(raw) > 64 * 1024 || Object.keys(message).length !== 4) return fail('invalid')
    if (message.ok === false) {
      const { error } = message
      if (!record(error) || Object.keys(error).length !== 2 || typeof error.message !== 'string' || error.message.length > 256) return fail('invalid')
      // Never echo an arbitrary code, message, DOM text, or exception from the window.
      switch (error.code) {
        case 'stale': case 'unavailable': case 'timeout': return fail(error.code)
        default: return fail('invalid')
      }
    }
    const { view } = message
    if (message.ok !== true || !isUiDriveView(view)) return fail('invalid')
    const { action } = call.request
    if (!view.visible && action.kind !== 'state') return fail('unavailable')
    if (view.overlay && (action.kind === 'open' || action.kind === 'click' || (action.kind === 'read' && view.controls?.length))) return fail('unavailable')
    if (action.kind === 'click' && !isUiDriveScreen(view.screen)) return fail('invalid')
    if (action.kind === 'read' && !view.controls) return fail('invalid')
    if (view.revision < seat.revision || (action.kind === 'open' && view.screen !== action.screen)) return fail('stale')
    seat.revision = view.revision
    const observed = view.visible ? view : { screen: view.screen, revision: view.revision, visible: false, focus: null, overlay: null, selection: null }
    this.finish(call, { ok: true, windowId: seat.id, home: call.canonicalHome, view: observed })
  }

  private finish(call: Pending, result: UiDriveResult): void {
    if (this.pending !== call) return
    clearTimeout(call.timer)
    this.pending = null
    call.resolve(result)
  }

  close(): void {
    this.closed = true
    if (this.pending) this.finish(this.pending, uiDriveFailure('unavailable'))
    this.seats.clear()
  }
}
