import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import { teamsAgentsOf } from '../../ui/src/features/teams/rules.ts'

export type ChildAction = 'message' | 'interrupt' | 'stop'
interface ChildIntent { owner: string; child: string; lifecycle: string; action: ChildAction; text?: string }
export interface ChildSeat {
  home: string; dataRoot: string; epoch: string; snapshot: Pick<Partial<WireSnapshot>, 'hobkins' | 'teamsAgents'>
  send(id: string, run: string, target: { action: ChildAction; lifecycle: string; name: string; text?: string }, guard: () => boolean): Promise<unknown>
}
const ownerPattern = /^durable:[a-f0-9]{8}$/
const identity = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/
const ordinary = (v: unknown, max: number): v is string => typeof v === 'string' && !!v.trim() && v.length <= max && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v)
function targetOf(seat: ChildSeat, intent: ChildIntent) {
  const durable = seat.snapshot.hobkins?.filter(row => `durable:${row.id}` === intent.owner)
  if (durable?.length !== 1) return null
  const record = durable[0]!
  if (record.state !== 'working' || !record.run) return null
  const rows = teamsAgentsOf(seat.snapshot.teamsAgents, [record.run]).filter(row => `teams:${row.id}` === intent.child)
  if (rows.length !== 1) return null
  const child = rows[0]!
  if (child.state !== 'running' || child.lifecycle !== intent.lifecycle || !ordinary(child.name, 120)) return null
  return { id: record.id, run: record.run, createdAt: record.createdAt, turn: record.turns, name: child.name, lifecycle: child.lifecycle, startedAt: child.startedAt }
}

/** The only child action endpoint. Exact native roster, independent approval, no generic dispatch or response text. */
export function agentChildHttp(token: string, capture: () => ChildSeat | null, confirm?: (prompt: string, signal: AbortSignal) => Promise<boolean>) {
  const expected = Buffer.from(`Bearer ${token}`), pending = new Set<string>()
  return (req: IncomingMessage, res: ServerResponse) => {
    if (req.url !== '/agents/child') return false
    const replyJson = (status: number, json: string) => { if (!res.destroyed && !res.writableEnded) res.writeHead(status, {'content-type':'application/json','cache-control':'no-store','connection':'close'}).end(json); return true }
    const reply = (status: number, body: object) => replyJson(status, JSON.stringify(body))
    const refuse = (status: number, code: string) => reply(status, {ok:false,code})
    const { remoteAddress, localPort } = req.socket
    if (req.headers.origin !== undefined || !['127.0.0.1','::ffff:127.0.0.1'].includes(remoteAddress ?? '') || ![`127.0.0.1:${localPort}`,`localhost:${localPort}`].includes(req.headers.host ?? '')) return refuse(403,'forbidden')
    if (req.method !== 'POST') return refuse(405,'invalid')
    const auth = Buffer.from(req.headers.authorization ?? '')
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return refuse(401,'unauthorized')
    const seat = capture()
    if (!seat || req.headers['x-hobkin-home'] !== encodeURIComponent(seat.home) || req.headers['x-hobkin-data-root'] !== encodeURIComponent(seat.dataRoot)) return refuse(409,'unavailable')
    if (!confirm) return refuse(503,'unsupported')
    if (req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refuse(415,'invalid')
    const controller = new AbortController(), chunks: Buffer[] = []
    let size = 0
    const timer = setTimeout(() => { controller.abort(); refuse(408,'invalid') }, 2000)
    res.once('close', () => { clearTimeout(timer); controller.abort() })
    req.once('error', () => { clearTimeout(timer); controller.abort(); refuse(400,'invalid') })
    req.on('data', (chunk: Buffer) => { if (controller.signal.aborted) return; size += chunk.length; if (size > 35000) { controller.abort(); clearTimeout(timer); refuse(413,'invalid') } else chunks.push(chunk) })
    req.once('end', () => {
      clearTimeout(timer)
      if (controller.signal.aborted) return
      let body: ChildIntent
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { refuse(400,'invalid'); return }
      if (!body || typeof body !== 'object' || !['message','interrupt','stop'].includes(body.action) || Object.keys(body).length !== (body.action === 'message' ? 5 : 4) || typeof body.owner !== 'string' || !ownerPattern.test(body.owner) || typeof body.child !== 'string' || !identity.test(body.child) || typeof body.lifecycle !== 'string' || !identity.test(body.lifecycle) || (body.action === 'message' ? !ordinary(body.text,8000) : body.text !== undefined)) { refuse(400,'invalid'); return }
      const initial = targetOf(seat, body)
      if (!initial) { refuse(409,'stale'); return }
      const key = `${seat.epoch}:${initial.run}:${initial.lifecycle}`
      const initialJson = JSON.stringify(initial)
      const guard = () => { const now = capture(); return !controller.signal.aborted && !!now && now.home === seat.home && now.dataRoot === seat.dataRoot && now.epoch === seat.epoch && JSON.stringify(targetOf(now, body)) === initialJson }
      const apply = async () => {
        if (!guard()) return refuse(409,'stale')
        if (pending.has(key)) return refuse(409,'busy')
        pending.add(key)
        try {
          const prompt = `${body.action} Teams child ${body.child} of ${body.owner}, lifecycle ${body.lifecycle}?${body.action === 'message' ? `\nMessage: ${body.text}` : ''}`
          if (!await confirm(prompt, controller.signal)) return refuse(409,'declined')
          if (!guard()) return refuse(409,'stale')
          await seat.send(initial.id, initial.run, { action: body.action, lifecycle: initial.lifecycle!, name: initial.name, ...(body.action === 'message' ? {text:body.text} : {}) }, guard)
          const json = JSON.stringify({ok:true,home:seat.home,owner:body.owner,child:body.child,lifecycle:body.lifecycle,status:'requested',action:body.action})
          return json.includes(token) ? refuse(503,'indeterminate') : replyJson(200,json)
        } finally { pending.delete(key) }
      }
      void apply().catch(() => refuse(503,'indeterminate'))
    })
    return true
  }
}
