import {isYoloTarget,isYoloTrust,isYoloGatesNow,isYoloDailyMerges,yoloChoiceScreen,type YoloCharts,type YoloChoiceAction,type YoloChoiceReceipt,type YoloTarget,type YoloTrust} from 'hobkin/src/cli/work/yolo-choice-contract.mjs'
import {useActionItems} from '@/features/actions/store.ts'
import {committedActionCard} from '@/features/actions/drive-binding.ts'
import {committedReportPage} from '@/features/reports/report-drive-binding.ts'
import {publishedReport} from '@/features/reports/store.ts'
import {hostStore} from '@/lib/host/client.ts'
import {isLive} from '@/lib/host/state.ts'
import {useView} from './view-store.ts'
import type {UiDriveObservation} from './ui-drive.ts'

type Drawn = (node: Element | null | undefined) => node is HTMLElement
type PreparedReader = { mounted: () => object | null }
type Observe = (next:UiDriveObservation) => YoloChoiceReceipt | 'pending' | 'unavailable'
type Entry = { node:HTMLElement; card:HTMLElement; slug:string; target:YoloTarget; head:string|null; href:string|null; report:ReturnType<typeof publishedReport>; item:ReturnType<typeof currentItem> }
function currentItem(id:string) {
  const {rows,sample,answering}=useActionItems.getState()
  if(sample||answering.includes(id))return
  const matching=rows.filter(r=>r.id===id)
  return matching.length===1?matching[0]:undefined
}
const unblocked = (v:UiDriveObservation) => v.visible && !v.surface && !v.overlay && !v.overlayStack?.length
const source = () => {
  const h=hostStore.getState()
  return isLive(h) && h.snapshotReady && h.snapshot.connection==='connected' && h.work?.yolo ? h : null
}
const one = (owner:ParentNode, selector:string, predicate=(n:HTMLElement) => Boolean(n)) => {
  const matches=[...owner.querySelectorAll<HTMLElement>(selector)].filter(predicate)
  return matches.length===1 ? matches[0] : undefined
}

