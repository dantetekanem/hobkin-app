import { realpathSync, statSync } from 'node:fs'
import { BLOG_ILLUSTRATION_LIFETIME_MS, BLOG_ILLUSTRATION_USAGE, parseBlogIllustration } from '#shared/protocol/blog-illustration.ts'
import type { CommandFailure, ResultMessage } from '#shared/protocol/messages.ts'
import type { AgentLaunchSeat } from './agent-launch-http.ts'

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u
const TITLE = 'Blog illustration'
const MAX_RECEIPTS = 4096

/** Wire origin is the app parent's private stdin, never command arguments, the CLI, or any model. */
export function nativeBlogIllustration(seat: Pick<AgentLaunchSeat, 'capture' | 'start'>, now = () => Date.now()) {
  let epoch: string | undefined
  const consumed = new Set<string>()
  return async (frame: string, signal: AbortSignal, sameWindow = () => true): Promise<ResultMessage | null> => {
    // Allow for JSON escaping by the parent; the decoded command has a much smaller byte limit.
    if (frame.length > 80_000) return null
    let value: unknown
    try { value = JSON.parse(frame) } catch { return null }
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 4) return null
    const { id, epoch: askedEpoch, submittedAt, request } = value as Record<string, unknown>
    if (typeof id !== 'string' || !UUID.test(id) || typeof askedEpoch !== 'string' || !UUID.test(askedEpoch) ||
      typeof submittedAt !== 'number' || !Number.isSafeInteger(submittedAt) || typeof request !== 'string') return null

    const refused = (code: CommandFailure, message: string): ResultMessage => ({ type: 'result', id, ok: false, error: { code, message } })
    const stale = () => refused('unavailable', 'The illustration launch expired or the Hobkin window changed. Nothing started.')
    const left = submittedAt + BLOG_ILLUSTRATION_LIFETIME_MS - now()
    const binding = seat.capture()
    if (!binding || binding.epoch !== askedEpoch || signal.aborted || !sameWindow() || left <= 0 || left > BLOG_ILLUSTRATION_LIFETIME_MS) return stale()

    // Keep spent IDs for this whole owner epoch, even when their launch failed. A replay gets no second receipt.
    if (epoch !== binding.epoch) { epoch = binding.epoch; consumed.clear() }
    if (consumed.has(id)) return null
    if (consumed.size >= MAX_RECEIPTS) return refused('unavailable', 'The native illustration launch limit was reached. Nothing started.')
    consumed.add(id)
    const args = parseBlogIllustration(request)
    if (!args) return refused('invalid-arguments', BLOG_ILLUSTRATION_USAGE)

    const { cwd, text } = args
    const folder = () => {
      if (cwd === '/' || realpathSync(cwd) !== cwd) throw Error('Not a canonical project folder.')
      const stat = statSync(cwd, { bigint: true })
      if (!stat.isDirectory()) throw Error('Not a project folder.')
      return stat
    }
    const assertPlacement = (() => {
      try {
        const { dev, ino } = folder()
        return () => {
          if (!sameWindow()) throw Error('The illustration window changed.')
          const current = folder()
          if (current.dev !== dev || current.ino !== ino) throw Error('The illustration folder changed.')
        }
      } catch { return null }
    })()
    if (!assertPlacement) return refused('invalid-arguments', 'Use the full, resolved path to the blog folder, not a link. Nothing started.')

    const engine = { kind: 'antigravity' as const }
    const lifetime = AbortSignal.any([signal, AbortSignal.timeout(left)])
    const unknown = () => refused('failed', 'The illustration launch could not be confirmed. Check Agents before trying again.')
    try {
      const done = await seat.start({ cwd, text, engine, title: TITLE }, binding,
        { cwd, engine, title: TITLE, firstMessage: 'send', grant: 'none', transfer: [] }, undefined, lifetime, assertPlacement)
      if (lifetime.aborted || !/^[a-f0-9]{8}$/u.test(done.id) || done.run !== `hobkin:${done.id}:1`) return unknown()
      return { type: 'result', id, ok: true, value: { id: done.id, run: done.run } }
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'LAUNCH_REFUSED') {
        return refused('unavailable', 'Antigravity or the selected blog folder is no longer available. Nothing started.')
      }
      return unknown()
    }
  }
}
