import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface ChatSeat { home: string; dataRoot: string; epoch: string }
export type ChatAction = 'steer' | 'follow-up' | 'stop' | 'force' | 'continue'
export interface ChatRequest { target: string; requestId: string; text: string; action?: ChatAction; run?: string; generation?: string }
export type ChatStatus = 'accepted' | 'invalid' | 'unsupported' | 'cancelled' | 'stale' | 'conflict' | 'unknown'
export interface ChatTurn { run: string; generation: string; actions: ChatAction[] }
export interface ChatResult { status: ChatStatus; requestId?: string; target?: string; messageId?: string; run?: string; outcome?: ChatOutcome; turn?: ChatTurn }
export type ChatOutcome = 'queued' | 'accepted' | 'cancellation-requested' | 'stopped'
export interface ChatBinding { description?: string; dispatch: (text: string, id: string, guard: () => void) => Promise<{ run: string; outcome?: ChatOutcome }> }
export interface ChatOptions {
  capture: () => ChatSeat | null
  bind: (target: string, seat: ChatSeat, body?: ChatRequest) => ChatBinding | null
  inspect?: (target: string, seat: ChatSeat) => ChatTurn | null
  confirm?: (prompt: string, signal: AbortSignal) => Promise<boolean>
}
export const chatTarget = /^(?:main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/
const requestId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
export function isChatRequest(value: unknown): value is ChatRequest {
  if (!value || typeof value !== 'object') return false
  const { target: to, text, requestId: id, action, run, generation } = value as Partial<ChatRequest>
  const keys = Object.keys(value)
  if (action === undefined ? keys.length !== 3 || keys.some(key => !['target', 'text', 'requestId'].includes(key)) :
      keys.length !== 6 || keys.some(key => !['target', 'text', 'requestId', 'action', 'run', 'generation'].includes(key)) ||
      !['steer', 'follow-up', 'stop', 'force', 'continue'].includes(action) ||
      typeof run !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,195}$/.test(run) ||
      typeof generation !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,195}$/.test(generation)) return false
  // The whole message must fit in the native confirmation, with no invisible direction/control overrides.
  return typeof to === 'string' && chatTarget.test(to) && typeof id === 'string' && requestId.test(id) &&
    typeof text === 'string' && (action === 'stop' || action === 'force' ? text === '' : action === 'continue' ? text === 'Continue' : Boolean(text.trim())) && Buffer.byteLength(text) <= 2000 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text.replace(/\n/g, '')) && !/[\uD800-\uDFFF]/u.test(text)
}
function validDispatch(body: ChatRequest, dispatch: { run?: string; outcome?: ChatOutcome }, id: string) {
  if (typeof dispatch.run !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,195}$/.test(dispatch.run)) return false
  const { action, target, run } = body
  if (action === 'steer' || action === 'follow-up') return dispatch.run === run && ['queued', 'accepted'].includes(dispatch.outcome ?? '')
  if (action === 'stop' || action === 'force') return dispatch.run === run && (dispatch.outcome === 'stopped' || action === 'stop' && dispatch.outcome === 'cancellation-requested')
  if (action === 'continue') return dispatch.outcome === 'accepted' && (target === 'main:main' ? dispatch.run === id : target.startsWith('durable:') && dispatch.run !== run && new RegExp(`^hobkin:${target.slice(8)}:[1-9][0-9]*$`).test(dispatch.run))
  return dispatch.outcome === undefined && (target === 'main:main' ? dispatch.run === id : target.startsWith('job:') ? dispatch.run === target.slice(4) : new RegExp(`^hobkin:${target.slice(8)}:[1-9][0-9]*$`).test(dispatch.run))
}
/** Placement and engine labels are native observations, but their names can contain control characters. */
function nativeContext(description: string | undefined): string | null {
  if (description === undefined) return ''
  if (typeof description !== 'string' || Buffer.byteLength(description) > 2000) return null
  const printable = description.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\uD800-\uDFFF]/gu, character => `\\u{${character.codePointAt(0)!.toString(16)}}`)
  return Buffer.byteLength(printable) <= 4000 ? `\nNative context: ${printable}` : null
}
const stale = () => Object.assign(Error('Chat target changed.'), { code: 'CHAT_STALE' })
function sameSeat(a: ChatSeat, b: ChatSeat | null) {
  return b && a.home === b.home && a.dataRoot === b.dataRoot && a.epoch === b.epoch
}
function durableWrite(path: string, body: unknown) {
  const fd = openSync(path, 'wx', 0o600)
  try { writeFileSync(fd, JSON.stringify(body)); fsyncSync(fd) } finally { closeSync(fd) }
}
function syncDirectory(path: string) {
  const fd = openSync(path, 'r')
  try { fsyncSync(fd) } finally { closeSync(fd) }
}
// A reservation is never removed. A missing/partial completion is unknown, including across host restarts.
export class ChatSend {
  private readonly options: ChatOptions
  constructor(options: ChatOptions) { this.options = options }
  inspect(target: string, seat: ChatSeat): ChatResult {
    if (!chatTarget.test(target) || !sameSeat(seat, this.options.capture())) return { status: 'stale' }
    const turn = this.options.inspect?.(target, seat)
    return turn ? { status: 'accepted', target, turn } : { status: 'unsupported', target }
  }
  async run(body: ChatRequest, seat: ChatSeat, signal: AbortSignal): Promise<ChatResult> {
    if (!isChatRequest(body)) return { status: 'invalid' }
    const { target, requestId, text, action, run, generation } = body
    seat = { ...seat }
    const result = (status: ChatStatus): ChatResult => ({ status, requestId, target })
    const guard = () => { if (signal.aborted || !sameSeat(seat, this.options.capture())) throw stale() }
    const signature = digest(JSON.stringify(action ? [target, text, action, run, generation] : [target, text]))
    // Keep replay evidence in the verified home, not a replaceable/migratable runtime data directory.
    const directory = join(seat.home, 'chat-send-receipts')
    const path = join(directory, digest(requestId)), completed = `${path}.result`
    let dispatching = false
    try {
      guard()
      mkdirSync(directory, { mode: 0o700, recursive: true })
      const stat = lstatSync(directory)
      if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0) return result('unknown')
      guard()
      const messageId = randomUUID()
      try { durableWrite(path, { signature, messageId }) }
      catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) return result('unknown')
        let prior: { signature?: string; messageId?: string }
        try { prior = JSON.parse(readFileSync(path, 'utf8')) } catch { return result('unknown') }
        if (typeof prior?.signature !== 'string') return result('unknown')
        if (prior.signature !== signature) return result('conflict')
        try {
          const receipt: ChatResult = JSON.parse(readFileSync(completed, 'utf8'))
          if (!receipt || !['accepted', 'unsupported', 'cancelled', 'stale'].includes(receipt.status) || receipt.requestId !== requestId || receipt.target !== target) return result('unknown')
          if (receipt.status === 'accepted' && (receipt.messageId !== prior.messageId || !validDispatch(body, receipt, prior.messageId ?? ''))) return result('unknown')
          return receipt.status === 'accepted' ? { ...result('accepted'), messageId: receipt.messageId, run: receipt.run, ...(receipt.outcome ? { outcome: receipt.outcome } : {}) } : result(receipt.status)
        } catch { return result('unknown') }
      }
      syncDirectory(directory); syncDirectory(seat.home)
      const finish = (receipt: ChatResult) => {
        // Do not write into a replaced home. A reservation without a receipt remains unknown.
        guard(); durableWrite(completed, receipt); syncDirectory(directory); return receipt
      }
      if (!this.options.confirm) return finish(result('unsupported'))
      const binding = this.options.bind(target, seat, body)
      if (!binding) {
        const current = action && this.options.inspect?.(target, seat)
        return finish(result(current && (current.run !== run || current.generation !== generation) ? 'stale' : 'unsupported'))
      }
      const context = nativeContext(binding.description)
      if (context === null) return finish(result('unsupported'))
      const prompt = `${action ? `Confirm ${action} on exact turn ${run} (${generation})?` : "Send as the human user?"}\nHome: ${seat.home}\nRecipient: ${target}\nRequest: ${requestId}${context}\n\nMessage (${Buffer.byteLength(text)} bytes):\n${text}\n\n— End of message —`
      if (!await this.options.confirm(prompt, signal)) return finish(result('cancelled'))
      guard()
      let dispatch: { run: string; outcome?: ChatOutcome }
      dispatching = true
      try { dispatch = await binding.dispatch(text, messageId, guard) }
      catch (error) {
        if (typeof error === 'object' && error && 'code' in error && error.code === 'CHAT_STALE') return finish(result('stale'))
        return result('unknown')
      }
      if (!dispatch || !validDispatch(body, dispatch, messageId)) return result('unknown')
      return finish({ ...result('accepted'), messageId, run: dispatch.run, ...(dispatch.outcome ? { outcome: dispatch.outcome } : {}) })
    } catch (error) {
      return result(typeof error === 'object' && error && 'code' in error && error.code === 'CHAT_STALE' ? (dispatching ? 'unknown' : 'stale') : 'unknown')
    }
  }
}
