import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { HobkinSnapshot } from 'hobkin/src/cli/application.mjs'
import { isProjectWindowDestination } from 'hobkin/src/cli/work/project-window-contract.mjs'
import { reviewIdOf, targetOfReviewId } from '#shared/review/ids.ts'
import type { RunSummary } from '#shared/protocol/snapshot.ts'
import type { WorkInspectSeat } from './work-inspect-http.ts'
import { workFrom } from './work.ts'

/** Read the exact chosen or known project from the runtime's published Work facts; never plan, take or start it. */
export function workProjectDetailHttp(token: string, capture: () => WorkInspectSeat | null, workOf: typeof workFrom = workFrom) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    const url = request.url ?? ''
    if (url !== '/work/project/show' && !url.startsWith('/work/project/show?')) return false
    const writeJson = (status: number, encoded: string) => { response.writeHead(status, {'content-type':'application/json','cache-control':'no-store',connection:'close'}).end(encoded); return true }
    const refuse = (status:number) => writeJson(status,'{"ok":false}')
    const {localPort,remoteAddress}=request.socket
    if (request.headers.origin !== undefined || !['127.0.0.1','::ffff:127.0.0.1'].includes(remoteAddress ?? '') || ![`127.0.0.1:${localPort}`,`localhost:${localPort}`].includes(request.headers.host ?? '')) return refuse(403)
    if (request.method !== 'GET') return refuse(405)
    const actual=Buffer.from(request.headers.authorization ?? '')
    if (actual.length!==expected.length || !timingSafeEqual(actual,expected)) return refuse(401)
    const match=/^\/work\/project\/show\?project=([a-z0-9-]{1,60})$/.exec(url)
    const slug=match?.[1]
    if (!isProjectWindowDestination({screen:'project',project:slug})) return refuse(400)
    try {
      const seat=capture()
      if (!seat) return refuse(503)
      if (request.headers['x-hobkin-home']!==encodeURIComponent(seat.home)) return refuse(409)
      const app=seat.app as {snapshot?: HobkinSnapshot}
      const snapshot=app.snapshot
      if (!snapshot) return refuse(503)
      const work=workOf(snapshot)
      if (!work) return refuse(503)
      const rows=work.projects.filter(p=>p.slug===slug)
      if (!rows.length) return refuse(404)
      if (rows.length!==1) return refuse(503)
      const row=rows[0]!
      const chosen=row.state==='chosen'
      const queue=chosen?work.queue.filter(item=>item.slug===slug):[]
      const runs=((Array.isArray(snapshot.runs) ? snapshot.runs : []) as RunSummary[]).filter(run=>run.id && run.work?.slug===slug && run.state==='running' && run.kind!=='main').map(run=>({id:run.id,startedAt:run.startedAt??null}))
      const finished=work.finished.flatMap(group=>group.changes).filter(change=>change.slug===slug)
      const readiness=work.yolo?.projects.find(project=>project.slug===slug)
      const safePR=(url: string|null|undefined)=>typeof url==='string'&&/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+$/.test(url)?url:null
      const body={ok:true,home:seat.home,epoch:seat.epoch,enabled:work.enabled,
        project:{slug:row.slug,name:row.name,state:row.state,priority:row.priority,paused:row.paused,repo:chosen?row.repo??null:null},
        sections:chosen?{queue:queue.length,working:runs,waiting:finished.length,merged:row.merged??null,models:row.models?.length??null,goals:row.goals?.length??null,readiness:readiness!==undefined}:null,
        routes:chosen?{queue:row.paused?[]:queue.map(item=>item.key),waiting:finished.map(change=>{const id=reviewIdOf({kind:'change',slug:change.slug,item:change.item});return {key:change.key,review:targetOfReviewId(id)?id:null,pr:safePR(change.pr)}}),
          models:(row.models??[]).map(model=>({spec:model.spec,run:model.run??null})),goals:(row.goals??[]).map(goal=>({id:goal.id,planner:goal.hobkin})),
          readiness:(!readiness || !readiness.checkedAt && readiness.work!=='running' && readiness.work!=='queued' ? [] : readiness.parts??[]).filter(part=>part.state!=='done'&&part.state!=='todo').map(part=>({name:part.name,action:part.state==='user'?part.action??null:null,pr:part.state==='user'&&part.action?null:safePR(part.pr),item:part.state==='pr'&&!part.pr&&part.item?`${slug}:${part.item}`:null}))}:null}

      const after=capture()
      if (!after || after.home!==seat.home || after.epoch!==seat.epoch || after.app!==seat.app || after.dataRoot!==seat.dataRoot || app.snapshot!==snapshot) return refuse(409)
      const encoded=JSON.stringify(body)
      if (Buffer.byteLength(encoded)>256*1024 || encoded.includes(token)) return refuse(503)
      return writeJson(200,encoded)
    } catch { return refuse(503) }
  }
}
