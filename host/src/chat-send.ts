import { createHash, randomUUID } from 'node:crypto'
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface ChatSeat { home: string; dataRoot: string; epoch: string }
export interface ChatRequest { target: string; requestId: string; text: string }
export type ChatStatus = 'accepted' | 'invalid' | 'unsupported' | 'cancelled' | 'stale' | 'conflict' | 'unknown'
export interface ChatResult { status: ChatStatus; requestId?: string; target?: string; messageId?: string; run?: string }
export interface ChatBinding { dispatch: (text: string, id: string, guard: () => void) => Promise<{ run: string }> }
export interface ChatOptions {
  capture: () => ChatSeat | null
  bind: (target: string, seat: ChatSeat) => ChatBinding | null
  confirm?: (prompt: string, signal: AbortSignal) => Promise<boolean>
}
const target = /^(?:main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/
const requestId = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const digest = (text: string) => createHash('sha256').update(text).digest('hex')
export function isChatRequest(value: unknown): value is ChatRequest {
  if (!value || typeof value !== 'object' || Object.keys(value).length !== 3) return false
  const { target: to, text, requestId: id } = value as Partial<ChatRequest>
  // The whole message must fit in the native confirmation, with no invisible direction/control overrides.
  return typeof to === 'string' && target.test(to) && typeof id === 'string' && requestId.test(id) &&
    typeof text === 'string' && Boolean(text.trim()) && Buffer.byteLength(text) <= 2000 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text.replace(/\n/g, '')) && !/[\uD800-\uDFFF]/u.test(text)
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
  async run(body: ChatRequest, seat: ChatSeat, signal: AbortSignal): Promise<ChatResult> {
    if (!isChatRequest(body)) return { status: 'invalid' }
    const { target, requestId, text } = body
    seat = { ...seat }
    const result = (status: ChatStatus): ChatResult => ({ status, requestId, target })
    const guard = () => { if (signal.aborted || !sameSeat(seat, this.options.capture())) throw stale() }
    const signature = digest(JSON.stringify([target, text]))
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
          if (receipt.status === 'accepted' && (receipt.messageId !== prior.messageId || typeof receipt.run !== 'string')) return result('unknown')
          return receipt.status === 'accepted' ? { ...result('accepted'), messageId: receipt.messageId, run: receipt.run } : result(receipt.status)
        } catch { return result('unknown') }
      }
      syncDirectory(directory); syncDirectory(seat.home)
      const finish = (receipt: ChatResult) => {
        // Do not write into a replaced home. A reservation without a receipt remains unknown.
        guard(); durableWrite(completed, receipt); syncDirectory(directory); return receipt
      }
      if (!this.options.confirm) return finish(result('unsupported'))
      const binding = this.options.bind(target, seat)
      if (!binding) return finish(result('unsupported'))
      const prompt = `Send as the human user?\nHome: ${seat.home}\nRecipient: ${target}\nRequest: ${requestId}\n\nMessage (${Buffer.byteLength(text)} bytes):\n${text}\n\n— End of message —`
      if (!await this.options.confirm(prompt, signal)) return finish(result('cancelled'))
      guard()
      let dispatch: { run: string }
      dispatching = true
      try { dispatch = await binding.dispatch(text, messageId, guard) }
      catch (error) {
        if (typeof error === 'object' && error && 'code' in error && error.code === 'CHAT_STALE') return finish(result('stale'))
        return result('unknown')
      }
      if (!dispatch || typeof dispatch.run !== 'string' || !(target === 'main:main' ? dispatch.run === messageId : target.startsWith('job:') ? dispatch.run === target.slice(4) : new RegExp(`^hobkin:${target.slice(8)}:[1-9][0-9]*$`).test(dispatch.run))) return result('unknown')
      return finish({ ...result('accepted'), messageId, run: dispatch.run })
    } catch (error) {
      return result(typeof error === 'object' && error && 'code' in error && error.code === 'CHAT_STALE' ? (dispatching ? 'unknown' : 'stale') : 'unknown')
    }
  }
}
