import { timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { ratesOf, type WorkMetrics, type MetricsSeries } from '#shared/protocol/metrics.ts'
import { STATISTICS_CHARTS, validDay } from 'hobkin/src/cli/work/statistics-contract.mjs'

type Seat = { home: string; dataRoot: string; epoch: string; app: object }
type Query = { days: number; project?: string; chart?: string; from?: string; to?: string }
const DAY_FORMAT = new Intl.DateTimeFormat('en-CA')
const localDayOf = (at: string) => {
  const date = new Date(at)
  return Number.isNaN(date.getTime()) ? 'Invalid Date' : DAY_FORMAT.format(date)
}
const listed = ['merged','first-pass','waiting','start-to-merge']
export function projectStatistics(metrics: WorkMetrics, {days, ...selection}: Query) {
  const {project, chart, from, to} = selection
  const series = project ? metrics.projects.filter(p => p.slug === project) : [metrics.all]
  if (series.length !== 1 || metrics.all.days.length !== days || from && (from < metrics.from || to! > metrics.to)) return null
  const selected: MetricsSeries = series[0]!
  const buckets = selected.days.filter(d => !from || d.day >= from && d.day <= to!)
  const rates = ratesOf(buckets)
  const sum = (pick: (d: typeof buckets[number])=>number) => buckets.reduce((n,d)=>n+pick(d),0)
  const denominator = { merged: rates.merged, decided: rates.merged + sum(d=>d.declined), answered: sum(d=>d.reviewsSafe+d.reviewsRisky), byItself: sum(d=>d.mergedByItself) }
  const rows = chart && listed.includes(chart) && metrics.decided ? metrics.decided.filter(row => {
    if (project && row.slug !== project) return false
    if (chart === 'waiting' && row.outcome === 'merged-by-itself') return false
    if (chart === 'start-to-merge' && row.outcome === 'declined') return false
    if (!from) return true
    const day = localDayOf(row.at)
    return day >= from && day <= to!
  }) : null
  const expected = chart === 'waiting' ? sum(d=>d.mergedByYou+d.declined) : chart === 'start-to-merge' ? rates.merged : denominator.decided
  return {days, selection, window:{from:metrics.from,to:metrics.to,at:metrics.at}, state: metrics.gaps.length ? 'partial' : 'ready', gaps:metrics.gaps, buckets, rates, denominator, spans:from ? null : selected.spans, projects:metrics.projects.map(p=>({slug:p.slug,name:p.name,rates:ratesOf(p.days),spans:p.spans})), drilldown:chart && listed.includes(chart) ? {state:rows === null ? 'unavailable' : rows.length === expected ? 'complete' : 'partial', expected, rows} : null}
}
export function workMetricsHttp(token: string, capture: ()=>Seat|null, read: (days:number)=>Promise<WorkMetrics>) {
  const expected = Buffer.from(`Bearer ${token}`)
  return (request:IncomingMessage,response:ServerResponse):boolean => {
    const url=request.url ?? ''
    if (url !== '/work/metrics' && !url.startsWith('/work/metrics?')) return false
    const writeJson=(status:number,encoded:string)=>{response.writeHead(status,{'content-type':'application/json','cache-control':'no-store',connection:'close'}).end(encoded);return true}
    const reply=(status:number,body:object={ok:false})=>writeJson(status,JSON.stringify(body))
    const {localPort,remoteAddress}=request.socket
    if (request.headers.origin !== undefined || !['127.0.0.1','::ffff:127.0.0.1'].includes(remoteAddress ?? '') || ![`127.0.0.1:${localPort}`,`localhost:${localPort}`].includes(request.headers.host ?? '')) return reply(403)
    if (request.method!=='GET') return reply(405)
    const actual=Buffer.from(request.headers.authorization ?? '')
    if (actual.length!==expected.length || !timingSafeEqual(actual,expected)) return reply(401)
    const params=new URLSearchParams(url.split('?')[1]); const q:Query={days:30}; const seen=new Set<string>()
    for (const [key,value] of params) {
      if (seen.has(key) || !value || !['days','project','chart','from','to'].includes(key)) return reply(400)
      seen.add(key)
      if (key==='days') {if (!['7','30','90'].includes(value)) return reply(400); q.days=Number(value)}
      else q[key as 'project'|'chart'|'from'|'to']=value
    }
    if (q.project && !/^[a-z0-9][a-z0-9-]{0,59}$/.test(q.project) || q.chart && !STATISTICS_CHARTS.includes(q.chart as never) || !!q.from!==!!q.to || q.from && (!validDay(q.from)||!validDay(q.to)||q.from>q.to!||!['merged','first-pass','ai-reviews','proofs','tokens'].includes(q.chart ?? ''))) return reply(400)
    const seat=capture(); if (!seat) return reply(503)
    if (request.headers['x-hobkin-home']!==encodeURIComponent(seat.home)) return reply(409)
    void (async()=>{
      try {
        const metrics=await read(q.days)
        const after=capture()
        if (!after||after.home!==seat.home||after.app!==seat.app||after.epoch!==seat.epoch||after.dataRoot!==seat.dataRoot) return reply(409)
        const statistics=projectStatistics(metrics,q)
        if (!statistics) return reply(404)
        const body={ok:true,home:seat.home,epoch:seat.epoch,statistics}; const encoded=JSON.stringify(body)
        if (Buffer.byteLength(encoded)>2_097_152) return reply(413)
        if (encoded.includes(token)) return reply(503)
        return writeJson(200,encoded)
      } catch {return reply(503)}
    })()
    return true
  }
}
