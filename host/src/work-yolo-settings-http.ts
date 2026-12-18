import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { applyYoloSettings, inspectYoloSettings, isYoloSettingsRequest, type YoloScope, type YoloSettingsRequest } from '../../packages/hobkin/src/cli/work/yolo-settings.mjs'
import type { WorkInspectSeat } from './work-inspect-http.ts'

const MAX_BODY = 24 * 1024
const MAX_RESPONSE = 2 * 1024 * 1024
const hash = (data: unknown) => createHash('sha256').update(JSON.stringify(data)).digest('hex')
const sameSeat = (a: WorkInspectSeat, b: WorkInspectSeat | null) => !!b && a.home === b.home && a.epoch === b.epoch && a.dataRoot === b.dataRoot && a.app === b.app
// Render stored text literally (including control and direction-changing characters). Never interpret it as native UI markup.
const literal = (value: unknown) => JSON.stringify(value).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, c => `\\u{${c.codePointAt(0)!.toString(16)}}`)
interface Ticket { seat: WorkInspectSeat; intent: string; fingerprint: string; expires: number }

type Confirmation = (prompt: string, signal: AbortSignal) => Promise<boolean>

/** Preview tickets are not authority. Only a new, exact, genuine native approval permits the canonical setters. */
export function workYoloSettingsHttp(token: string, capture: () => WorkInspectSeat | null, confirm?: Confirmation) {
  const expected = Buffer.from(`Bearer ${token}`)
  const tickets = new Map<string, Ticket>()
  let busy = false
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url !== '/work/yolo-settings') return false
    const reply = (status: number, body: object) => {
      if (response.destroyed || response.writableEnded) return
      let text = JSON.stringify(body)
      if (text.includes(token) || Buffer.byteLength(text) > MAX_RESPONSE) { status = 503; text = '{"ok":false,"error":{"code":"unconfirmed"}}' }
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', 'connection': 'close' }).end(text)
    }
    const refuse = (status: number, code: string) => { reply(status, { ok: false, error: { code } }); return true }
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1') || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse(403, 'forbidden')
    if (request.method !== 'POST') return refuse(405, 'invalid')
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401, 'unauthorized')
    const captured = capture()
    if (!captured || request.headers['x-hobkin-home'] !== encodeURIComponent(captured.home)) return refuse(409, 'stale')
    const seat = { ...captured }
    if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refuse(415, 'invalid')
    if (Number(request.headers['content-length']) > MAX_BODY) return refuse(413, 'invalid')
    const stop = new AbortController()
    let reading = true, size = 0
    const chunks: Buffer[] = []
    const finish = () => { reading = false; clearTimeout(timer); chunks.length = 0 }
    const timer = setTimeout(() => { finish(); refuse(408, 'cancelled') }, 2000)
    response.once('close', () => { finish(); stop.abort() })
    request.once('error', () => { finish(); stop.abort(); refuse(400, 'invalid') })
    request.on('data', (chunk: Buffer) => {
      if (!reading) return
      size += chunk.length
      if (size > MAX_BODY) { finish(); refuse(413, 'invalid'); return }
      chunks.push(chunk)
    })
    request.once('end', () => {
      if (!reading) return
      let body: unknown
      try { body = JSON.parse(Buffer.concat(chunks, size).toString('utf8')) } catch { finish(); refuse(400,'invalid'); return }
      finish()
      if (!isYoloSettingsRequest(body)) { refuse(400,'invalid'); return }
      void serve(body).catch(() => refuse(503,'unconfirmed'))
    })
    async function serve(body: YoloSettingsRequest) {
      if (stop.signal.aborted || !seat || !sameSeat(seat,capture())) return refuse(409,'stale')
      const generation = body.action === 'show' ? undefined : body.confirm
      const ticket = generation ? tickets.get(generation) : undefined
      if (generation) tickets.delete(generation)
      const observed = inspectYoloSettings(seat.dataRoot,body)
      const receipt = {ok:true,home:seat.home,epoch:seat.epoch,action:body.action,project:body.project}
      if (observed.status === 'unsupported') return reply(200,{...receipt,status:'unsupported',legacy:observed.legacy ?? null,reason:observed.reason ?? 'YOLO settings are unavailable in this scope.'})
      if (observed.status === 'invalid') return refuse(400,'invalid')
      if (observed.status === 'stale') return refuse(409,'stale')
      if (observed.status === 'read') return reply(200,{...receipt,status:'read',shown:observed.shown})
      if (observed.status !== 'preview' || body.action === 'show') return refuse(503,'unconfirmed')
      const {confirm: _confirmation,...intent} = body
      const key = hash(intent), fingerprint = hash(observed.identity)
      const details = {field:observed.field,diff:observed.diff,effect:observed.effect}
      const prompt = `Confirm this exact YOLO change in ${literal(seat.home)}:\n${observed.field}\n${observed.diff.map(d=>`${literal(d.project ?? 'All projects')}: ${literal(d.before)} → ${literal(d.after)}`).join('\n')}\n${observed.effect}\nNo Work tick, merge, or deploy is requested now.`
      const handoff = `Work → YOLO → ${body.action === 'switch' ? body.project === null ? 'main switch' : `project ${body.project} switch` : `Settings → ${body.project ?? 'All projects'} → ${observed.field}`}`
      if (!generation) {
        // Do not present a truncated native prompt or issue a ticket that cannot be genuinely confirmed.
        if (prompt.length > 3000) return reply(200,{...receipt,status:'handoff',...details,handoff,reason:'Exact diff is too long for the native approval dialog.'})
        if (!confirm) return reply(200,{...receipt,status:'handoff',...details,handoff,reason:'Native user confirmation is not available on this host.'})
        for (const [id,t] of tickets) if (t.expires <= Date.now()) tickets.delete(id)
        if (tickets.size >= 128) tickets.delete(tickets.keys().next().value!)
        const version = randomUUID()
        tickets.set(version,{seat,intent:key,fingerprint,expires:Date.now()+60_000})
        return reply(200,{...receipt,status:'preview',...details,version})
      }
      if (!ticket || ticket.expires <= Date.now() || !sameSeat(ticket.seat,seat) || ticket.intent !== key || ticket.fingerprint !== fingerprint) return refuse(409,'stale')
      if (!confirm || prompt.length > 3000) return refuse(503,'unavailable')
      if (busy) return refuse(409,'busy')
      busy = true
      const signal = AbortSignal.any([stop.signal,AbortSignal.timeout(60_000)])
      let rejected: string | undefined
      const guard = () => {
        if (signal.aborted) rejected = 'cancelled'
        else if (!sameSeat(seat,capture())) rejected = 'stale'
        else {
          const fresh = inspectYoloSettings(seat.dataRoot,body)
          if (fresh.status !== 'preview' || hash(fresh.identity) !== fingerprint) rejected = 'stale'
        }
        if (rejected) throw Error('YOLO consent is no longer current.')
      }
      try {
        let accepted: boolean
        try { accepted = await confirm(prompt,signal) } catch { return refuse(signal.aborted?409:503,signal.aborted?'cancelled':'unavailable') }
        if (!accepted || signal.aborted) return refuse(409,'cancelled')
        applyYoloSettings(seat.dataRoot,body,guard)
        const after = inspectYoloSettings(seat.dataRoot,{action:'show',project:body.project})
        if (!sameSeat(seat,capture()) || after.status !== 'read') return refuse(503,'unconfirmed')
        const scopesBySlug = new Map<string | undefined, YoloScope>()
        for (const scope of [after.shown.current, ...after.shown.peers]) {
          const slug = scope.project?.slug
          if (!scopesBySlug.has(slug)) scopesBySlug.set(slug, scope)
        }
        if (!observed.diff.every(row=>{
          const scope = scopesBySlug.get(row.project?.slug)
          if (!scope || scope.eligible === false) return false
          const actual = observed.field === 'switch' ? {on:scope.on,effectiveOn:scope.effectiveOn} : {value:scope.rules?.[observed.field],override:scope.overrides?.includes(observed.field)}
          return JSON.stringify(actual) === JSON.stringify(row.after)
        })) return refuse(503,'unconfirmed')
        return reply(200,{...receipt,status:'applied',version:generation,...details,shown:after.shown})
      } catch { return refuse(rejected ? 409 : 503, rejected ?? 'unconfirmed') }
      finally { busy = false }
    }
    return true
  }
}
