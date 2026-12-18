import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { guardedTimingChange, parseRoutineTiming, runHostRoutineTiming, type VersionedTimingEdit } from 'hobkin/src/cli/routine-timing.mjs'

export type { VersionedTimingEdit }
export interface RoutineTimingSeat {
  home: string
  dataRoot: string
  epoch: string
  /** Uses the native runner's serialized change; guard must be called at the actual mutation. */
  save(id: string, change: VersionedTimingEdit, guard: () => void): Promise<unknown>
}
const sameSeat = (a: RoutineTimingSeat, b: RoutineTimingSeat | null) => b && a.home === b.home && a.dataRoot === b.dataRoot && a.epoch === b.epoch
const refused = (code: 'invalid' | 'stale' | 'unavailable' | 'declined' | 'indeterminate') => ({ ok: false as const, code })

/** A closed, authenticated endpoint. The payload cannot invoke generic host commands or select a filesystem path. */
export function routineTimingHttp(token: string, capture: () => RoutineTimingSeat | null, confirm?: (prompt: string, signal: AbortSignal) => Promise<boolean>) {
  const expected = Buffer.from(`Bearer ${token}`)
  const pending = new Set<string>()
  return (req: IncomingMessage, res: ServerResponse): boolean => {
    if (req.url !== '/routine-timing') return false
    const reply = (status: number, body: object) => {
      if (!res.destroyed && !res.writableEnded) {
        const encoded = JSON.stringify(body)
        if (encoded.includes(token) || Buffer.byteLength(encoded) > 65536) res.writeHead(503, { 'content-type': 'application/json' }).end(JSON.stringify(refused('indeterminate')))
        else res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(encoded)
      }
      return true
    }
    const reject = (status: number) => reply(status, refused('invalid'))
    const { remoteAddress, localPort } = req.socket
    if (req.headers.origin !== undefined || !['127.0.0.1', '::ffff:127.0.0.1'].includes(remoteAddress ?? '') || ![`127.0.0.1:${localPort}`, `localhost:${localPort}`].includes(req.headers.host ?? '')) return reject(403)
    if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return reject(405)
    const actual = Buffer.from(req.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return reject(401)
    const controller = new AbortController(), chunks: Buffer[] = []
    let size = 0
    const timer = setTimeout(() => { controller.abort(); reject(408) }, 2000)
    res.once('close', () => { clearTimeout(timer); controller.abort() })
    req.once('error', () => { clearTimeout(timer); controller.abort(); reject(400) })
    req.on('data', (chunk: Buffer) => {
      if (controller.signal.aborted) return
      size += chunk.length
      if (size > 32768) { controller.abort(); clearTimeout(timer); reject(413) } else chunks.push(chunk)
    })
    req.once('end', () => {
      clearTimeout(timer)
      if (controller.signal.aborted) return
      let args: string[]
      let parsed: ReturnType<typeof parseRoutineTiming>
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
        if (!body || Object.keys(body).length !== 1 || !Array.isArray(body.args) || body.args.length > 650 || body.args.some((arg: unknown) => typeof arg !== 'string')) throw Error()
        args = body.args
        parsed = parseRoutineTiming(args)
      } catch { reject(400); return }
      let seat: RoutineTimingSeat | null
      try { seat = capture() } catch { reply(503, refused('unavailable')); return }
      if (!seat || req.headers['x-hobkin-home'] !== encodeURIComponent(seat.home) || req.headers['x-hobkin-data-root'] !== encodeURIComponent(seat.dataRoot)) { reply(409, refused('stale')); return }
      const key = `${seat.epoch}:${parsed.id}`
      const latest = () => !controller.signal.aborted && sameSeat(seat, capture())
      const guard = () => { if (!latest()) throw Error('The selected Hobkin home changed.') }
      if (parsed.save && (!confirm || pending.has(key))) { reply(409, refused('unavailable')); return }
      if (parsed.save) pending.add(key)
      void (async () => {
        let attempted = false
        try {
          guard()
          if (parsed.save) {
            const preview = await runHostRoutineTiming(seat.dataRoot, args.filter(argument => argument !== '--save'))
            guard()
            const prompt = `Save timing for exact routine ${preview.id} (${preview.timezone}) only?\nOriginal definition: ${preview.expectedDefinition}\nNew timing: ${JSON.stringify(preview.timing)}\nCalendar preview: ${preview.previewOccurrence ?? 'none'}\nThis edits the routine definition. It does not run or enable it.`
            if (!confirm || prompt.length > 24000 || !await confirm(prompt, controller.signal)) { reply(409, refused('declined')); return }
            guard()
          }
          const result = await runHostRoutineTiming(seat.dataRoot, args, { save: async (id, change) => {
            guard(); attempted = true
            return seat.save(id, guardedTimingChange(change, guard), guard)
          } })
          guard()
          reply(200, { ok: true, home: seat.home, result })
        } catch (error) {
          const stale = error instanceof Error && /definition changed|home changed|current routine/i.test(error.message)
          reply(409, refused(stale ? 'stale' : attempted ? 'indeterminate' : 'invalid'))
        } finally { if (parsed.save) pending.delete(key) }
      })()
    })
    return true
  }
}
