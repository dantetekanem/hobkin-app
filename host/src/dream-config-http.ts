import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { applyOperatorDream, isDreamConsentPatch, readOperatorDream } from 'hobkin/src/cli/dream/operator-config.mjs'

interface DreamConfigSeat { home: string; dataRoot: string; epoch: string }
export function dreamConfigHttp(token: string, capture: () => DreamConfigSeat | null, confirm?: (prompt: string, signal: AbortSignal) => Promise<boolean>) {
  const expected = Buffer.from(`Bearer ${token}`)
  let pending = false
  return (req: IncomingMessage, res: ServerResponse) => {
    if (req.url !== '/dream/config') return false
    const reply = (status: number, body: object) => {
      if (!res.destroyed && !res.writableEnded) res.writeHead(status, {'content-type':'application/json','cache-control':'no-store','connection':'close'}).end(JSON.stringify(body))
      return true
    }
    const refuse = (status: number, code: string) => reply(status, {ok:false,code})
    const { remoteAddress, localPort } = req.socket
    if (req.headers.origin !== undefined || !['127.0.0.1','::ffff:127.0.0.1'].includes(remoteAddress ?? '') || ![`127.0.0.1:${localPort}`,`localhost:${localPort}`].includes(req.headers.host ?? '')) return refuse(403,'forbidden')
    if (req.method !== 'POST' || req.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refuse(400,'invalid')
    const auth = Buffer.from(req.headers.authorization ?? '')
    if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) return refuse(401,'unauthorized')
    const seat = capture()
    if (!seat || req.headers['x-hobkin-home'] !== encodeURIComponent(seat.home) || req.headers['x-hobkin-data-root'] !== encodeURIComponent(seat.dataRoot)) return refuse(409,'stale')
    if (!confirm) return refuse(503,'unsupported')
    const controller = new AbortController(), chunks: Buffer[] = []
    let size = 0
    const timer = setTimeout(() => { controller.abort(); refuse(408,'invalid') }, 2000)
    res.once('close', () => { clearTimeout(timer); controller.abort() })
    req.once('error', () => { clearTimeout(timer); controller.abort(); refuse(400,'invalid') })
    req.on('data', (chunk: Buffer) => { if (controller.signal.aborted) return; size += chunk.length; if (size > 2048) { controller.abort(); clearTimeout(timer); refuse(413,'invalid') } else chunks.push(chunk) })
    req.once('end', () => {
      clearTimeout(timer)
      if (controller.signal.aborted) return
      let body: {patch: unknown; revision: string}
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { refuse(400,'invalid'); return }
      if (!body || Object.keys(body).length !== 2 || !/^[a-f0-9]{64}$/.test(body.revision) || !isDreamConsentPatch(body.patch)) { refuse(400,'invalid'); return }
      const patch = body.patch
      const guard = () => {
        const now = capture()
        return !controller.signal.aborted && !!now && now.home === seat.home && now.dataRoot === seat.dataRoot && now.epoch === seat.epoch && readOperatorDream(seat.dataRoot).revision === body.revision
      }
      const apply = async () => {
        if (!guard()) return refuse(409,'stale')
        if (pending) return refuse(409,'busy')
        pending = true
        try {
          const prompt = `Allow Dreaming to use the selected sources?\nHome: ${JSON.stringify(seat.home)}\nSaved data: ${JSON.stringify(seat.dataRoot)}\nChanges: ${JSON.stringify(patch)}\nSources may be used in subsequent dreams; private memories are opt-in. This does not start a dream.`
          if (!await confirm(prompt, controller.signal)) return refuse(409,'declined')
          if (!guard()) return refuse(409,'stale')
          const settings = applyOperatorDream(seat.dataRoot, patch, body.revision)
          return reply(200,{ok:true,home:seat.home,revision:body.revision,settings})
        } finally { pending = false }
      }
      void apply().catch(() => refuse(503,'unknown'))
    })
    return true
  }
}