/** One book of issued native controls per admitted window. A ref is never interpreted as a selector or an address. */
export function mountedYoloChoices(page:Document, drawn:Drawn, reachable:(node:HTMLElement)=>boolean,
  openPrepared?:(home:string,id:string,head:string,mayAct:()=>boolean)=>PreparedReader|null) {
  let book:{root:HTMLElement;owner:object;source:NonNullable<ReturnType<typeof source>>;project:string|null;entries:Map<string,Entry>}|undefined
  const usable=(n:HTMLElement) => drawn(n) && reachable(n) && !n.matches(':disabled,[aria-disabled="true"],[data-disabled]') && !n.closest('[hidden],[inert],[aria-hidden="true"],[data-ending-style],[data-base-ui-inert]')
  const read=(node:HTMLElement,card:HTMLElement,slug:string,ref:string):Entry|undefined => {
    if(!usable(node))return
    const kind=node.getAttribute('data-yolo-follow-kind'), value=node.getAttribute('data-yolo-follow-target')
    let effect=node.getAttribute('data-yolo-follow-effect')
    const head=node.getAttribute('data-yolo-follow-head'), href=node.getAttribute('href')
    if(kind==='pr' && href!==null && href!==value)return
    // The ordinary native Review button can prepare a missing result. A direct visit is allowed
    // only via the independent, prepared-only open path at the exact observed full head.
    if((kind==='review'||kind==='rating') && (!openPrepared || !source()?.home || !head || !/^[0-9a-f]{40}$/.test(head)))effect='handoff'
    if(kind==='project' && value!==slug)return
    if(effect==='navigate' && (href!==null || node.tagName!=='BUTTON' && node.getAttribute('role')!=='button'))return
    const label=node.getAttribute('aria-label')?.trim() || kind
    const target={ref,kind,target:value,effect,label}
    if(!isYoloTarget(target))return
    const report=target.kind==='report'?publishedReport(target.target):undefined
    const item=target.kind==='action'?currentItem(target.target):undefined
    if(target.kind==='report'&&!report || target.kind==='action'&&!item)return
    return {node,card,slug,target,head,href,report,item}
  }
  const trustOf=(root:HTMLElement):YoloTrust[]|undefined=>{
    const result:YoloTrust[]=[]
    for(const n of root.querySelectorAll<HTMLElement>('[data-yolo-trust-key]')) {
      if(!drawn(n))continue
      const raw=n.getAttribute('data-yolo-trust-value')
      const reading={key:n.getAttribute('data-yolo-trust-key'),unit:n.getAttribute('data-yolo-trust-unit'),value:raw==='missing'?null:raw!==null && /^(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(raw)?Number(raw):NaN}
      if(!isYoloTrust(reading)||result.some(r=>r.key===reading.key))return
      result.push(reading)
    }
    return result
  }
  // Only the closed values attached by the two native charts, not their labels or the host's history.
  const chartsOf=(root:HTMLElement):YoloCharts|undefined=>{
    const charts:YoloCharts={}
    for(const marker of ['data-yolo-gates-now','data-yolo-daily-merges'] as const) {
      const nodes=[...root.querySelectorAll<HTMLElement>(`[${marker}]`)].filter(drawn)
      if(!nodes.length)continue
      const raw=nodes[0]!.getAttribute(marker)
      if(nodes.length!==1 || raw===null || raw.length>2048)return
      let value:unknown
      try{value=JSON.parse(raw)}catch{return}
      if(marker==='data-yolo-gates-now') {
        if(!isYoloGatesNow(value))return
        charts.gatesNow=value
      } else {
        if(!isYoloDailyMerges(value))return
        charts.mergedByItselfByDay=value
      }
    }
    return charts
  }
  const rootOf=(o:UiDriveObservation)=>o.owner && o.screen==='yolo' && o.routeKey==='yolo' ? one(o.owner as ParentNode,'[data-yolo-page]',n=>drawn(n)):undefined
  function start(action:YoloChoiceAction,before:UiDriveObservation,mayAct:()=>boolean):Observe|undefined {
    const origin=source()
    const validProject=()=>action.project===null || source()?.work?.yolo?.projects.filter(p=>p.slug===action.project).length===1
    const current=()=>{const s=source();return Boolean(mayAct()&&s&&s.epoch===origin?.epoch&&s.home===origin?.home&&s.owner===origin?.owner&&validProject())}
    if(!origin || !current() || !before.owner || !unblocked(before))return
    if('inspect' in action) {
      book=undefined
      if(useView.getState().screen!=='yolo')useView.getState().openScreen('yolo')
      return next=>{
        if(!current()||!unblocked(next)||useView.getState().screen!=='yolo')return 'unavailable'
        const root=rootOf(next)
        if(!root||!next.owner)return 'pending'
        const cards=[...root.querySelectorAll<HTMLElement>('[data-yolo-card]')].filter(n=>action.project===null||n.getAttribute('data-yolo-card')===action.project)
        if(action.project!==null&&cards.length!==1)return 'unavailable'
        const entries=new Map<string,Entry>(),trust=trustOf(root),charts=chartsOf(root)
        if(!trust||!charts)return 'unavailable'
        const projects=source()!.work!.yolo!.projects
        for(const card of cards) {
          const slug=card.getAttribute('data-yolo-card')
          if(!slug||projects.filter(p=>p.slug===slug).length!==1||cards.filter(n=>n.getAttribute('data-yolo-card')===slug).length!==1)continue
          for(const node of card.querySelectorAll<HTMLElement>('[data-yolo-follow-kind]')) {
            const entry=read(node,card,slug,'yolo:'+crypto.randomUUID())
            if(entry)entries.set(entry.target.ref,entry)
          }
        }
        if(entries.size>64 || !current())return 'unavailable'
        book={root,owner:next.owner,source:origin,project:action.project,entries}
        return {project:action.project,inspect:true,trust,targets:[...entries.values()].map(e=>e.target),...(Object.keys(charts).length?{charts}:{})}
      }
    }
    const issued=book, entry=issued?.entries.get(action.follow)
    book=undefined // one attempt; a later request must use a fresh observation
    const root=rootOf(before)
    if(!entry||!issued||!root||root!==issued.root||issued.owner!==before.owner||issued.project!==action.project||issued.source.home!==origin.home||issued.source.epoch!==origin.epoch||issued.source.owner!==origin.owner||issued.source.work!==origin.work||useView.getState().screen!=='yolo')return
    const check=()=>{
      if(!current()||source()?.work!==issued.source.work)return false
      const card=one(root,'[data-yolo-card]',n=>n.getAttribute('data-yolo-card')===entry.slug)
      if(card!==entry.card || ![...card.querySelectorAll<HTMLElement>('[data-yolo-follow-kind]')].includes(entry.node))return false
      const fresh=read(entry.node,card,entry.slug,entry.target.ref)
      return !!fresh && fresh.report===entry.report && fresh.item===entry.item && fresh.head===entry.head && fresh.href===entry.href && fresh?.target.target===entry.target.target && fresh.target.kind===entry.target.kind && fresh.target.effect===entry.target.effect && fresh.target.label===entry.target.label
    }
    if(!check())return
    const {kind,target,effect}=entry.target, screen=yoloChoiceScreen(kind,effect)
    if(!screen)return
    const report=entry.report
    if(kind==='report'&&!report)return
    let reader:PreparedReader|null=null
    if(effect==='handoff')entry.node.focus({preventScroll:true})
    else if(kind==='review'||kind==='rating') {
      if(!openPrepared||!origin.home||!entry.head)return
      reader=openPrepared(origin.home,target,entry.head,current)
      if(!reader)return
    } else entry.node.click() // only reviewed, non-external navigation; no generic click operation
    return after=>{
      if(!current() || source()?.work!==issued.source.work || !unblocked(after))return 'unavailable'
      if(!after.owner||after.screen!==screen)return 'pending'
      const content=after.owner as ParentNode
      const exact=()=>{
        switch(kind) {
          case 'project': return after.routeKey==='project:'+target && after.selection==='project:'+target && useView.getState().project===target &&
            !!one(content,'[data-project-drive-slug]',n=>n.getAttribute('data-project-drive-slug')===target && ['taken','not-taken'].includes(n.getAttribute('data-project-drive-kind')??'') && drawn(n))
          case 'report': return after.routeKey==='reports' && after.selection==='reports:'+target && publishedReport(target)===report &&
            !!one(content,'[data-report-drive-page]',n=>drawn(n) && committedReportPage(n)?.report===report)
          case 'review': case 'rating': return !!reader?.mounted() && after.routeKey==='review' && after.selection==='review:'+target && useView.getState().openReview===target && !!entry.head &&
            !!one(content,'[data-digest-loaded-review][data-digest-loaded-head]',n=>drawn(n)&&n.getAttribute('data-digest-loaded-review')===target&&n.getAttribute('data-digest-loaded-head')===entry.head)
          case 'action': return after.routeKey==='actions' && after.selection==='actions:'+target &&
            currentItem(target)===entry.item && !!one(content,'[data-action-drive-card]',n=>drawn(n)&&n.getAttribute('data-action-drive-card')===target && committedActionCard(n)?.row===entry.item)
          case 'work': {
            if(after.routeKey!=='work'||!one(content,'[data-work-drive-root]',n=>drawn(n)))return false
            const aimed=target==='work'?one(content,'[data-opens="yolo"]',n=>drawn(n)):one(content,'[data-change]',n=>drawn(n)&&n.getAttribute('data-change')===target)
            return !!aimed && page.activeElement===aimed
          }
          default:return false
        }
      }
      if(effect==='handoff' ? after.owner!==issued.owner || rootOf(after)!==root || after.focus!=='screen' || page.activeElement!==entry.node || !check() : !exact())return 'pending'
      return {project:action.project,follow:action.follow,kind,target,status:effect==='handoff'?'awaiting-user':'opened',screen}
    }
  }
  return {start,clear:()=>{book=undefined}}
}
