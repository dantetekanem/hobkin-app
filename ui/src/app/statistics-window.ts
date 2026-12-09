import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useView } from './view-store.ts'
import type { UiDriveObservation } from './ui-drive.ts'
import type { WorkDestination, WorkLanding } from './work-window.ts'
import { useWorkTab } from '@/features/work/tab.ts'
import { MOST_PLACES } from './trail.ts'
import { localDay } from '@/features/numbers/format.ts'
import { isStatisticsDestination, LISTED_CHARTS, STATISTICS_FIELDS } from 'hobkin/src/cli/work/statistics-contract.mjs'

type Drawn = (node: Element | null | undefined) => node is HTMLElement
function unique(scope: ParentNode, selector: string, filter: (n:HTMLElement)=>boolean=()=>true) {
  const matches=[...scope.querySelectorAll<HTMLElement>(selector)].filter(filter)
  return matches.length===1 ? matches[0] : undefined
}
const source=()=>{ const host=hostStore.getState(); return isLive(host)&&host.snapshotReady&&host.snapshot.connection==='connected'&&host.work ? host : null }
type FollowCheckpoint = {
  epoch: ReturnType<typeof hostStore.getState>['epoch']; page: Document; owner: object;
  receipt: NonNullable<WorkLanding['receipt']>; version: string; members?: string; trail: string; projectSource?: string
}
let checkpoint: FollowCheckpoint|undefined
export function openMountedStatistics(action: WorkDestination, before: UiDriveObservation, page: Document, drawn: Drawn, reachable:(node:HTMLElement)=>boolean, mayAct:()=>boolean):WorkLanding|undefined {
  if (!isStatisticsDestination(action)||!before.visible||!before.owner||before.overlay||before.overlayStack?.length||before.surface||!mayAct()) return
  const origin=source();if (!origin) return
  const {days,chart,from,to,project,item,follow,return: returning}=action
  const projectIdentity=(host: NonNullable<ReturnType<typeof source>>|null)=>{
    const rows=host?.work?.projects.filter(p=>p.slug===project)
    if(rows?.length!==1)return undefined
    const {slug,repo,kind,name}=rows[0]!
    return JSON.stringify({slug,repo,kind,name})
  }
  const projectSource=project?projectIdentity(origin):undefined
  if (project && !projectSource) return
  const saved=returning?checkpoint:undefined
  checkpoint=undefined // Only the immediately preceding successful follow can authorize a scoped return.
  if(returning){
    if(!saved||saved.epoch!==origin.epoch||saved.page!==page||saved.owner!==before.owner||saved.projectSource!==projectSource||!STATISTICS_FIELDS.every(k=>k==='follow'||k==='return'||k==='days'&&days===undefined||action[k]===saved.receipt[k]))return
    if(before.routeKey!==(project?`project:${project}`:'work')||before.screen!==(project?'project':'work'))return
  }else{
    if (useView.getState().screen!=='work') useView.getState().openScreen('work')
    if (!mayAct()) return
    useView.getState().engageCanvas()
  }
  const valid=()=>mayAct()&&source()?.epoch===origin.epoch&&(!project||projectIdentity(source())===projectSource)
  const present=(node:HTMLElement|undefined):node is HTMLElement=>{
    if (!node||!valid()||!node.isConnected||node.closest('[hidden],[inert],[aria-hidden="true"],[data-ending-style],[data-base-ui-inert]')) return false
    if (!drawn(node)||!reachable(node)) node.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})
    return valid()&&drawn(node)&&reachable(node)&&!node.matches(':disabled,[aria-disabled="true"]')
  }
  const click=(node:HTMLElement|undefined)=>{if (!present(node))return false;node.click();return true}
  const focus=(node:HTMLElement|undefined)=>{if (!present(node))return false;if(page.activeElement===node)return true;node.focus({preventScroll:true});return false}
  let rootOwner:HTMLElement|undefined, contentOwner=!returning&&before.screen==='work'?before.owner:undefined
  let version=saved?.version, period=saved?.receipt.days, chartOwner:HTMLElement|undefined, sheetOwner:HTMLElement|undefined
  let lastPick:string|undefined, pressed=!!(returning&&LISTED_CHARTS.includes(chart as never)), stale=false
  const listed=LISTED_CHARTS.includes(chart as never)
  let phase: 'source'|'destination'|'return' = returning?'destination':'source'
  let trail=saved?.trail
  let members=saved?.members
  const clear=(observed:UiDriveObservation)=>!observed.overlay&&!observed.overlayStack?.length&&!observed.surface&&!!observed.owner
  const finish=(observed:UiDriveObservation)=>{
    if(!period||!version)return false
    landing.receipt={tab:'statistics',days:period,...(chart?{chart}:{}),...(from?{from,to}:{}),...(project?{project}:{}),...(item?{item}:{}),...(follow?{follow:true as const}:returning?{return:true as const}:{})}
    if(follow&&phase==='destination'&&observed.owner&&trail!==undefined)checkpoint={epoch:origin.epoch,page,owner:observed.owner,receipt:landing.receipt,version,members,trail,projectSource}
    return true
  }
  const depart=(node:HTMLElement)=>{
    if(!present(node))return false
    const view=useView.getState()
    // A destination already on the trail would unwind, and a full trail would lose a stop.
    if(project&&(view.trail.length>=MOST_PLACES-1||view.trail.some(stop=>stop.screen==='project'&&stop.about===project))) {stale=true;return false}
    trail=JSON.stringify(view.trail)
    phase='destination'
    if(project)landing.expectedRoute=`project:${project}`
    landing.expectedOverlay=undefined
    node.click()
    return false
  }
  const landing:WorkLanding=observed=>{
    if(stale||!valid()||!observed.visible)return false
    if(phase==='destination'){
      if(project){
        if(observed.screen!=='project'||observed.routeKey!==`project:${project}`||!clear(observed))return false
        if(observed.selectedEntity&&(observed.selectedEntity.kind!=='project'||observed.selectedEntity.id!==project)){stale=true;return false}
        if(observed.selectedEntity?.kind!=='project')return false
        const view=useView.getState(), tabs=useWorkTab.getState()
        const last=view.trail.at(-1)
        if(view.screen!=='project'||view.project!==project||last?.screen!=='work'||last.keep?.tab!=='numbers'||JSON.stringify(view.trail.slice(0,-1))!==trail||tabs.period!==period||listed&&(tabs.keptListing?.item!==item||tabs.keptListing?.slug!==project||tabs.keptListing?.ask.chart!==chart||tabs.keptListing?.ask.from!==from||tabs.keptListing?.ask.to!==to)){stale=true;return false}
        if(!returning)return finish(observed)
        if(observed.owner!==saved?.owner||page.activeElement?.matches('input,textarea,[contenteditable="true"],iframe'))return false
        phase='return';landing.expectedRoute='work';if(listed)landing.expectedOverlay='detail-decided'
        view.back();return false
      }
      if(observed.screen!=='work'||observed.routeKey!=='work'||!clear(observed)||observed.owner!==(returning?saved?.owner:contentOwner))return false
      const root=unique(page,'[data-active-canvas-screen="work"] [data-canvas-screen="work"] > [data-ui-drive-content]')
      const reviewsRoot=root===observed.owner&&root?unique(root,'[data-work-drive-root]'):undefined
      const reviews=reviewsRoot&&unique(reviewsRoot,'[role="tab"][data-ui-drive-tab="reviews"]')
      const panel=reviewsRoot&&unique(reviewsRoot,'#work-panel-reviews')
      if(!reviewsRoot||(!returning&&reviewsRoot!==rootOwner)||!reviews||reviews.getAttribute('aria-selected')!=='true'||!panel||!drawn(panel)||!reachable(reviews)||JSON.stringify(useView.getState().trail)!==trail||useWorkTab.getState().period!==period)return false
      if(!returning)return finish(observed)
      const numbers=unique(reviewsRoot,'[role="tab"][data-ui-drive-tab="numbers"]')
      if(!present(numbers))return false
      phase='return';rootOwner=reviewsRoot;contentOwner=observed.owner;chartOwner=undefined;lastPick=undefined
      numbers.click();return false
    }
    if(observed.screen!=='work'||observed.routeKey!=='work'||useView.getState().screen!=='work')return false
    if(phase==='return'&&JSON.stringify(useView.getState().trail)!==trail){stale=true;return false}
    const content=unique(page,'[data-active-canvas-screen="work"] [data-canvas-screen="work"] > [data-ui-drive-content]')
    // Work removes its live-action marker while the native Decided panel
    // covers it. The selected Numbers root remains mounted under that panel.
    const root=content&&unique(content,pressed?'[data-ui-drive-selection="numbers"]':'[data-work-drive-root]')
    if(!content||!root||observed.owner!==content||(contentOwner&&content!==contentOwner)||(rootOwner&&root!==rootOwner))return false
    if(pressed ? observed.workSheet!=='detail-decided'||observed.overlayStack?.length!==1||observed.overlayStack[0]!=='detail-decided'||observed.surface : !clear(observed))return false
    contentOwner=content;rootOwner=root
    const tab=unique(root,'[role="tab"][data-ui-drive-tab="numbers"]')
    if(!tab)return false
    if(tab.getAttribute('aria-selected')!=='true'){if(!pressed&&!version&&phase==='source')click(tab);return false}
    const board=unique(root,'[data-statistics-period]')
    if(!board)return false
    if((phase==='return'||version)&&board.dataset.statisticsPeriod!==String(period)){stale=true;return false}
    if(days&&board.dataset.statisticsPeriod!==String(days)){
      if(!pressed)click(unique(board,'[role="radio"][data-order]',n=>n.dataset.order===String(days)));return false
    }
    if(board.dataset.statisticsState!=='ready')return false
    if(from&&(from<board.dataset.statisticsFrom!||to!>board.dataset.statisticsTo!)){stale=true;return false}
    if(!board.dataset.statisticsAt)return false
    if(version&&board.dataset.statisticsAt!==version){stale=true;return false}
    if(version&&members!==board.dataset.statisticsMembers){stale=true;return false}
    version=board.dataset.statisticsAt;members=board.dataset.statisticsMembers;period=Number(board.dataset.statisticsPeriod)
    if(![7,30,90].includes(period))return false
    if(pressed){
      if(observed.workSheet!=='detail-decided'||observed.overlayStack?.length!==1)return false
      const sheet=unique(page,'[data-ui-drive-overlay="detail-decided"]')
      if(!sheet||!drawn(sheet)||!sheet.isConnected||sheet.dataset.statisticsList!==chart||sheet.dataset.statisticsFrom!==(from??'')||sheet.dataset.statisticsTo!==(to??'')||sheet.dataset.statisticsState!=='ready'||sheet.dataset.statisticsAt!==version||sheet.dataset.statisticsListed!=='true'||sheetOwner&&sheetOwner!==sheet)return false
      sheetOwner=sheet
      const target=item?unique(sheet,'[data-decided]',n=>n.dataset.decided===item&&n.dataset.statisticsProject===project):unique(sheet,'[data-statistics-close]')
      if(!focus(target))return false
      if(follow&&phase==='source')return depart(target!)
      if(returning){
        const listing=useWorkTab.getState().listing
        if(listing?.item!==item||listing?.slug!==project||listing?.ask.chart!==chart||listing?.ask.from!==from||listing?.ask.to!==to)return false
      }
      return finish(observed)
    }
    if(observed.overlay||observed.overlayStack?.length||observed.surface||observed.owner!==content)return false
    if(!chart)return focus(tab)&&finish(observed)
    const area=unique(board,'[id]',n=>n.id===`numbers-${chart}`)
    if(!area)return false
    if(chart==='projects'){
      const target=project?unique(area,'[data-statistics-project]',n=>n.dataset.statisticsProject===project):area
      if(!project)area.tabIndex=-1
      if(!focus(target))return false
      if(follow&&phase==='source')return target?.getAttribute('role')==='button'&&depart(target)
      return finish(observed)
    }
    const control=unique(area,'[data-stop]')
    if(!control||chartOwner&&chartOwner!==control)return false
    chartOwner=control
    if(!focus(control))return false
    const pick=control.dataset.statisticsPicked
    const wanted=from?`${from}:${to}`:''
    if((follow||returning)&&from&&pick===undefined)return false
    if(pick!==undefined&&pick!==wanted){
      if(lastPick===pick){stale=true;return false}
      lastPick=pick
      const key=!from?'Home':!pick?'End':pick>wanted?'ArrowLeft':'ArrowRight'
      control.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));return false
    }
    if(!listed){
      if(follow&&phase==='source')return control.getAttribute('role')==='button'&&depart(control)
      return finish(observed)
    } // read-only charts never navigate
    if(item) {
      try {
        const members=JSON.parse(board.dataset.statisticsMembers ?? 'null') as {slug:string;item:string;at:string;outcome:string}[] | null
        const matches=members?.filter(row=>row.slug===project&&row.item===item&&(!from||localDay(Date.parse(row.at))>=from&&localDay(Date.parse(row.at))<=to!)&&(chart!=='waiting'||row.outcome!=='merged-by-itself')&&(chart!=='start-to-merge'||row.outcome!=='declined'))
        if(matches?.length!==1){stale=true;return false}
      } catch {stale=true;return false}
    }
    if(!present(control))return false
    landing.expectedOverlay='detail-decided';pressed=true
    control.click();return false
  }
  landing.expectedRoute=returning&&project?`project:${project}`:'work'
  return landing
}
